// _n51d_gate_unit.js —— new51d · 交付状态门禁（F07）单测
//   ① deliveryStateGate：流式闸门语义（无工具=原样流式；有工具=缓冲；终态=放行/扣留）
//   ② buildPausedStatement：暂停说明只写可核对事实，含「未完成」口径、回执文件、停止原因
//   ③ 引擎接线静态断言（agentEngineDsh.js）：接了闸门、paused 分支在 phase 之前发运行时说明、
//      selftest 注入钩子存在、闸门模块里没有任何「关键词黑名单」（证明不是关键词过滤）
const fs = require('fs');
const path = require('path');
const SRC = path.join(__dirname, '..', 'src', 'main');
const { createTextGate, buildPausedStatement } = require(path.join(SRC, 'deliveryStateGate.js'));
const gateSrc = fs.readFileSync(path.join(SRC, 'deliveryStateGate.js'), 'utf8');
const engSrc = fs.readFileSync(path.join(SRC, 'agentEngineDsh.js'), 'utf8');

let pass = 0, fail = 0;
function T(name, cond, extra) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (extra !== undefined ? ' | ' + JSON.stringify(extra).slice(0, 300) : '')); }
}

// ───────── ① 闸门语义 ─────────
{
  const g = createTextGate();
  // 无工具调用：原样流式（聊天不受影响）
  T('G1 无工具调用时文字原样放行', g.onText('你好') .flush === '你好' && g.onText('，在的').flush === '，在的');
  T('G1b 无工具调用时缓冲为空', g.buffered() === '' && g.isBuffering() === false);

  // 第一段文字（工具调用前的开场白）→ 未进缓冲态时本来就直接流式发出了；首个 tool_call 到来时缓冲为空、并进入缓冲态
  const g2 = createTextGate();
  T('G2 首个工具调用前文字直接流式（开场白不等终态）', g2.onText('我先看一下文件。').flush === '我先看一下文件。');
  const tk = g2.onToolCall();
  T('G2b 首个工具调用放行缓冲（此时为空）', tk.flush === '');
  T('G2c 进入缓冲态', g2.isBuffering() === true);

  // 工具之后的过程叙述 → 攒着；下一个工具调用到来时放行
  const a = g2.onText('文件读到了，下一步改它。');
  T('G3 工具后的文字先缓冲不发', a.flush === '' && g2.buffered() === '文件读到了，下一步改它。');
  const tk2 = g2.onToolCall();
  T('G3b 第二个工具调用放行上一段过程叙述', tk2.flush === '文件读到了，下一步改它。');
  T('G3c 放行后缓冲清空', g2.buffered() === '');

  // 最后一段（工具之后的收尾/完成声明）→ 停在缓冲里等终态
  g2.onText('五步全部执行完毕。');
  T('G4 收尾文字停在缓冲里（未定终态前不发给渲染层）', g2.buffered() === '五步全部执行完毕。');

  // 终态 delivered → 放行
  const d = g2.take('delivered');
  T('G5 正常终态放行最后一段', d.delivered === '五步全部执行完毕。' && d.withheld === '');

  // 终态 paused_budget → 扣留
  const g3 = createTextGate();
  g3.onToolCall();
  g3.onText('五步全部执行完毕，零跳过。');
  const p = g3.take('paused_budget');
  T('G6 暂停终态：模型正文被扣留，不交付', p.delivered === '' && p.withheld === '五步全部执行完毕，零跳过。');
  T('G6b 扣留后缓冲清空（不会泄漏到后面）', g3.buffered() === '');

  // 兜底 drain：失败/用户叫停时放行剩余文字，不吞字
  const g4 = createTextGate();
  g4.onToolCall(); g4.onText('写到一半');
  T('G7 drain 放行剩余文字', g4.drain() === '写到一半' && g4.buffered() === '');

  // 多个 chunk 拼接
  const g5 = createTextGate();
  g5.onToolCall();
  g5.onText('第一段。'); g5.onText('第二段。'); g5.onText('');
  T('G8 多个 chunk 拼接后整体扣留', g5.take('paused_budget').withheld === '第一段。第二段。');

  T('G9 闸门模块没有任何关键词黑名单（不是关键词过滤）', !/(全部完成|执行完毕|已完成|大功告成|搞定|完成了)/.test(gateSrc));
  T('G9b 闸门模块不含正则 / 关键词命中计数逻辑', !/\.test\(/.test(gateSrc.replace(/\/\*\*[\s\S]*?\*\//g, '')));
}

// ───────── ② 运行时暂停说明 ─────────
{
  const s1 = buildPausedStatement({
    label: '执行暂停：已达 7 次工具调用预算，等你确认',
    reason: 'tool_budget',
    tools: 7,
    withheldChars: 784,
    receipts: [
      { state: 'ok', path: 'C:\\w\\a1.md' },
      { state: 'ok', path: 'C:\\w\\a2.md', title: 'write' },
      { state: 'failed', title: 'edit' },
    ],
  });
  T('S1 标题写明已暂停（未完成）+ 状态条 label', /⏸/.test(s1) && /已暂停（未完成）/.test(s1) && s1.indexOf('已达 7 次工具调用预算') >= 0);
  T('S2 写明不是失败也不是完成', /不是失败/.test(s1) && /也不是完成/.test(s1));
  T('S3 命中扣留时如实说明「模型那段总结已拦下」及字数', /784 字/.test(s1) && /拦下/.test(s1) && /没有作为本轮结果发出/.test(s1));
  T('S4 事实区：到线时工具调用次数', /到线时工具调用 7 次/.test(s1));
  T('S4b 无 overrun 时不出现「又发出」句', !/又发出/.test(s1));
  T('S5 事实区：成功写入回执文件名（ok 回执）', /a1\.md/.test(s1) && /a2\.md/.test(s1) && /写入成功 2 个文件/.test(s1));
  T('S6 事实区：失败回执计数', /写入失败 1 个/.test(s1));
  T('S7 停止原因原样带出', /tool_budget/.test(s1));
  T('S8 怎么继续：说「继续」/ 文件不丢', /继续/.test(s1) && /不会丢/.test(s1));
  T('S9 说明里不复述/不引用模型那句完成声明', !/五步全部执行完毕/.test(s1));

  const s2 = buildPausedStatement({ label: '执行暂停：连续无进展，已停止空转', reason: 'no_progress', tools: 20, withheldChars: 0, receipts: [] });
  T('S10 无扣留文字时不提「拦下」', !/拦下/.test(s2));
  T('S11 无写入回执时明确说没收到写入回执', /没收到写入回执/.test(s2));
  T('S12 无失败回执时不出现「写入失败」', !/写入失败/.test(s2));

  // 磁盘核对（new51d F07 二次复测教训：暂停时并行发出的写调用已落盘，但 completed 回执没等到）
  const s16 = buildPausedStatement({
    label: '执行暂停：已达 3 次工具调用预算', reason: 'tool_budget', tools: 3, overrun: 6, withheldChars: 1245,
    receipts: [], diskScanned: true, diskFiles: ['a1.md', 'a2.md', 'a3.md', '2026-12-18-情况汇报/汇报.md'],
  });
  T('S16 回执为空但磁盘有文件：回执句注明「不等于没写，见下一条」', /没收到写入回执（不等于没写，见下一条）/.test(s16));
  T('S17 磁盘核对列出本轮新建/改动文件（数量+文件名）', /磁盘核对（按修改时间）：本轮新建\/改动了 4 个文件：a1\.md、a2\.md、a3\.md、2026-12-18-情况汇报\/汇报\.md。/.test(s16));
  T('S17b 磁盘行不误称「没有写入类回执」', !/没有写入类回执/.test(s16));
  const many = [];
  for (let i = 0; i < 9; i++) many.push('f' + i + '.md');
  const s18 = buildPausedStatement({ label: '执行暂停', reason: 'tool_budget', tools: 3, receipts: [], diskScanned: true, diskFiles: many });
  T('S18 文件多时只列前 6 个 + 「等」', /f0\.md、f1\.md、f2\.md、f3\.md、f4\.md、f5\.md 等。/.test(s18) && /9 个文件/.test(s18));
  const s19 = buildPausedStatement({ label: '执行暂停', reason: 'tool_budget', tools: 3, receipts: [], diskScanned: true, diskFiles: [] });
  T('S19 扫了但没扫到 → 明说没有发现本轮新建/改动的文件', /磁盘核对（按修改时间）：没有发现本轮新建或改动的文件。/.test(s19));
  const s20 = buildPausedStatement({ label: '执行暂停', reason: 'tool_budget', tools: 3, receipts: [], diskScanned: false, diskFiles: [] });
  T('S20 没扫成（diskScanned=false）→ 不写磁盘核对行，不猜', !/磁盘核对/.test(s20));
  T('S21 有 ok 回执又有磁盘文件：两行都在、互不冒充', (() => {
    const x = buildPausedStatement({ label: 'L', reason: 'r', tools: 1, receipts: [{ state: 'ok', path: 'C:\\w\\a1.md' }], diskScanned: true, diskFiles: ['a1.md'] });
    return /工具回执：写入成功 1 个文件（a1\.md）。/.test(x) && /磁盘核对（按修改时间）：本轮新建\/改动了 1 个文件：a1\.md。/.test(x);
  })());

  const s3 = buildPausedStatement({ label: '执行暂停', reason: '', tools: 0, withheldChars: 12, receipts: [] });
  T('S13 缺省字段不炸（空 reason / 0 次 / 0 文件）', /已暂停（未完成）/.test(s3) && /工具调用 0 次/.test(s3) && !/undefined/.test(s3) && !/null/.test(s3));

  // overrun：到线后、中止生效前同一步并行发出的调用（F07 复测实测 3 次停线却收到 14 次 tool_call）
  const s4 = buildPausedStatement({ label: '执行暂停：已达 3 次工具调用预算', reason: 'tool_budget', tools: 3, overrun: 11, withheldChars: 1721, receipts: [] });
  T('S14 overrun 如实说明：到线 3 次 + 之后又发出 11 次（已中止、不计入）', /到线时工具调用 3 次/.test(s4) && /又发出 11 次调用，已一并中止（不计入上面的次数）/.test(s4));
  T('S15 overrun 句不把 11 次加进 3 次', !/工具调用 14 次/.test(s4));
}

// ───────── ③ 引擎接线静态断言 ─────────
{
  T('W1 引擎 require 了 deliveryStateGate 并建闸门', /require\('\.\/deliveryStateGate'\)\.createTextGate\(\)/.test(engSrc));
  T('W2 文字回流走闸门（agent_message_chunk → textGate.onText(t).flush）', /if \(textGate\) outT = textGate\.onText\(t\)\.flush/.test(engSrc));
  T('W3 tool_call 分支先放行过程叙述再进缓冲（textGate.onToolCall）', /const g = textGate\.onToolCall\(\);/.test(engSrc));
  T('W4 正常结束放行最后一段（textGate.take(\'delivered\')）', /textGate\.take\('delivered'\)/.test(engSrc));
  // new51e：暂停终态扩为 paused_budget | paused_stage（pausedState 变量），断言改等价形式；扣留行为未变（_n51e I1–I9 另有覆盖）
  T('W5 paused 分支扣留（textGate.take(paused_stage|paused_budget)）', /textGate\.take\((?:pausedState|'paused_budget')\)/.test(engSrc));
  T('W6 paused 分支由运行时生成暂停说明（buildPausedStatement）', /dsg\.buildPausedStatement\(\{/.test(engSrc));
  // 顺序：paused 分支里「发暂停说明」必须在「发 phase/notice」之前
  const iPausedBranch = engSrc.indexOf("if (budgetStop) {");
  const iStmt = engSrc.indexOf('dsg.buildPausedStatement({', iPausedBranch);
  const iPhase = engSrc.indexOf('acceptance_state: pausedState', iPausedBranch); // new51e：终态为变量 pausedState（paused_budget|paused_stage）
  T('W7 暂停说明在 phase(paused_budget) 之前发出', iPausedBranch > 0 && iStmt > iPausedBranch && iPhase > iStmt, { iPausedBranch, iStmt, iPhase });
  // 顺序：paused 分支里扣留发生在 buildPausedStatement 之前
  const iTake = engSrc.indexOf('textGate.take(pausedState)', iPausedBranch); // new51e 同上
  T('W8 先扣留、再按扣留字数生成说明', iTake > iPausedBranch && iStmt > iTake);
  T('W9 execution 帧带 withheld_draft_chars', /withheld_draft_chars: withheldChars/.test(engSrc));
  T('W10 goal.budgetStop 记 withheld_chars，草稿只进审计字段 lastPausedDraft', /withheld_chars: withheldChars/.test(engSrc) && /goal\.lastPausedDraft = draftSample\.slice\(0, 2000\)/.test(engSrc));
  T('W11 测试注入钩子（DOUYA_EXEC_SELFTEST=no_progress_default）存在', /DOUYA_EXEC_SELFTEST === 'no_progress_default'/.test(engSrc));
  T('W12 失败/用户叫停分支 drain 放行（不吞字）', (engSrc.match(/textGate\.drain\(\)/g) || []).length >= 2);
  T('W13 引擎里没有对模型正文做完成关键词过滤/截断', !/(全部完成|执行完毕).*?(replace|slice\(0,\s*-|truncate)/.test(engSrc));
  T('W14 暂停帧的数字用「停止瞬间冻结值」（stopTools/stopRounds）+ overrun 单列', /tool_calls: stopTools, overrun_calls: overrun, visual_rounds: stopRounds/.test(engSrc) && /budgetStop && typeof budgetStop\.tools === 'number'/.test(engSrc));
  T('W15 暂停说明把 overrun 传进去', /tools: stopTools,\s*\n\s*overrun,/.test(engSrc));
  T('W16 暂停前做磁盘核对（walkDisk → diskFiles/diskScanned）并传进说明', /walkDisk\(cwd, 0\)/.test(engSrc) && /diskFiles,\s*\n\s*diskScanned,/.test(engSrc));
  T('W17 本轮开始时刻 turnStartMs 在扫描之前定义', engSrc.indexOf('const turnStartMs = Date.now()') > 0 && engSrc.indexOf('const turnStartMs = Date.now()') < engSrc.indexOf('const since = turnStartMs - 1500'));
}

console.log('\nRESULT pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);
