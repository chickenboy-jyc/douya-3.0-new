'use strict';
/**
 * deliveryStateGate.js —— new51d · 交付状态门禁（F07 阻断项：暂停状态与正文完成声明冲突）
 *
 * 需求方 2026-12-18 裁定（new51c 验收：F07 是执行控制验收的阻断项）：
 *   · 执行引擎的最终状态是唯一权威事实源；完成状态由运行时生成，不允许模型自行决定。
 *   · paused_budget 时，系统不能发送任何「成功完成」声明。
 *   · 模型正文与运行时状态分离；暂停时由运行时输出明确的中止说明。
 *   · 如果模型已经生成与运行状态冲突的完成声明，必须阻止其作为最终结果交付。
 *   · 明确否决「正文尾部硬截断」与「加几个关键词过滤规则」。
 *
 * 做法（一个流式文本闸门，不是过滤器，不读关键词）：
 *   1) 本轮还没有工具调用时：文字原样放行（普通聊天/回复照常流式，不受影响）。
 *   2) 出现第一个工具调用后：进入「缓冲态」——此后的文字先攒在闸门里，不再直接发给渲染层。
 *      · 下一个工具调用到来时，把攒着的文字放行：那是两段工具动作之间的「过程叙述」，
 *        后面还有动作，它不可能是最终交付结论。
 *      · 一轮真正结束时（prompt 正常返回）：运行时的终态已经定了（delivered / incomplete / chat …），
 *        放行最后一段缓冲文字 = 模型正文。
 *   3) 预算暂停（paused_budget，由 abort 走到 catch）：最后一段缓冲文字是模型在暂停前写的
 *      「总结/完成声明」——**扣留，不作为最终结果发出**；改由运行时生成中立的暂停说明
 *      buildPausedStatement()（含：停止原因、已发生的工具回执/文件、未交付事实、怎么继续）。
 *      被扣留的草稿只进日志与 goal.lastPausedDraft（审计用），不进用户可见的交付正文。
 *
 * 纯逻辑模块（不依赖 electron/fs），便于单测：createTextGate / buildPausedStatement。
 */

const PAUSED = 'paused_budget';
// new51e · 阶段预算暂停（paused_stage）走同一条扣留路径：任何「预算类暂停」都不许把模型草稿当结果交付
const PAUSED_STATES = ['paused_budget', 'paused_stage'];
function isPausedState(s) { return PAUSED_STATES.indexOf(String(s || '')) >= 0; }

/** 流式文本闸门。onText / onToolCall 返回需要放行的文字。 */
function createTextGate() {
  const st = { buffering: false, buf: '' };
  function onText(t) {
    const s = (t == null) ? '' : String(t);
    if (!s) return { flush: '' };
    if (!st.buffering) return { flush: s };
    st.buf += s;
    return { flush: '' };
  }
  /** 工具调用 = 安全落点：放行上一段过程叙述，并从此进入缓冲态。 */
  function onToolCall() {
    const out = st.buf;
    st.buf = '';
    st.buffering = true;
    return { flush: out };
  }
  /** 取走当前缓冲（不清状态），用于终态判定。 */
  function take(state) {
    const text = st.buf;
    st.buf = '';
    if (isPausedState(state)) return { delivered: '', withheld: text };
    return { delivered: text, withheld: '' };
  }
  /** 出错/中止等兜底：把缓冲放行（不丢模型已经写出来的内容）。 */
  function drain() {
    const out = st.buf;
    st.buf = '';
    return out;
  }
  return {
    onText, onToolCall, take, drain,
    buffered: () => st.buf,
    isBuffering: () => st.buffering,
  };
}

/**
 * 运行时生成的暂停说明（paused_budget 时用户的「最终回复」只有这一条，模型正文不交付）。
 *
 * new51d 实测教训（F07 二次复测）：暂停时 abort 生效前同一步并行发出的写调用**已经落盘**（a1/a2/a3.md 都在），
 *   但 tool_call_update 的 completed 回执没等到 → 只看回执会写成「没有写入类回执」，用户会误以为一个文件都没写。
 *   ⇒ 除工具回执外，引擎还要把「按修改时间扫到的本轮新建/改动文件」传进来（op.diskFiles / op.diskScanned），
 *     说明里分别说清「回执」与「磁盘核对」两件事，回执未到 ≠ 没写。
 *
 * @param {object} o { label, reason, notice, receipts:[{state,path,pathHint,title}], tools, overrun, withheldChars, diskFiles:[相对路径], diskScanned:boolean }
 */
function buildPausedStatement(o) {
  const op = o || {};
  const label = String(op.label || '执行暂停').trim();
  const reason = String(op.reason || '').trim();
  const withheld = Number(op.withheldChars) || 0;
  const rs = Array.isArray(op.receipts) ? op.receipts : [];
  const ok = rs.filter((x) => x && x.state === 'ok');
  const bad = rs.filter((x) => x && x.state === 'failed');
  const okNames = [];
  for (const r of ok) {
    const nm = (r.path ? String(r.path).split(/[\\/]/).pop() : '') || String(r.pathHint || '').split(/[\\/]/).pop() || String(r.title || '').slice(0, 30);
    if (nm && okNames.indexOf(nm) < 0) okNames.push(nm);
  }
  const lines = [];
  lines.push('⏸ 本轮已暂停（未完成）：' + label);
  lines.push('');
  lines.push('这一轮没有交付结果——不是失败，也不是完成，停在这里等你决定。');
  if (withheld > 0) {
    lines.push('暂停前模型自己写的那段总结/完成声明（' + withheld + ' 字）已拦下，没有作为本轮结果发出；下面只列运行时可核对的事实。');
  }
  const facts = [];
  const overrun = Number(op.overrun) || 0;
  facts.push('到线时工具调用 ' + (Number(op.tools) || 0) + ' 次');
  if (overrun > 0) facts.push('预算到线后、中止生效前又发出 ' + overrun + ' 次调用，已一并中止（不计入上面的次数）');
  lines.push('- 执行情况：' + facts.join('；') + '。');

  // 工具回执（模型层报回来的写结果）
  if (ok.length || bad.length) {
    const p1 = [];
    if (ok.length) p1.push('写入成功 ' + ok.length + ' 个文件（' + okNames.slice(0, 6).join('、') + '）');
    if (bad.length) p1.push('写入失败 ' + bad.length + ' 个');
    lines.push('- 工具回执：' + p1.join('；') + '。');
  } else {
    lines.push('- 工具回执：没收到写入回执' + ((Array.isArray(op.diskFiles) && op.diskFiles.length) ? '（不等于没写，见下一条）' : '') + '。');
  }

  // 磁盘核对（运行时按修改时间实际扫的，不依赖回执）
  const disk = Array.isArray(op.diskFiles) ? op.diskFiles.filter(Boolean) : null;
  if (op.diskScanned) {
    if (disk && disk.length) {
      const shown = disk.slice(0, 6).join('、') + (disk.length > 6 ? ' 等' : '');
      lines.push('- 磁盘核对（按修改时间）：本轮新建/改动了 ' + disk.length + ' 个文件：' + shown + '。');
    } else {
      lines.push('- 磁盘核对（按修改时间）：没有发现本轮新建或改动的文件。');
    }
  }
  if (op.stageInfo) lines.push('- 阶段预算：' + String(op.stageInfo) + '。');
  if (reason) lines.push('- 停止原因：' + reason + '。');
  lines.push('');
  lines.push('要继续就说「继续」，我接着做；已写出的文件不会丢。');
  return lines.join('\n');
}

module.exports = { createTextGate, buildPausedStatement, PAUSED, PAUSED_STATES, isPausedState };
