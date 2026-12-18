'use strict';
/**
 * designBriefGuard.js —— new51c-1 · 设计任务前置确认（引擎级设计 Brief 门禁）
 *
 * 背景（需求方 2026-12-18 实测 case5）：
 *   只在提示词里写「设计前先问主题色」，模型照样 0 条文本直接开干，还自己 grep 工作区找到 #90D12E 默默用了。
 *   ⇒ 把「设计任务前置确认」从「提示词建议」升级成「引擎级需求完整性检查」：缺 Brief 就不放行 dsh。
 *
 * 规则（需求方裁定原文）：
 *   · 必须确认的两项（硬性）：① 主题色 ② 视觉元素（LOGO / 插画 / 产品图 / 主视觉参考 / 有无素材）。
 *   · 可结合上下文补充的三项：参考风格、页面场景、内容主题。
 *   · 「在工作区里找到一个颜色，不代表获得了使用授权」：工作区扫到的品牌色只作**候选**展示，必须用户确认。
 *   · 用户明说「沿用上次确认的品牌规范」→ 继承已确认 Brief，不重复问。
 *   · 纯聊视觉创意（chat 轮）→ 不触发、不打断。
 *   · 超过预算也要诚实：连续两次拿不到答案 → 按默认品牌视觉开工，并标记 defaultsByEngine（交付说明必须写「默认假设」）。
 *
 * 状态存放：goal.designBrief（随 task-goals.json 持久） + 已确认 Brief 清单 design-briefs.json（供「沿用上次」继承）。
 */

const fs = require('fs');
const path = require('path');

const STORE_FILE = 'design-briefs.json';
const MAX_STORE = 20;

const DEFAULT_THEME = '青禾芽品牌绿 #90D12E';
const VISUAL_KINDS = ['web', 'poster', 'longimage']; // 视觉设计类（不含 ppt：PPT 有自己的版式流程，不在此门禁）

// ───────────────────────── 小工具 ─────────────────────────

function nowIso() { return new Date().toISOString(); }
function dataDirOf(cfg) {
  const c = cfg || {};
  return c.userDataDir
    || process.env.DOUYA_USER_DATA_DIR
    || path.join(process.env.APPDATA || path.join(require('os').homedir(), 'AppData', 'Roaming'), 'douya-claw');
}
function storeFileOf(dataDir) { return path.join(dataDir, STORE_FILE); }

function loadStore(dataDir) {
  try {
    const j = JSON.parse(fs.readFileSync(storeFileOf(dataDir), 'utf8'));
    if (j && Array.isArray(j.items)) return j;
  } catch { /* 不存在 / 坏了都当空 */ }
  return { v: 1, items: [] };
}
function saveStore(dataDir, store) {
  try {
    const dir = path.dirname(storeFileOf(dataDir));
    try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
    store.items = (store.items || []).slice(-MAX_STORE);
    fs.writeFileSync(storeFileOf(dataDir), JSON.stringify(store, null, 2));
  } catch (e) { console.warn('[design-brief] store save failed:', (e && e.message) || e); }
}
function sigOf(goalText) {
  const s = String(goalText || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return 'g' + (h >>> 0).toString(36);
}

// ───────────────────────── 设计任务识别 ─────────────────────────

/** 本轮文本是不是「视觉设计类执行任务」（web / poster / longimage，不含 ppt）。 */
function isDesignExec(text) {
  try {
    const dm = require('./designMolds');
    const g = dm.gateDesignIntent({ text: String(text || ''), mode: 'EXECUTE' });
    const kinds = (g && g.kinds ? g.kinds : []).filter((k) => VISUAL_KINDS.indexOf(k) >= 0);
    return { hit: !!(g && g.inject) && kinds.length > 0, kinds, reason: (g && g.reason) || '' };
  } catch (e) {
    console.warn('[design-brief] gateDesignIntent failed:', (e && e.message) || e);
    return { hit: false, kinds: [], reason: 'error' };
  }
}

// ───────────────────────── 工作区候选色（只作候选，不授权） ─────────────────────────

//   只扫文档类：CSS/HTML 里全是模板色噪音（实测扫到一堆项目样式表的 #F1F4F2），品牌规范写在 md/txt/json 里。
const SCAN_EXT = ['.md', '.txt', '.json'];
const SCAN_SKIP = new Set(['node_modules', 'dist', 'build', '.git', '.workbuddy', 'backup']);

function isNeutralHex(h) {
  const s = String(h || '').replace('#', '');
  if (s.length !== 6) return true;
  const r = parseInt(s.slice(0, 2), 16), g = parseInt(s.slice(2, 4), 16), b = parseInt(s.slice(4, 6), 16);
  if ([r, g, b].some((v) => isNaN(v))) return true;
  if (r >= 0xDD && g >= 0xDD && b >= 0xDD) return true;   // 白/近白
  if (r <= 0x22 && g <= 0x22 && b <= 0x22) return true;   // 黑/近黑
  if (Math.max(r, g, b) - Math.min(r, g, b) < 12) return true; // 灰
  return false;
}

/** 扫工作区（有上限，快）找带「品牌/主色/主题色」语境的 hex 颜色候选。返回 [{hex, files, hits}]（最多 3 个）。 */
function findBrandColorCandidates(cwd) {
  const out = [];
  try {
    if (!cwd || !fs.existsSync(cwd)) return out;
    const stack = [cwd];
    let files = 0, bytes = 0;
    const tally = new Map(); // hexUpper -> {hits, files:Set, brandHits}
    const MAXF = 300, MAXB = 8 * 1024 * 1024;
    while (stack.length && files < MAXF && bytes < MAXB) {
      const d = stack.pop();
      let ents = [];
      try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
      for (const e of ents) {
        if (!e || !e.name) continue;
        if (e.name.startsWith('.') || SCAN_SKIP.has(e.name)) continue;
        const p = path.join(d, e.name);
        if (e.isDirectory()) { stack.push(p); continue; }
        const ext = path.extname(e.name).toLowerCase();
        if (SCAN_EXT.indexOf(ext) < 0) continue;
        let st; try { st = fs.statSync(p); } catch { continue; }
        if (!st.isFile() || st.size > 128 * 1024) continue;
        let txt = ''; try { txt = fs.readFileSync(p, 'utf8'); } catch { continue; }
        files++; bytes += st.size;
        const lines = txt.split(/\r?\n/);
        const fname = path.basename(p);
        const nameBonus = /(品牌|视觉|设计规范|设计规范|brand|style)/i.test(fname) ? 10 : 0; // 文件名就是品牌/视觉规范的优先
        for (const ln of lines) {
          if (ln.length > 600) continue;
          const brandCtx = /(品牌|主色|主题色|辅助色|brand|primary)/i.test(ln);
          const hs = ln.match(/#[0-9a-fA-F]{6}\b/g);
          if (!hs) continue;
          for (const h of hs) {
            const k = h.toUpperCase();
            if (isNeutralHex(k)) continue; // 白/黑/灰不是「主题色候选」
            let t = tally.get(k);
            if (!t) { t = { hex: k, hits: 0, brandHits: 0, score: 0, files: [] }; tally.set(k, t); }
            t.hits++;
            if (brandCtx) { t.brandHits++; t.score += 1 + nameBonus; }
            const bn = fname;
            if (t.files.indexOf(bn) < 0 && t.files.length < 3) t.files.push(bn);
          }
        }
      }
    }
    const arr = Array.from(tally.values())
      .filter((t) => t.brandHits > 0 || t.hits >= 3)
      .sort((a, b) => (b.score - a.score) || (b.brandHits - a.brandHits) || (b.hits - a.hits))
      .slice(0, 3);
    out.push(...arr);
  } catch (e) { console.warn('[design-brief] scan failed:', (e && e.message) || e); }
  return out;
}

// ───────────────────────── 用户回答 / 文本解析 ─────────────────────────

const INHERIT_RE = /(沿用|继承|照上次|按上次|用上次|跟上次一样|和上次一样|跟之前一样|按之前|按之前确认|沿用上次|沿用之前|沿用已确认|用已确认|按已确认|复用上次|用回上次)/;
const DEFAULT_RE = /(按默认|用默认|默认品牌|默认视觉|按品牌默认|你看着办|你定|随便|都行|都可以|没素材|没有素材|没有现成|没现成|没有指定|没指定|不指定|没有参考|无参考|无素材|没有素材|没有图|没有logo|无logo|没有 ?logo|直接用默认|按你的方案|你决定|就按你说的)/i;

/** 从文本里抽「主题色」（hex / 常见色词）。返回字符串（空 = 没给）。 */
function themeFromText(text) {
  const t = String(text || '');
  const hex = t.match(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/);
  if (hex) return hex[0].toUpperCase();
  // 「品牌绿 #90D12E」这种：hex 没写但点名品牌绿 → 记成品牌绿（不是 hex）
  if (/品牌绿|品牌色|青禾芽绿|苗苗绿/.test(t)) return '品牌绿（青禾芽 / 未指定色值）';
  const m = t.match(/(红|大红|酒红|玫红|粉红|粉色|粉|橙|橘|黄|金色|金|绿|青|蓝|深蓝|藏蓝|紫|紫罗兰|黑|白|灰|米白|米色|棕|咖啡)(色)?(为主|色系|当主色|做主色)?/);
  if (m && /(色|主色|配色|用|选|要)/.test(t) && m[0].length >= 2) {
    // 只在「明确在讲颜色」时采信：句子里有「色」字且不是「特色/角色/颜色不明」类噪声
    if (/色/.test(t)) return (m[1] || '') + '色';
  }
  return '';
}

/** 从文本里抽「视觉元素」（LOGO / 产品图 / 插画 / 主视觉参考 / 素材 / 无素材）。空 = 没给。 */
function visualsFromText(text) {
  const t = String(text || '');
  // 先看否定式：说了「没有 LOGO 素材」就不要再把 LOGO 记成用户提供了的视觉元素（否则 brief 自相矛盾）
  if (/没有(现成)?(素材|图片|图|logo|LOGO|标志|logo图|主视觉)|没素材|没现成(素材|图片|图)?|无素材|没有图片|没图片|无 ?logo|没有 ?logo|不要 ?logo|不用 ?logo|没有标志|没有LOGO|没有LOGO素材/i.test(t)) {
    return '用户表示无现成素材/LOGO（按默认视觉处理）';
  }
  const got = [];
  if (/logo|LOGO|标志|徽标/.test(t)) got.push('LOGO');
  if (/产品图|产品图片|产品照片|商品图/.test(t)) got.push('产品图片');
  if (/插画|手绘|矢量图|图标/.test(t)) got.push('插画/图标');
  if (/主视觉|KV|海报主图|主画面/.test(t)) got.push('主视觉参考');
  if (/素材|图片|配图/.test(t)) got.push('素材');
  if (!got.length) return '';
  return got.join('、');
}

/** 从文本里抽「风格倾向」（可选，有就记）。 */
function styleFromText(text) {
  const t = String(text || '');
  const m = t.match(/(节日促销感?|促销感?|热闹|喜庆|国潮|专业医疗风?|医疗风?|专业|简洁|简约|高端|高级感|品牌高级感|科技感|扁平|卡通|可爱|商务)/);
  return m ? m[0] : '';
}

/**
 * 解析一轮用户文本里给了什么。
 * @returns {{theme:string, visuals:string, style:string, isDefault:boolean, inherit:boolean, gave:boolean}}
 */
function parseReply(text) {
  const t = String(text || '');
  const theme = themeFromText(t);
  const visuals = visualsFromText(t);
  const style = styleFromText(t);
  const isDefault = DEFAULT_RE.test(t);
  const inherit = INHERIT_RE.test(t);
  const gave = !!(theme || visuals || isDefault || inherit);
  return { theme, visuals, style, isDefault, inherit, gave };
}

// ───────────────────────── 问句 / 确认块 ─────────────────────────

function candidateLine(candidates) {
  if (!candidates || !candidates.length) return '';
  const c = candidates[0];
  const src = (c.files || []).slice(0, 2).map((f) => '「' + f + '」').join('、');
  return '（可选参考）我在工作区资料里看到过品牌色候选 ' + c.hex
    + (src ? '（出现在 ' + src + '）' : '')
    + '——这只是候选、不是已确认的品牌规范，用不用由你定。';
}

function askSentence(opts) {
  const o = opts || {};
  const c = o.candidates || [];
  const L = [];
  if (o.noInherit) L.push('你说的「沿用上次确认的品牌规范」我这边没找到已确认过的记录（可能换过会话，或之前没确认过），所以还得确认一次：');
  L.push('可以。正式设计前，我先确认一下视觉方向：');
  L.push('');
  L.push('1. 主题色：这次用什么主题色？' + (c.length && c[0].hex === '#90D12E' ? '是否沿用青禾芽品牌绿 #90D12E？' : '给色值或颜色名都行，也可以用默认品牌色。'));
  L.push('2. 设计元素：有主题素材、LOGO、产品图片或指定的主视觉参考吗？');
  L.push('3. 页面风格：更倾向节日促销感、专业医疗风，还是品牌高级感？');
  L.push('');
  if (c.length && c[0].hex === '#90D12E') {
    L.push('（可选参考）我在工作区资料里看到过品牌色候选 #90D12E，这只是候选、不是已确认的品牌规范，用不用由你定。');
  } else if (c.length) {
    L.push(candidateLine(c));
  }
  L.push('没有现成素材也可以直接回「按默认品牌视觉」，我再开始设计。');
  return L.join('\n');
}

function askAgainSentence(opts) {
  const o = opts || {};
  const L = [];
  if (o.noInherit) L.push('没找到可直接沿用的已确认品牌规范，还是得确认一下：');
  L.push('还差最关键的两项，回一句就行：');
  L.push('1. 主题色：色值 / 颜色名，或「用默认品牌色」');
  L.push('2. 设计元素：LOGO、素材、参考图，或「没有素材，按默认」');
  return L.join('\n');
}

/** 已确认 Brief → 注入给模型的硬块（引擎已问过、用户已答，模型不要再问）。 */
function confirmedBlock(brief) {
  const b = brief || {};
  const src = b.source === 'inherited' ? '沿用上次已确认的品牌规范（继承）'
    : b.source === 'engine-default' ? '引擎默认（用户没答，**交付说明里必须写明「主题色按默认品牌视觉」是默认假设**）'
      : '用户本轮确认';
  return [
    '',
    '',
    '【视觉设计 · 已确认的设计 Brief（new51c，引擎已问过、已确认，直接开工）】',
    '- 主题色：' + (b.theme || DEFAULT_THEME),
    '- 视觉元素：' + (b.visuals || '未指定（按默认品牌视觉处理）'),
    '- 页面风格：' + (b.style || '未指定（按品牌调性处理）'),
    '- 页面场景：' + (b.scene || '未指定（按交付物类型处理）'),
    '- 内容主题：' + (b.topic || ''),
    '- 确认来源：' + src,
    '（本条已确认：**不要再重复询问主题色 / 视觉元素**；交付说明里写清实际用了哪个主题色；若用户本轮又给了新颜色，以用户本轮为准。）',
  ].join('\n');
}

// ───────────────────────── 主门禁 ─────────────────────────

function buildBrief(goal, p, source) {
  const theme = p.theme || (DEFAULT_THEME + '（未指定，按默认）');
  const visuals = p.visuals || (p.isDefault ? '无指定素材，按默认品牌视觉处理' : '未指定（按默认品牌视觉处理）');
  return {
    status: 'confirmed',
    theme,
    visuals,
    style: p.style || '',
    scene: '',
    kinds: (goal && goal.designBrief && Array.isArray(goal.designBrief.kinds)) ? goal.designBrief.kinds : [],
    topic: String((goal && goal.primary_goal) || '').slice(0, 80),
    source,
    confirmedAt: nowIso(),
    goalSig: sigOf(goal && goal.primary_goal),
  };
}

function persistConfirmed(dataDir, key, goal, brief) {
  goal.designBrief = brief;
  const store = loadStore(dataDir);
  store.items.push(Object.assign({ key: String(key || ''), id: 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) }, brief));
  saveStore(dataDir, store);
}

/** 找「上次已确认的 Brief」：同一会话优先，其次全局最近一条。 */
function latestConfirmed(dataDir, key) {
  const store = loadStore(dataDir);
  const items = (store.items || []).filter((it) => it && it.status === 'confirmed');
  if (!items.length) return null;
  for (let i = items.length - 1; i >= 0; i--) if (String(items[i].key || '') === String(key || '')) return items[i];
  return items[items.length - 1];
}

/**
 * 门禁主入口。
 * @param {{cfg:object, key:string, goal:object, userText:string, turnKind:string, cwd?:string}} inp
 * @returns {{action:'none'|'ask'|'confirm', sentence?:string, brief?:object, askCount?:number, reason?:string}}
 */
function gate(inp) {
  const i = inp || {};
  const goal = i.goal;
  const t = String(i.userText || '');
  const turnKind = String(i.turnKind || 'unknown');
  if (!goal) return { action: 'none', reason: 'no-goal' };
  if (turnKind === 'cancel') return { action: 'none', reason: 'cancel' };
  const dataDir = dataDirOf(i.cfg);
  const cur = (goal.designBrief && typeof goal.designBrief === 'object') ? goal.designBrief : null;
  const p = parseReply(t);

  // ── A. 上一轮问过（pending）：本轮按「回答」处理 ──
  if (cur && cur.status === 'pending') {
    if (p.inherit) {
      const prev = latestConfirmed(dataDir, i.key);
      if (prev) {
        const brief = Object.assign({}, prev, {
          status: 'confirmed', source: 'inherited', confirmedAt: nowIso(), goalSig: sigOf(goal.primary_goal),
          topic: String(goal.primary_goal || '').slice(0, 80), from: prev.id || '',
        });
        delete brief.key; delete brief.id;
        persistConfirmed(dataDir, i.key, goal, brief);
        return { action: 'confirm', brief, reason: 'inherited(reply)' };
      }
      // 找不到可继承的 → 当作没答，继续问（不消耗二次预算）
    }
    const gave = p.theme || p.visuals || p.isDefault;
    if (gave) {
      const brief = buildBrief(goal, p, 'user-reply');
      persistConfirmed(dataDir, i.key, goal, brief);
      return { action: 'confirm', brief, reason: 'answered' };
    }
    // 聊天式穿插（用户在 pending 里聊别的）：不催、不升级计数，原样放行
    if (turnKind === 'chat') return { action: 'none', reason: 'chat-during-pending' };
    const asks = cur.askCount || 1;
    if (asks >= 2) {
      // 问过两次仍拿不到答案 → 按默认开工，但标 defaultsByEngine（交付说明必须写默认假设）
      const brief = buildBrief(goal, { isDefault: true }, 'engine-default');
      persistConfirmed(dataDir, i.key, goal, brief);
      return { action: 'confirm', brief, reason: 'engine-default-after-2-asks' };
    }
    cur.askCount = asks + 1;
    cur.askedAt = nowIso();
    goal.designBrief = cur;
    return { action: 'ask', sentence: askAgainSentence({ noInherit: p.inherit }), askCount: cur.askCount, reason: 'ask-again' };
  }

  // ── B. 非 pending ──
  if (turnKind !== 'new_goal') {
    // 同一主任务的后续轮：已有已确认 Brief → 继续注入，不再问
    if (cur && cur.status === 'confirmed') return { action: 'confirm', brief: cur, reason: 'same-goal-confirmed' };
    return { action: 'none', reason: turnKind };
  }

  // 新建主任务：只有视觉设计类执行任务才过门禁
  const d = isDesignExec(t);
  if (!d.hit) return { action: 'none', reason: 'not-design' };

  if (p.inherit) {
    const prev = latestConfirmed(dataDir, i.key);
    if (prev) {
      const brief = Object.assign({}, prev, {
        status: 'confirmed', source: 'inherited', confirmedAt: nowIso(), goalSig: sigOf(goal.primary_goal),
        topic: String(goal.primary_goal || '').slice(0, 80), from: prev.id || '',
      });
      delete brief.key; delete brief.id;
      persistConfirmed(dataDir, i.key, goal, brief);
      return { action: 'confirm', brief, reason: 'inherited' };
    }
    // 说了沿用但没得沿用 → 问，并说明
    const cands = findBrandColorCandidates(i.cwd);
    goal.designBrief = { status: 'pending', askedAt: nowIso(), askCount: 1, kinds: d.kinds, goalSig: sigOf(goal.primary_goal), candidates: cands.map((c) => c.hex) };
    return { action: 'ask', sentence: askSentence({ candidates: cands, noInherit: true }), askCount: 1, candidates: cands, reason: 'inherit-not-found' };
  }
  if (p.theme || p.isDefault) {
    // 用户本轮自己就给了主题色 / 说了按默认 → 直接确认，不再问
    const brief = buildBrief(goal, p, 'user-reply');
    persistConfirmed(dataDir, i.key, goal, brief);
    return { action: 'confirm', brief, reason: 'user-gave-in-goal-turn' };
  }
  const cands = findBrandColorCandidates(i.cwd);
  goal.designBrief = { status: 'pending', askedAt: nowIso(), askCount: 1, kinds: d.kinds, goalSig: sigOf(goal.primary_goal), candidates: cands.map((c) => c.hex) };
  return { action: 'ask', sentence: askSentence({ candidates: cands }), askCount: 1, candidates: cands, reason: 'need-brief' };
}

module.exports = {
  gate, isDesignExec, parseReply, askSentence, askAgainSentence, confirmedBlock,
  findBrandColorCandidates, themeFromText, visualsFromText, styleFromText,
  loadStore, saveStore, latestConfirmed, dataDirOf, sigOf,
  DEFAULT_THEME, STORE_FILE,
};
