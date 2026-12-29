'use strict';
/**
 * activityBriefGuard.js —— new53·A · 活动任务前置确认（引擎级「活动 Brief」门禁，2026-12-28 需求方批）
 *
 * 背景（需求方 2026-12-28 实测，两个场景）：
 *   ① 「给我做一个元旦的活动」→ 判 shortConfirm → C4n「我没接上上文…」，模型根本没被调用
 *      （f.target 词表不认「活动 / 策划 / 玩法」，已在 agentEngineDsh.js 补）；
 *   ② 放进 work 之后仍有同一个洞：活动 6 项（地点/人群/预算/场地/目标/时间）里没有「要做成什么形态」
 *      这一项，模型只能拿记忆里上次（上一场那套）当默认 → 需求方原话「不是每次做活动都能记得
 *      要做成什么样子的」。所以要在动工前把「形态 / 给谁看谁执行 / 与上次关系」问出来。
 *
 * 规则（需求方裁定：硬门 + 每项带默认值 + 回一个字就能过）：
 *   · 命中活动类（ACTIVITY_RE）且文本里没说交付形态 → 引擎直接发一条 3 项确认问话，不调 dsh。
 *   · 用户本轮自己说了形态（方案 / 海报 / 脚本 / 排期表 …）→ 不拦（他清楚要什么）。
 *   · 问过两次还没答案 → 按默认（活动方案文档 / 新做一套）开工，并在确认块里标 engine-default
 *     （交付说明必须写明「形态按默认」是假设）。
 *   · 确认后 45 分钟内同会话任意轮 → 注入「已确认」块（不再问），并让 activityBlock（还缺…清单）让位。
 *   · 没提活动 / 取消轮 → 不触发。
 *
 * 状态：userData/activity-briefs.json，按会话 key 存（不挂 goal —— chat 轮没有 goal 也要能记住问过）。
 */
const fs = require('fs');
const path = require('path');

const STORE_FILE = 'activity-briefs.json';
const MAX_SESSIONS = 40;
const PENDING_TTL_MS = 30 * 60 * 1000;
const CONFIRMED_TTL_MS = 45 * 60 * 1000;

/** 与 agentEngineDsh.js 的 ACTIVITY_RE 同义：命中活动类任务 */
const ACTIVITY_RE = /(活动|展会|展台|展位|发布会|沙龙|快闪|路演|年会|开幕|店庆|促销|大促|campaign|会场|展区)/;

/** new53·A-1（12-28 复查修）：评价 / 复盘类，提到「活动」但不是要做一个 → 不问 */
const EVAL_RE = /(不错|挺好|真好|挺成功|很成功|蛮好|厉害|成功|怎么样|如何|为什么|数据|复盘|回顾|效果)/;

/** 请求信号：要做一个活动才问（做 / 办 / 搞 / 策划 / 筹备 / 安排 / 设计 / 组织 / 怎么做 → 问） */
const REQUEST_RE = /(做|办|搞|弄|策划|筹备|准备|安排|设计|执行|组织|落地|上线|怎么[做办搞弄]|来一?[个场份]|开一?[个场]|整一?[个场]|给我|帮我|请你|麻烦)/;

/** 确认后哪些轮才算「还在说这个活动」（防 45 分钟内每条无关消息都被注入活动 Brief） */
const RELATED_RE = /(活动|方案|海报|脚本|排期|预算|时间|地点|人群|目标|流程|直播|社群|落地页|长图|PPT|ppt|视频|文档|策划|促销|形态|改|调整|换|再|继续|沿用|按这|按上|就按|细化|展开|初稿|这稿)/;

const DEFAULT_FORM = '活动方案文档';
const DEFAULT_RELATION = '新做一套';

const DEFAULT_RE = /(按默认|用默认|就按默认|按上面的默认|默认吧|默认就行|你看着办|你定|随便|都行|都可以|你决定|按你的来|按你定的|就按你说的)/;

/** 形态词表（按顺序匹配，先细后粗） */
const FORM_RULES = [
  [/海报/, '海报'],
  [/长图/, '长图'],
  [/落地页|landing/i, '落地页'],
  [/PPT|ppt/, 'PPT'],
  [/直播\s*(脚本|稿)|口播稿/, '直播脚本'],
  [/社群/, '社群玩法'],
  [/排期/, '排期表'],
  [/策划书|策划案|方案|文档/, '活动方案文档'],
  [/脚本/, '脚本'],
  [/视频/, '视频'],
  [/点子|想法|思路|先聊|聊聊|创意|头脑风暴/, '先聊思路'],
];

function nowIso() { return new Date().toISOString(); }
function dataDirOf(cfg) {
  const c = cfg || {};
  return c.userDataDir
    || process.env.DOUYA_USER_DATA_DIR
    || path.join(process.env.APPDATA || path.join(require('os').homedir(), 'AppData', 'Roaming'), 'douya-claw');
}
function fileOf(dataDir) { return path.join(dataDir, STORE_FILE); }

function loadState(dataDir) {
  try {
    const j = JSON.parse(fs.readFileSync(fileOf(dataDir), 'utf8'));
    if (j && j.sessions && typeof j.sessions === 'object') return j;
  } catch { /* 不存在 / 坏了都当空 */ }
  return { v: 1, sessions: {} };
}

function saveState(dataDir, st) {
  try {
    const ks = Object.keys(st.sessions || {});
    if (ks.length > MAX_SESSIONS) {
      ks.sort((a, b) => String(st.sessions[a].at || '').localeCompare(String(st.sessions[b].at || '')));
      for (const k of ks.slice(0, ks.length - MAX_SESSIONS)) delete st.sessions[k];
    }
    const dir = path.dirname(fileOf(dataDir));
    try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
    fs.writeFileSync(fileOf(dataDir), JSON.stringify(st, null, 2));
  } catch (e) { console.warn('[activity-brief] save failed:', (e && e.message) || e); }
}

/** 从文本里认「交付形态」（没认出来 = ''） */
function formFromText(text) {
  const t = String(text || '');
  for (const [re, label] of FORM_RULES) if (re.test(t)) return label;
  return '';
}

/** 解析一口用户回复：给了形态 / 说了按默认 / 给了关系 / 给了给谁看 */
function parseReply(text) {
  const t = String(text || '').trim();
  const form = formFromText(t);
  const isDefault = DEFAULT_RE.test(t);
  const relation = /(沿用|跟上次一样|和上次一样|照上次|按上次|上次那样|上次那套)/.test(t) ? '沿用上次的框架换主题'
    : (/(无关|没关系|跟上次不一样|新做一套|重新做|全新的)/.test(t) ? '新做一套' : '');
  const wm = t.match(/给[^，,。;；\n]{1,24}(看|用|执行|参加|的)/);
  const who = wm ? wm[0] : '';
  const memo = t.replace(/\s+/g, ' ').slice(0, 80);
  return { form, isDefault, relation, who, memo, gave: !!(form || isDefault || relation || who) };
}

function buildBrief(p, source) {
  const q = p || {};
  return {
    form: q.form || DEFAULT_FORM,
    who: q.who || '',
    relation: q.relation || DEFAULT_RELATION,
    memo: q.memo || '',
    source: source || 'user-reply',
    confirmedAt: nowIso(),
  };
}


// ===== new63（2026-12-29 16:29 老板选 C）：门禁误拦修 =====
//   事故：老板发一段 300 字的 GEO / 竞品判断（里面有「借着学习做线下沙龙的」），被当成「要做沙龙」的请求 →
//   不调模型直接甩「先对齐 3 件事」问卷。老板原话：「what？这是什么鬼」。
//   A 收窄：请求动词必须落在「祈使位置」（子句开头，可带 帮我/给我/我想/周末 等前缀）；长文（>160 字）须有显式
//     「帮我/给我/请你/麻烦/替我做」才算请求 —— 观点 / 定语里的「做…沙龙」不再算。
//   B 改问法：三行问卷砍成一行；不答不追问，下一轮直接按默认开工（engine-default-no-answer）。
//   回滚：DOUYA_N63=0 → 回到旧行为（三行问卷 + 追问两次）。
function n63On() {
  return String(process.env.DOUYA_N63 || '1') !== '0';
}
// 子句切分：只按中文标点 / 换行（不按空格 —— 一整段没标点的观点话就是一个子句，开头不可能是祈使句）
const CLAUSE_SPLIT_RE = /[。！？!?；;，,\n\r]+/;
const IMP_LEAD = '(?:那[咱们]?|我们?|咱们|你|我|想|要|打算|准备|计划|帮我|给我|请你|麻烦你?|能不能|可不可以|可以|请|来|再|先|就|今天|明天|这周|下周|本月|月底|周末|节前|节后|元旦|春节|年底|年初|春季|秋季|夏季|冬季)';
const IMP_VERB = '(?:帮我|给我|请你|麻烦你?|做|办|搞|弄|策划|筹备|安排|设计|执行|组织|落地|上线|开一[个场份]?|来一[个场份]?|整一[个场份]?|要一[个场份]?|怎么[做办搞弄]?)';
const IMP_RE = new RegExp('^\\s*(?:' + IMP_LEAD + '\\s*){0,2}' + IMP_VERB);
const EXPLICIT_ASK_RE = /(帮我|给我|请你|麻烦你?|替我做|替我写|我需要你)/;

/** 是不是「真请求」：某个含活动词的子句以祈使位置开头；长文须带显式请求词。 */
function imperativeRequestOf(text) {
  const t = String(text || '');
  if (!t.trim()) return false;
  if (t.trim().length > 160 && !EXPLICIT_ASK_RE.test(t)) return false;
  const clauses = t.split(CLAUSE_SPLIT_RE);
  for (let i = 0; i < clauses.length; i++) {
    const c = clauses[i].trim();
    if (!c) continue;
    if (!ACTIVITY_RE.test(c)) continue;
    if (IMP_RE.test(c)) return true;
  }
  return false;
}

function askSentenceLegacy() {
  return [
    '出活动方案前，先对齐 3 件事（回一行就行，不答我就按默认走）：',
    '1. 这次要做成什么形态？默认「活动方案文档」；也可以要 海报 / 直播脚本 / 社群玩法 / 落地页 / 排期表，或者「先聊聊思路」',
    '2. 给谁看、谁执行？（给诊所老板看 / 给门店导购执行 / 自己团队用……）',
    '3. 跟上次那场的关系：新做一套（默认）/ 沿用上次的框架换主题 / 跟上次无关',
    '顺便说更好（不说我按假设写进方案开头）：活动目标、预算上限、线上还是线下。',
  ].join('\n');
}
function askSentence() {
  if (n63On()) return '出活动方案前对齐一句（回一行就行，不答就直接按默认开工）：这次要什么形态 —— 默认「活动方案文档」（也可 海报 / 直播脚本 / 社群玩法 / 落地页 / 排期表 / 先聊思路）？给谁看、谁执行？';
  return askSentenceLegacy();
}

function askAgainSentence() {
  return [
    '还差最关键的一项，回一句就行：',
    '这次的交付形态 —— 活动方案文档（默认）/ 海报 / 直播脚本 / 社群玩法 / 落地页 / 排期表 / 先聊思路。',
  ].join('\n');
}

/** 已确认 Brief → 注入给模型的硬块（引擎已问过、已确认：不要再问形态，直接按形态产出）。 */
function confirmedBlock(brief) {
  const b = brief || {};
  const src = b.source === 'engine-default'
    ? '引擎默认（用户没答，**交付说明里必须写明「形态按默认」是假设**）'
    : '用户本轮回答';
  return [
    '',
    '',
    '【活动策划 · 已确认的活动 Brief（new53·A，引擎已问过、已确认，直接按此开工）】',
    '- 交付形态：' + (b.form || DEFAULT_FORM),
    '- 给谁看 / 谁执行：' + (b.who || '未指定（按企业档案 / 上下文推）'),
    '- 跟上次那场的关系：' + (b.relation || DEFAULT_RELATION),
    '- 用户原话：' + (b.memo || ''),
    '- 确认来源：' + src,
    '（本条已确认：**不要再问「做成什么形态」**，直接按这个形态产出；不要再给 2~3 套方案让用户挑。缺的活动信息（人群 / 预算 / 目标 / 时间 / 地点）用假设写明在方案开头，别再停下来等确认。）',
  ].join('\n');
}

/**
 * 门禁主入口。
 * @param {{cfg:object, key:string, goal:object, userText:string, turnKind:string}} inp
 * @returns {{action:'none'|'ask'|'confirm', sentence?:string, brief?:object, askCount?:number, reason?:string}}
 */
function gate(inp) {
  const i = inp || {};
  const t = String(i.userText || '').trim();
  const key = String(i.key || '');
  const turnKind = String(i.turnKind || 'unknown');
  if (!t || !key) return { action: 'none', reason: 'empty' };
  if (turnKind === 'cancel') return { action: 'none', reason: 'cancel' };
  const dataDir = dataDirOf(i.cfg);
  const st = loadState(dataDir);
  const cur = st.sessions[key];
  const fresh = (cur && cur.at) ? (Date.now() - Date.parse(cur.at) < 0 ? 0 : Date.now() - Date.parse(cur.at)) : Infinity;

  // ── A. 上一轮问过（pending）：本轮按「回答」处理 ──
  if (cur && cur.status === 'pending' && fresh < PENDING_TTL_MS) {
    const p = parseReply(t);
    if (p.gave) {
      const brief = buildBrief(p, 'user-reply');
      st.sessions[key] = { status: 'confirmed', at: nowIso(), brief };
      saveState(dataDir, st);
      return { action: 'confirm', brief, reason: 'answered' };
    }
    if (turnKind === 'chat') return { action: 'none', reason: 'chat-during-pending' };
    // new53·A-1：pending 期间用户说的跟活动无关（换话题）→ 不追问、保留 pending，等他回来答
    if (!ACTIVITY_RE.test(t) && !RELATED_RE.test(t)) return { action: 'none', reason: 'pending-other-topic' };
    // new63 · B：不答不追问 —— 下一轮还在说活动仍没说形态 ⇒ 直接按默认开工（不再发第二次问卷）。
    if (n63On()) {
      const brief = buildBrief({ isDefault: true }, 'engine-default');
      st.sessions[key] = { status: 'confirmed', at: nowIso(), brief };
      saveState(dataDir, st);
      return { action: 'confirm', brief, reason: 'engine-default-no-answer' };
    }
    if ((cur.askCount || 1) >= 2) {
      const brief = buildBrief({ isDefault: true }, 'engine-default');
      st.sessions[key] = { status: 'confirmed', at: nowIso(), brief };
      saveState(dataDir, st);
      return { action: 'confirm', brief, reason: 'engine-default-after-2-asks' };
    }
    cur.askCount = (cur.askCount || 1) + 1;
    cur.at = nowIso();
    st.sessions[key] = cur;
    saveState(dataDir, st);
    return { action: 'ask', sentence: askAgainSentence(), askCount: cur.askCount, reason: 'ask-again' };
  }

  // ── B. 已确认（45 分钟内）：同会话任意轮都注入确认块；用户自己说了别的形态 → 直接按新形态确认 ──
  if (cur && cur.status === 'confirmed' && fresh < CONFIRMED_TTL_MS) {
    const fm = formFromText(t);
    if (fm && cur.brief && fm !== cur.brief.form) {
      const p = parseReply(t);
      p.form = fm;
      const brief = buildBrief(p, 'user-reply');
      st.sessions[key] = { status: 'confirmed', at: nowIso(), brief };
      saveState(dataDir, st);
      return { action: 'confirm', brief, reason: 'form-changed' };
    }
    // new53·A-1：确认后只有「还在说这个活动」的轮才注入确认块；用户问别的（查数据 / 天气）→ 不注入
    if (!ACTIVITY_RE.test(t) && !RELATED_RE.test(t)) return { action: 'none', reason: 'unrelated-after-confirmed' };
    return { action: 'confirm', brief: (cur.brief || {}), reason: 'same-session-confirmed' };
  }

  // ── C. 新请求：命中活动 + 没说形态 → 问 3 项 ──
  if (!ACTIVITY_RE.test(t)) return { action: 'none', reason: 'not-activity' };
  if (formFromText(t)) return { action: 'none', reason: 'form-already-given' };
  if (DEFAULT_RE.test(t)) return { action: 'none', reason: 'said-default' };
  // new53·A-1：评价 / 复盘提到「活动」不问；没有「做 / 办 / 搞 / 策划…」请求信号不问
  if (EVAL_RE.test(t)) return { action: 'none', reason: 'evaluation-not-request' };
  if (n63On() ? !imperativeRequestOf(t) : !REQUEST_RE.test(t)) return { action: 'none', reason: 'no-request-signal' };
  st.sessions[key] = { status: 'pending', askCount: 1, at: nowIso() };
  saveState(dataDir, st);
  return { action: 'ask', sentence: askSentence(), askCount: 1, reason: 'need-form' };
}

module.exports = {
  gate, formFromText, parseReply, askSentence, askAgainSentence, confirmedBlock,
  loadState, saveState, dataDirOf,
  ACTIVITY_RE, DEFAULT_FORM, DEFAULT_RELATION, STORE_FILE,
};
