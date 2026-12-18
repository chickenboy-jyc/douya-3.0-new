'use strict';
/**
 * execBudget.js —— new51c · 执行控制（需求方 2026-12-18 裁定「分阶段预算 + 循环熔断，不给全局死上限」的引擎落地）
 *
 * 三个旋钮（互不替代）：
 *   ① 视觉自检专用上限：完整视觉检查最多 3 轮（每轮桌面/移动/平板各 1 次截图；超次只提示不打断）；
 *      达到 3 轮后**再出现**视觉检查调用 → 停止（reason: visual_rounds）。
 *   ② 无进展熔断：每 noProgressWindow 次工具调用结算一次——
 *        有成功的写类回执且文件真的变了（mtime/size 变化）→ 有进展，strikes 清零；
 *        没有文件变化 且 该窗口内 ≥40% 是重复签名调用（同一工具 + 同参数）→ strikes+1；
 *        连续 noProgressStrikes 个窗口如此 → 停止（reason: no_progress）。
 *      这样「长时间竞品研究」（查询词各不相同）不会被误杀，反复截图/滚动才杀。
 *   ③ 全任务预算：60 次工具调用 → 提醒一次；100 次 → 暂停等确认（reason: tool_budget）；
 *      10 分钟 → 阶段摘要提醒；15 分钟 → 暂停等确认（reason: time_budget）。
 *      预算到了 = 暂停并汇报，**不是**「任务完成」也不是「失败」。
 *
 * 试运行参数（需求方给的初始值，不是永久标准）：见 LIMITS；可用 env DOUYA_EXEC_LIMITS（JSON）覆盖（测试/校准用）。
 * 本模块纯逻辑、不依赖 electron/fs；引擎把 tool_call / 写回执 / 定时 tick 喂进来。
 */

const DEFAULTS = {
  toolNotice: 60,
  toolPause: 100,
  minNotice: 10,
  minPause: 15,
  visualRounds: 3,
  noProgressWindow: 10,
  noProgressStrikes: 2,
};

function limitsFromEnv() {
  const L = Object.assign({}, DEFAULTS);
  try {
    const s = process.env.DOUYA_EXEC_LIMITS;
    if (s) {
      const j = JSON.parse(s);
      for (const k of Object.keys(DEFAULTS)) if (typeof j[k] === 'number' && j[k] > 0) L[k] = j[k];
    }
  } catch { /* 忽略坏 JSON，用默认值 */ }
  return L;
}

const VISUAL_RE = /(browser[_-]?verify|desktop[_-]?verify|screenshot|screen[_-]?shot|shot[_-]?cdp|grab\.mjs|read[_-]?image|readimage|playwright|截图)/i;
const READ_IMG_RE = /(read[_-]?image|readimage|modlens_read_image)/i;
const WRITE_RE = /(^|[^a-z_])(write|writefile|edit|create|new|patch|apply|save|append|insert|modify|update|replace|touch|put|generate|export)|(写入|写文件|保存|创建|新建|编辑|修改|追加|导出|生成)/i;

/** 从工具参数文本里猜视口档：桌面 / 移动 / 平板。 */
function viewportOf(argsText) {
  const s = String(argsText || '');
  if (/(^|[^0-9])(375|390|414)([^0-9]|$)|--w\s*3[0-9]{2}\b|mobile|手机|移动/i.test(s)) return 'mobile';
  if (/(^|[^0-9])(768|820|834)([^0-9]|$)|--w\s*7[0-9]{2}\b|tablet|pad\b|平板/i.test(s)) return 'tablet';
  if (/(^|[^0-9])(1280|1366|1440|1536|1920)([^0-9]|$)|--w\s*(1[0-9]{3}|[89][0-9]{2})\b|desktop|桌面/i.test(s)) return 'desktop';
  return 'unknown';
}

function sigOf(name, args) {
  const s = (String(name || '') + '|' + String(args || '').replace(/\s+/g, ' ').trim().slice(0, 140)).toLowerCase();
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return 's' + (h >>> 0).toString(36);
}

function createExecBudget(opts) {
  const L = Object.assign({}, limitsFromEnv(), (opts && opts.limits) || {});
  const st = {
    tools: 0,
    noticesSent: new Set(),
    visualRounds: 0,      // 已「封轮」的视觉检查轮数（一轮 = 一组视觉检查 + 其后的修改）
    inVisualRound: false,
    roundShots: { desktop: 0, mobile: 0, tablet: 0, unknown: 0 },
    writes: new Map(),    // path -> {mtimeMs,size}
    progressSinceWindow: false,
    windowSigs: new Map(),// sig -> count（当前窗口 10 次调用）
    windowCalls: 0,
    strikes: 0,
    startedAt: Date.now(),
    stopped: null,
    overrun: 0,           // new51d：已停止后仍收到的 tool_call 数（同一步里并行发出、abort 尚未生效）——不计入 tools，单独如实上报
  };

  function notice(key, text) {
    if (st.noticesSent.has(key)) return null;
    st.noticesSent.add(key);
    return text;
  }

  /** 每次 tool_call（工具发起）调一次。返回 {notices:[], stop?:{reason,label,notice}} */
  function onToolCall(e) {
    const ev = e || {};
    const name = String(ev.name || '');
    const args = String(ev.args || '');
    // new51d · 已停止后的后续调用（同一步里并行发出、abort 尚未生效）：不计入 tools，只记 overrun，不再发通知
    if (st.stopped) { st.overrun++; return { notices: [], stop: st.stopped }; }
    st.tools++;
    st.windowCalls++;
    const sg = sigOf(name, args);
    st.windowSigs.set(sg, (st.windowSigs.get(sg) || 0) + 1);

    const out = { notices: [] };
    // 视觉检查的判定：**看工具名**（browser_verify / read_image / screenshot …），或「shell 命令里在跑截图脚本」。
    // 不能拿 args 全文去匹配截图词：edit/write 的参数里只要出现「截图 / screenshot / read_image」这些字（HTML 正文里很常见），
    // 就会被误当成视觉检查——既把轮数算错，又让「写文件」封不了轮（new51c 实机 F03 实测踩到）。
    const SHELL_RE = /(^|__|\b)(pwsh|powershell|bash|sh|shell|exec|execute|run_command|terminal)(\b|__|$)/i;
    const isReadImg = READ_IMG_RE.test(name);
    const isVisualShell = SHELL_RE.test(name) && /(browser[_-]?verify|screenshot|shot[_-]?cdp|grab\.mjs|playwright|截图)/i.test(args);
    const isVisualCore = VISUAL_RE.test(name) || isVisualShell;
    // read_image：只有「已在一轮视觉检查里」或「参数像截图文件」才算视觉检查，否则普通读图（如分析用户的 10 张图片）
    // 会被误判成视觉自检到 3 轮上限而被打断。
    const readImgCounts = isReadImg && (st.inVisualRound || /(screen|shot|截图|verify|page)/i.test(args));
    const isVisual = isVisualCore && (!isReadImg || readImgCounts);
    const isWrite = !isVisual && WRITE_RE.test(name);

    // ── 视觉自检：轮数 & 每轮每档截图次数 ──
    if (isVisual) {
      if (!st.inVisualRound) {
        st.visualRounds++;
        st.inVisualRound = true;
        st.roundShots = { desktop: 0, mobile: 0, tablet: 0, unknown: 0 };
        if (st.visualRounds > L.visualRounds) {
          return { notices: [], stop: stop('visual_rounds') };
        }
      }
      if (isVisual && !isReadImg) {
        const vp = viewportOf(args) || 'unknown';
        st.roundShots[vp] = (st.roundShots[vp] || 0) + 1;
        if ((vp === 'desktop' || vp === 'mobile' || vp === 'tablet') && st.roundShots[vp] > 1) {
          const n = notice('shot:' + st.visualRounds + ':' + vp, '视觉自检：第 ' + st.visualRounds + ' 轮的' + (vp === 'desktop' ? '桌面' : vp === 'mobile' ? '移动' : '平板') + '截图已超过 1 次（试运行上限：每轮每档 1 次）。同一屏不要反复截。');
          if (n) out.notices.push(n);
        }
      }
    } else if (isWrite && st.inVisualRound) {
      // 视觉检查之后开始改东西 → 这一轮视觉检查封轮
      st.inVisualRound = false;
    }

    // ── 全任务预算：次数 ──
    if (st.tools >= L.toolPause) return { notices: out.notices, stop: stop('tool_budget') };
    if (st.tools >= L.toolNotice) {
      const n = notice('tool:notice', '⏱ 执行预算提醒：已用 ' + st.tools + ' 次工具调用（暂停线 ' + L.toolPause + ' 次）。先核对剩余任务与当前进度，别在次要环节反复打磨。');
      if (n) out.notices.push(n);
    }

    // ── 无进展窗口结算 ──
    if (st.windowCalls >= L.noProgressWindow) {
      const total = st.windowCalls;
      let maxDup = 0;
      for (const c of st.windowSigs.values()) if (c > maxDup) maxDup = c;
      const dupRatio = total ? maxDup / total : 0;
      const noProgress = !st.progressSinceWindow && dupRatio >= 0.4;
      if (noProgress) st.strikes++;
      else st.strikes = 0;
      st.windowSigs.clear();
      st.windowCalls = 0;
      st.progressSinceWindow = false;
      if (st.strikes >= L.noProgressStrikes) return { notices: out.notices, stop: stop('no_progress') };
      if (noProgress) {
        const n = notice('np:' + st.strikes, '⚠️ 无进展提醒：最近 ' + total + ' 次工具调用里文件没有实际变化，且多数调用在重复（同工具同参数）。换做法，别原地打转——连续 ' + L.noProgressStrikes + ' 个窗口无进展会自动停止。');
        if (n) out.notices.push(n);
      }
    }
    return out;
  }

  /** 写类回执成功、且磁盘上的文件真的变了 → 记为「有进展」。 */
  function writeOk(w) {
    const o = w || {};
    const p = String(o.path || '');
    if (!p) return;
    const prev = st.writes.get(p);
    const cur = { mtimeMs: Number(o.mtimeMs || 0), size: Number(o.size || 0) };
    st.writes.set(p, cur);
    if (!prev || prev.mtimeMs !== cur.mtimeMs || prev.size !== cur.size) st.progressSinceWindow = true;
  }

  /** 定时器（引擎每 ~20s 调一次）：分钟级提醒 / 暂停。 */
  function tick(nowMs) {
    const now = (typeof nowMs === 'number') ? nowMs : Date.now();
    const mins = (now - st.startedAt) / 60000;
    const out = { notices: [] };
    if (mins >= L.minPause) return { notices: out.notices, stop: stop('time_budget', mins) };
    if (mins >= L.minNotice) {
      const n = notice('min:notice', '⏱ 阶段摘要：本轮已执行 ' + Math.round(mins) + ' 分钟、' + st.tools + ' 次工具调用。汇报当前阶段：做完了什么、卡在哪、还剩什么；超过 ' + L.minPause + ' 分钟会先暂停等你确认。');
      if (n) out.notices.push(n);
    }
    return out;
  }

  function stop(reason, mins) {
    if (st.stopped) return st.stopped;
    const d = {
      reason,
      label: '',
      notice: '',
      // new51d · 停止瞬间的读数冻结在这里：之后同一步里并行发出的调用只进 overrun，不改这两个数
      tools: st.tools,
      visualRounds: st.visualRounds,
      at: Date.now(),
    };
    if (reason === 'visual_rounds') {
      d.label = '执行暂停：视觉自检已达 ' + L.visualRounds + ' 轮上限';
      d.notice = '🎯 执行控制：视觉自检已经做了 ' + L.visualRounds + ' 轮，达到试运行上限，先停。别再来回截图了——未解决的视觉问题先列出来，回「继续」我接着改（会重新给一轮预算）。';
    } else if (reason === 'no_progress') {
      d.label = '执行暂停：连续无进展，已停止空转';
      d.notice = '🛑 执行控制：连续 ' + L.noProgressStrikes + ' 个窗口（每窗口 ' + L.noProgressWindow + ' 次工具调用）文件没有实际变化、调用还在重复，判定为空转，已停止。已完成的内容都在；换条路或回「继续」我再试。';
    } else if (reason === 'tool_budget') {
      d.label = '执行暂停：已达 ' + L.toolPause + ' 次工具调用预算，等你确认';
      d.notice = '⏱ 执行预算：本轮已用 ' + st.tools + ' 次工具调用，按预算规则先暂停（不是失败、也不是完成）。已完成的部分都保留；回「继续」我就接着做，并给新一轮预算。';
    } else if (reason === 'time_budget') {
      d.label = '执行暂停：已执行 ' + L.minPause + ' 分钟，等你确认是否继续';
      d.notice = '⏱ 执行预算：本轮已执行约 ' + (Math.round(mins || ((Date.now() - st.startedAt) / 60000))) + ' 分钟（工具调用 ' + st.tools + ' 次），先暂停做状态检查——不是失败、也不是完成。回「继续」我就接着做。';
    } else {
      d.label = '执行暂停：' + reason;
      d.notice = '执行控制已停止本轮（' + reason + '）。';
    }
    st.stopped = d;
    return d;
  }

  function snapshot() {
    return {
      tools: st.tools, visualRounds: st.visualRounds, strikes: st.strikes, overrun: st.overrun,
      strikesLimit: L.noProgressStrikes, stopped: st.stopped ? st.stopped.reason : null,
      limits: L,
    };
  }

  return { onToolCall, writeOk, tick, snapshot, limits: L, state: st };
}

module.exports = { createExecBudget, limitsFromEnv, viewportOf, sigOf, DEFAULTS, VISUAL_RE, WRITE_RE };
