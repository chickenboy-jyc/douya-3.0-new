'use strict';
/**
 * stageBudget.js —— new51e · 四阶段预算（在全局 execBudget 之上做「阶段状态 + 阶段预算分配 + 交付预留区」）
 *
 * 需求方 2026-12-18 16:32 拍板（new51e 唯一范围之一）：
 *   · S1 需求理解 / S2 方案与执行 / S3 检查与修改 / S4 最终交付；S4 预留 15% 不可被 S1–S3 借用。
 *   · 阶段阈值首先是软预算：到线先提醒，不立即暂停；全局四道硬闸继续有效、不推翻。
 *   · S1–S3 可用净额耗尽且任务未进 S4 ⇒ 暂停并说明原因，不能偷偷挪用最后的交付储备。
 *   · 阶段状态来自引擎（按工具事件判定），模型自报不算；状态条显示「阶段 n/4 · 名称」，聊天不显示。
 *   · 阈值全部可配置（env DOUYA_STAGE_LIMITS），第一轮只试运行、不固化。
 *
 * 数值口径（分母 = 全局 call 闸 toolPause，默认 100）：
 *   understand = 12（绝对次数，S1 只读阶段）; exec = 55% ⇒ 55 次; check = 25% ⇒ 25 次; reserve = 15% ⇒ 15 次
 *   netCap（S1–S3 合计净上限）= toolPause − reserveCalls
 *   单阶段软上限只是「分配」：真实可用 = min(本阶段剩余, S1–S3 剩余净额) —— 没用完的可向后借，但不能突破净额。
 *   小闸门：reserveCalls = max(reserveMinCalls, floor(toolPause × reserve%))
 *
 * 纯逻辑、不依赖 electron/fs；引擎把 tool_call / 写回执成功 / tick / 澄清 喂进来。
 */

const STAGES = ['S1', 'S2', 'S3', 'S4'];
const STAGE_CN = { S1: '需求理解', S2: '方案与执行', S3: '检查与修改', S4: '最终交付' };
const STAGE_LABELS = { S1: '阶段 1/4 · 需求理解', S2: '阶段 2/4 · 方案与执行', S3: '阶段 3/4 · 检查与修改', S4: '阶段 4/4 · 最终交付' };

const DEFAULTS = {
  enabled: true,
  understand: 12,     // S1 只读调用软上限（绝对次数）
  exec: 55,           // S2 软上限（% of toolPause）
  check: 25,          // S3 软上限（% of toolPause）
  reserve: 15,        // S4 预留（% of toolPause），不可被 S1–S3 借用
  reserveMinCalls: 1, // 小闸门兜底：预留至少 1 次
  clarifyRounds: 2,   // 澄清轮上限（引擎按默认假设开工的既有先例）
};

function limitsFromEnv() {
  const L = Object.assign({}, DEFAULTS);
  try {
    const s = process.env.DOUYA_STAGE_LIMITS;
    if (s) {
      const j = JSON.parse(s);
      for (const k of Object.keys(DEFAULTS)) {
        if (k === 'enabled') { if (typeof j.enabled === 'boolean') L.enabled = j.enabled; continue; }
        if (typeof j[k] === 'number' && j[k] >= 0) L[k] = j[k];
      }
    }
  } catch { /* 坏 JSON 用默认值 */ }
  return L;
}

// ── 工具分类（阶段判定只按工具事件，不看模型说了什么） ──
const CHECK_RE = /(browser[_-]?verify|desktop[_-]?verify|screenshot|screen[_-]?shot|shot[_-]?cdp|read[_-]?image|readimage|modlens|(^|[_\-\s.])(verify|check|audit|lint|inspect)([_\-\s.]|$))/i;
const ACTIVE_RE = /(^|[^a-z])(write|writefile|edit|create|new|patch|apply|save|append|insert|modify|update|replace|touch|put|generate|export|deploy|mkdir|move|rename|remove|delete|kill|install|poster|chart|ppt|docx?|excel|pdf)([^a-z]|$)/i;
const SHELL_RE = /(^|__|\b)(pwsh|powershell|bash|sh|shell|exec|execute|run_command|terminal)(\b|__|$)/i;
const CHECK_ARGS_RE = /(npm\s+(run\s+)?test|node\s+.*(test|verify)|pytest|playwright|browser[_-]?verify|screenshot|截图|verify\.js|lint)/i;

/** 工具调用分类：'check' | 'active' | 'read' */
function classifyCall(name, args) {
  const n = String(name || '');
  const a = String(args || '');
  if (CHECK_RE.test(n)) return 'check';
  if (SHELL_RE.test(n)) return CHECK_ARGS_RE.test(a) ? 'check' : 'active';
  if (ACTIVE_RE.test(n)) return 'active';
  return 'read';
}

function createStageBudget(opts) {
  const o = opts || {};
  const L = Object.assign({}, limitsFromEnv(), (o.limits) || {});
  const ex = o.execLimits || {};
  const toolPause = Number(ex.toolPause) > 0 ? Number(ex.toolPause) : 100;
  const minPause = Number(ex.minPause) > 0 ? Number(ex.minPause) : 15;

  const reserveCalls = Math.max(L.reserveMinCalls, Math.floor(toolPause * L.reserve / 100));
  const netCap = Math.max(0, toolPause - reserveCalls);           // S1–S3 合计净上限
  const capExec = Math.max(1, Math.floor(toolPause * L.exec / 100));
  const capCheck = Math.max(1, Math.floor(toolPause * L.check / 100));
  const capUnderstand = Math.max(1, Math.floor(L.understand));
  const reserveMs = Math.floor(minPause * 60000 * L.reserve / 100);
  const netCapMs = Math.max(0, minPause * 60000 - reserveMs);

  const st = {
    stage: 'S1',
    used: { S1: 0, S2: 0, S3: 0, S4: 0 },
    ms: { S1: 0, S2: 0, S3: 0, S4: 0 },
    over: { S1: false, S2: false, S3: false, S4: false },
    noticesSent: new Set(),
    writeOkPending: false,
    clarify: 0,
    startedAt: Date.now(),
    lastTickAt: Date.now(),
    stopped: null,
  };

  const enabled = L.enabled !== false;
  const capOf = (s) => (s === 'S1' ? capUnderstand : s === 'S2' ? capExec : s === 'S3' ? capCheck : reserveCalls);
  const used123 = () => st.used.S1 + st.used.S2 + st.used.S3;

  function notice(key, text) {
    if (!enabled) return null;
    if (st.noticesSent.has(key)) return null;
    st.noticesSent.add(key);
    return text;
  }

  const SOFT_TEXT = {
    S1: '🧭 阶段预算：需求理解（只读）已到试运行软上限 ' + capUnderstand + ' 次——请完成必要澄清并进入方案与执行阶段（阶段预算只是软预算，任务不会因此被停，但再继续只在原地打转就会被记为超额）。',
    S2: '🧭 阶段预算：方案与执行已到试运行软上限 ' + capExec + ' 次——先收窄范围、把已有结论落成方案，准备进入检查与修改；别在次要环节继续扩大研究。',
    S3: '🧭 阶段预算：检查与修改已到试运行软上限 ' + capCheck + ' 次——收尾：核对文件、整理结果，进入最终交付。',
  };

  function stop(reason, extra) {
    if (st.stopped) return st.stopped;
    const ex2 = extra || {};
    const stage = st.stage;
    const d = {
      reason: 'stage_budget',
      via: reason,
      stage,
      used: Object.assign({}, st.used),
      netCap,
      reserveCalls,
      tools: used123(),
      at: Date.now(),
      label: '执行暂停：' + stage + ' ' + STAGE_CN[stage] + ' 阶段预算到线（S1–S3 合计 ' + used123() + '/' + netCap + ' 次，S4 预留 ' + reserveCalls + ' 次未被动用）',
      notice: '🧭 阶段预算：' + STAGE_CN[stage] + '阶段的 S1–S3 净预算已用尽（' + used123() + '/' + netCap + ' 次工具调用，交付预留区 ' + reserveCalls + ' 次没有被动用），按规则先暂停。已写出的文件都在；回「继续」我接着做并给新一轮预算。',
      stageInfo: 'S1 需求理解 ' + st.used.S1 + ' 次 / S2 方案与执行 ' + st.used.S2 + ' 次 / S3 检查与修改 ' + st.used.S3 + ' 次；S1–S3 净额上限 ' + netCap + ' 次已用尽，最终交付预留区 ' + reserveCalls + ' 次未被动用（' + (ex2.viaText || '阶段预算到线') + '）',
    };
    st.stopped = d;
    return d;
  }

  /** 每次 tool_call 调一次。返回 {notes|notices:[], stageChanged?, stop?} */
  function onToolCall(e) {
    if (!enabled) return { notices: [] };
    if (st.stopped) return { notices: [], stop: st.stopped };
    const ev = e || {};
    const cls = classifyCall(ev.name, ev.args);
    const now = Date.now();
    if (now > st.lastTickAt) { st.ms[st.stage] += (now - st.lastTickAt); st.lastTickAt = now; }

    const out = { notices: [] };
    let changed = '';

    // ── 1. 迁移（纯规则） ──
    if (st.stage === 'S1') {
      if (cls === 'check') { st.stage = 'S3'; changed = 'S3'; }
      else if (cls === 'active') { st.stage = 'S2'; changed = 'S2'; }
    } else if (st.stage === 'S2') {
      if (cls === 'check') { st.stage = 'S3'; changed = 'S3'; }
    } else if (st.stage === 'S3') {
      // 「最后一次写回执成功后的下一次调用」且不是检查类 → 收尾，进 S4
      if (cls !== 'check' && st.writeOkPending) { st.stage = 'S4'; changed = 'S4'; }
    }
    st.writeOkPending = false;
    if (changed) out.stageChanged = st.stage;

    // ── 2. 计数 ──
    if (st.stage === 'S4') {
      st.used.S4++;
      return out; // 预留区由全局四道闸兜底（netCap + reserveCalls = toolPause）
    }

    // S1–S3：先看净额还够不够（净额已用尽且不在 S3 → 停；S3 则滚进 S4 预留区）
    if (used123() >= netCap) {
      if (st.stage === 'S3') {
        st.stage = 'S4'; st.used.S4++;
        out.stageChanged = 'S4';
        return out;
      }
      return { notices: out.notices, stop: stop('calls') };
    }

    st.used[st.stage]++;
    const u = st.used[st.stage];
    const cap = capOf(st.stage);
    if (u > cap) st.over[st.stage] = true;
    if (u >= cap) {
      const n = notice('soft:' + st.stage, SOFT_TEXT[st.stage]);
      if (n) out.notices.push(n);
    }

    // S3 在净额附近 → 进 S4（把剩余额度留给交付）
    if (st.stage === 'S3' && used123() >= netCap) {
      st.stage = 'S4';
      out.stageChanged = 'S4';
      return out;
    }
    // S1 / S2 刚好吃满净额 → 立刻停（还没进入交付阶段，不许继续）
    if (st.stage !== 'S4' && used123() >= netCap) {
      return { notices: out.notices, stop: stop('calls') };
    }
    return out;
  }

  /** 写回执成功（磁盘文件真的变了）→ 下一次「非检查」调用可进 S4。 */
  function markWriteOk() {
    if (st.stopped || st.stage !== 'S3') return;
    st.writeOkPending = true;
  }

  /** 澄清轮（提问等确认）。超过 clarifyRounds ⇒ 引擎按默认假设开工（不硬停）。 */
  function noteClarify() {
    st.clarify++;
    const over = st.clarify > L.clarifyRounds;
    return { clarify: st.clarify, overCap: over };
  }

  /** 定时器（~20s）：时间维度的预留区。S1/S2 用完净时长 → 停；S3 用完 → 进 S4。 */
  function tick(nowMs) {
    if (!enabled) return { notices: [] };
    if (st.stopped) return { notices: [], stop: st.stopped };
    const now = (typeof nowMs === 'number') ? nowMs : Date.now();
    if (now > st.lastTickAt) { st.ms[st.stage] += (now - st.lastTickAt); st.lastTickAt = now; }
    const elapsed = now - st.startedAt;
    if (elapsed >= netCapMs) {
      if (st.stage === 'S3') { st.stage = 'S4'; return { notices: [], stageChanged: 'S4' }; }
      return { notices: [], stop: stop('time', { viaText: '时间维度：已执行 ' + Math.round(elapsed / 60000) + ' 分钟，S1–S3 净时长用尽' }) };
    }
    return { notices: [] };
  }

  /** 本轮正常交付：终态显示为 S4（即使没再发生工具调用）。 */
  function finishDelivered() {
    st.stage = 'S4';
    return st.stage;
  }

  function snapshot() {
    return {
      enabled,
      stage: st.stage,
      label: STAGE_LABELS[st.stage],
      used: Object.assign({}, st.used),
      ms: Object.assign({}, st.ms),
      over: Object.assign({}, st.over),
      caps: { S1: capUnderstand, S2: capExec, S3: capCheck, S4: reserveCalls },
      netCap, reserveCalls,
      used123: used123(),
      clarify: st.clarify,
      limits: L,
      stopped: st.stopped ? 'stage_budget' : null,
    };
  }

  return {
    onToolCall, markWriteOk, noteClarify, tick, finishDelivered, snapshot,
    limits: L, state: st, caps: { S1: capUnderstand, S2: capExec, S3: capCheck, S4: reserveCalls }, netCap, reserveCalls,
  };
}

module.exports = { createStageBudget, limitsFromEnv, classifyCall, STAGES, STAGE_CN, STAGE_LABELS, DEFAULTS, CHECK_RE, ACTIVE_RE };
