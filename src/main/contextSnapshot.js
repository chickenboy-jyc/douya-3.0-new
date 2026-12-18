/**
 * 会话上下文快照 / DSH 会话轮换（P0，2026-11-20；new23 修，2026-12-15）。
 *
 * 问题：同一话题聊很久时，DSH 会一直沿用旧 session，历史在模型侧不断累积；
 *   前端也一直带全量 messages。这里在达到阈值时：
 *   1) 用一次轻量模型调用生成**结构化 JSON 快照**（目标/约束/决定/逐项状态/产物/失败/待办）；
 *   2) 关闭旧 DSH session，开新 session，把快照作为前缀带给模型；
 *   3) 旧原文仍由 sessions.events.jsonl 归档，不在 prompt 里。
 *
 * new23 修（第二题实测暴露）：
 *   - messageStats 的轮次只算「有正文的 assistant 回复」（原来 count = msgs.length，把 acceptance / notice /
 *     tool_call 也算进去，12 条阈值聊两轮就超，第 6 轮起每轮都换会话）；
 *   - 阈值抬到 40 轮 / 40000 字；轮换后按「自上次轮换以来新增的消息」重新计数（entry.rotatedAtRaw 切片）；
 *   - 快照 max_tokens 1200 → 2400，并要求总长 ≤ 2000 字；返回后 parseSnapshot 校验 JSON，
 *     不合法重试一次，两次都不合法就用 fallbackSnapshot（富兜底：首条用户消息原文 + 全部用户指令时间线）；
 *   - SNAPSHOT_PROMPT 增加 items（逐页/逐条当前状态、最近一次修改轮次、是否改过），并要求未改过的对象也列出；
 *   - fallbackSnapshot 不再清空 constraints / todos：保留首条 user 原文（最初设定/大纲/规则）与全部 user 指令。
 */
'use strict';

const SNAPSHOT_PROMPT = [
  '你是豆芽的会话快照器。把较早的对话压成机器可读的 JSON，供后续 Agent 接着做，不要写解释。',
  '必须保留：用户目标、硬约束/边界、已确认的决定、产物绝对路径、失败过的方案与原因、待办、当前版本号。',
  '如果有「逐页 / 逐条 / 逐项被反复修改」的对象（PPT 页、章节、表单、清单等），必须把它们**当前的状态逐条**写进 items，不能只写动作流水：',
  'items 每条 = {"id":"对象标识，如 P3 / 第3页","title":"当前标题或名称","state":"当前内容要点（已改后的值，不是原始值）","lastRound":"最近一次被改是第几轮/第几条指令、改了什么","changed":"改过 / 未改过","changes":"累计改动次数"}',
  '没被改过的对象也要列进 items，changed 标「未改过」，title/state 写原始内容。',
  'decisions 只写口径与规则类决定（如「只改点名处」「第 5/10/15 轮交状态表」）；逐项改动一律写进 items。',
  '输出严格 JSON（一行，不要 markdown 代码块，不要注释，不要省略任何字段）；总长度控制在 2000 字以内。',
  '{"goal":"","constraints":[],"decisions":[],"items":[],"artifacts":[],"failures":[],"todos":[],"baselineVersion":""}',
].join('\n');

const SNAPSHOT_RETRY_NOTE = '上一次输出不是合法 JSON（可能被截断或带了代码块）。这次只输出一个合法的 JSON 对象，不要 markdown 代码块，items 每条压到一行，总长 ≤ 1800 字。';

const DEFAULT_MAX_TURNS = 40;
const DEFAULT_MAX_CHARS = 40000;
const DEFAULT_SNAPSHOT_MAX_TOKENS = 2400;

function num(v, d) { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; }

/**
 * 统计口径：count = 已完成的对话轮次（有正文的 assistant 回复数）；
 * acceptance / notice / tool_call / 空消息都不算轮次，chars 仍按 user+assistant 正文累计。
 */
function messageStats(messages) {
  const msgs = Array.isArray(messages) ? messages : [];
  let chars = 0;
  let turns = 0;
  let users = 0;
  for (const m of msgs) {
    if (!m) continue;
    if (m.role !== 'user' && m.role !== 'assistant') continue;
    const c = typeof m.content === 'string' ? m.content : '';
    if (!c.trim()) continue;
    chars += c.length;
    if (m.role === 'user') users += 1;
    else turns += 1;
  }
  return { count: turns, raw: msgs.length, users, chars, tokensApprox: Math.round(chars / 2) };
}

/** 自上次轮换以来新增的消息（新 dsh session 实际只见过这些 + 快照）。 */
function freshMessages(messages, entry) {
  const msgs = Array.isArray(messages) ? messages : [];
  if (!entry || !Number.isFinite(entry.rotatedAtRaw) || entry.rotatedAtRaw <= 0) return msgs;
  if (entry.rotatedAtRaw >= msgs.length) return [];
  return msgs.slice(entry.rotatedAtRaw);
}

function shouldRotate(messages, cfg) {
  const s = messageStats(messages);
  const maxCount = num(cfg && cfg.contextMaxTurns, DEFAULT_MAX_TURNS);
  const maxChars = num(cfg && cfg.contextMaxChars, DEFAULT_MAX_CHARS);
  return s.count > maxCount || s.chars > maxChars;
}

/** 规则兜底：保留首条用户消息原文（最初的大纲/规则）+ 全部用户指令时间线 + 最近几条回复。 */
function fallbackSnapshot(messages) {
  const msgs = Array.isArray(messages) ? messages : [];
  const users = msgs.filter((m) => m && m.role === 'user').map((m) => String(m.content || '').trim()).filter(Boolean);
  const assistants = msgs.filter((m) => m && m.role === 'assistant').map((m) => String(m.content || '').trim()).filter(Boolean);
  const artifacts = [];
  for (const t of assistants) {
    const m = t.match(/[A-Za-z]:\\[^\s，。；;、）)\]】"']+/g) || [];
    for (const p of m) artifacts.push(p.replace(/[。，；;、]+$/, ''));
  }
  const firstUser = users[0] || '';
  const timeline = users.slice(0, 80).map((u, i) => `#${i + 1} ${u.replace(/\s+/g, ' ').slice(0, 240)}`);
  return JSON.stringify({
    goal: users.slice(-2).join(' / ').slice(0, 500),
    constraints: firstUser ? ['【首条用户消息原文（基准：最初的设定 / 大纲 / 规则，不得改口径）】\n' + firstUser.slice(0, 6000)] : [],
    decisions: assistants.slice(-4).map((x) => x.slice(0, 500)),
    items: [],
    artifacts: Array.from(new Set(artifacts)).slice(0, 20),
    failures: [],
    todos: [],
    baselineVersion: '',
    degraded: '摘要模型不可用，以下为规则兜底：已保留首条用户消息原文与全部用户指令时间线；逐项（items）状态未抽取，需要时以首条消息原文 + 用户指令时间线为准，不确定就向用户确认，不要凭空补。',
    userTimeline: timeline,
  });
}

/** 校验并规范化快照 JSON；不合法返回 null。 */
function parseSnapshot(text) {
  if (!text) return null;
  let t = String(text).trim();
  t = t.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  t = t.slice(a, b + 1);
  let o;
  try { o = JSON.parse(t); } catch (e) {
    try { o = JSON.parse(t.replace(/,\s*([}\]])/g, '$1')); } catch (e2) { return null; }
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  const arr = (v) => (Array.isArray(v) ? v : (v == null || v === '' ? [] : [typeof v === 'string' ? v : JSON.stringify(v)]));
  const out = {
    goal: typeof o.goal === 'string' ? o.goal : (o.goal ? JSON.stringify(o.goal) : ''),
    constraints: arr(o.constraints),
    decisions: arr(o.decisions),
    items: arr(o.items),
    artifacts: arr(o.artifacts),
    failures: arr(o.failures),
    todos: arr(o.todos),
    baselineVersion: typeof o.baselineVersion === 'string' ? o.baselineVersion : '',
  };
  if (typeof o.degraded === 'string' && o.degraded) out.degraded = o.degraded;
  if (arr(o.userTimeline).length) out.userTimeline = arr(o.userTimeline);
  // 全是空的快照视为无效（比不轮换更糟）
  if (!out.goal && !out.constraints.length && !out.decisions.length && !out.items.length) return null;
  return out;
}

async function callSnapshotModel(messages, cfg, attempt) {
  const base = String((cfg && cfg.baseURL) || '').replace(/\/+$/, '');
  const model = String((cfg && (cfg.tigerSummaryModel || cfg.model)) || '').trim();
  if (!base || !model) throw new Error('没有可用的摘要模型配置');
  const url = base.endsWith('/chat/completions') ? base : base + '/chat/completions';
  const headers = { 'Content-Type': 'application/json' };
  if (cfg && cfg.apiKey) headers.Authorization = 'Bearer ' + cfg.apiKey;
  const convo = (Array.isArray(messages) ? messages : [])
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant'))
    .slice(-60)
    .map((m) => (m.role === 'user' ? '用户：' : '豆芽：') + String(m.content || '').slice(0, 1800))
    .join('\n');
  const sys = attempt && attempt > 1 ? SNAPSHOT_PROMPT + '\n' + SNAPSHOT_RETRY_NOTE : SNAPSHOT_PROMPT;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 30000);
  try {
    const r = await fetch(url, {
      method: 'POST', headers, signal: ac.signal,
      body: JSON.stringify({
        model,
        messages: [{ role: 'system', content: sys }, { role: 'user', content: convo }],
        temperature: 0.1,
        max_tokens: num(cfg && cfg.snapshotMaxTokens, DEFAULT_SNAPSHOT_MAX_TOKENS),
        stream: false,
      }),
    });
    if (!r.ok) throw new Error('摘要模型 HTTP ' + r.status);
    const j = await r.json();
    const text = String((j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '').trim();
    if (!text) throw new Error('摘要模型空输出');
    return text;
  } finally { clearTimeout(timer); }
}

/**
 * @returns {Promise<{rotated:boolean, summary?:string, stats?:object, reason?:string, degraded?:boolean}>}
 */
async function rotateIfNeeded({ payload, cfg, cli, entry, mcpServers }) {
  const messages = payload && Array.isArray(payload.messages) ? payload.messages : [];
  if (entry && Number.isFinite(entry.rotatedAtRaw) && entry.rotatedAtRaw > messages.length) entry.rotatedAtRaw = 0;
  const fresh = freshMessages(messages, entry);
  const stats = messageStats(fresh);
  if (!entry || !shouldRotate(fresh, cfg)) return { rotated: false, stats };

  // 1) 生成快照：最多试 2 次，必须能 JSON.parse；两次都失败才退富兜底
  let parsed = null;
  let lastErr = '';
  for (let attempt = 1; attempt <= 2 && !parsed; attempt++) {
    try {
      const raw = await callSnapshotModel(fresh.length ? fresh : messages, cfg, attempt);
      parsed = parseSnapshot(raw);
      if (!parsed) lastErr = '摘要不是合法 JSON（len=' + raw.length + '）';
    } catch (e) { lastErr = (e && e.message) || String(e); }
  }
  let degraded = false;
  if (!parsed) {
    degraded = true;
    try { parsed = parseSnapshot(fallbackSnapshot(fresh.length ? fresh : messages)); } catch (e) { parsed = null; }
    if (!parsed) {
      console.warn('[dsh-engine] context rotate skipped: snapshot invalid (' + lastErr + ')');
      return { rotated: false, stats, reason: 'snapshot-invalid' };
    }
    console.warn('[dsh-engine] snapshot model failed, using rich fallback:', lastErr);
  }
  const summary = JSON.stringify(parsed);

  try { await cli.close(entry.sessionId); } catch { /* ignore */ }
  const s = await cli.newSession({
    cwd: entry.cwd,
    model: entry.model,
    effort: (cfg && cfg.dshEffort) || process.env.DOUYA_DSH_EFFORT || 'high',
    mcpServers: Array.isArray(mcpServers) ? mcpServers : [],
  });
  entry.sessionId = s.sessionId;
  entry.configOptions = s.configOptions || entry.configOptions || [];
  entry.rotatedAtRaw = messages.length;
  console.log('[dsh-engine] context rotated; stats=', JSON.stringify(stats), 'summary chars=', summary.length, degraded ? '(fallback)' : '');
  return { rotated: true, summary, stats, degraded };
}

module.exports = { shouldRotate, messageStats, rotateIfNeeded, fallbackSnapshot, callSnapshotModel, parseSnapshot, freshMessages };
