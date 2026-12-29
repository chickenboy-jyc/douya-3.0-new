/* overwriteGuard.js —— new51 · 同名旧稿覆盖保护（P0，需求方口径）
 *
 * 规则（默认保守）：
 *   ① 默认**不静默覆盖**已有文件：目标文件名在盘上已存在且未获授权 → 新稿写成 `X V2.ext`；
 *   ② 确需覆盖**必须明确授权**（用户本轮说了「覆盖原文件 / 改原稿 …」，或这是本任务自己上一轮产出的必交件）；
 *   ③ 无论是否授权，开轮前都把工作区文档快照进保管目录（内容寻址 blob），覆盖**永远可恢复**；
 *   ④ 模型硬覆盖（不听改道指令）时：事后用快照把旧稿恢复回去，把新内容另存到 V2 名 —— 结果与「不覆盖」一致。
 *
 * 纯函数 + 文件操作，不依赖 electron；agentEngineDsh.js 负责接线与下发 notice。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DOC_EXT_RE = /\.(md|markdown|docx|xlsx|pptx|pdf|html?|txt|csv|json)$/i;
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'build', 'out', 'release', '.godot_appdata']);
const MAX_BYTES = 3 * 1024 * 1024;
const MAX_FILES = 4000;

function sha1(buf) { return crypto.createHash('sha1').update(buf).digest('hex'); }
function sha1File(p) { try { return sha1(fs.readFileSync(p)); } catch { return ''; } }
function safeKey(k) { return String(k || 'x').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 80); }
function stampOf(d) { return (d || new Date()).toISOString().replace(/[:.]/g, '-'); }

/** 用户本轮是否明确授权覆盖原稿（否定式优先：不许覆盖/别覆盖 → 不算授权）。 */
function isOverwriteAuthorized(text) {
  const t = String(text || '').trim();
  if (!t) return false;
  if (/(不要|别|不许|不准|不用|先别|暂不|不能|禁止)\s*(覆盖|替换|改原稿|改原文件|动原稿)/.test(t)) return false;
  return /(覆盖掉|覆盖原文件|覆盖原稿|覆盖旧稿|覆盖旧版|覆盖同名|覆盖它|覆盖这份|覆盖上面那份|把(原文件|原稿|旧稿|旧版|原来那份|上面那份).{0,8}(覆盖|替换|改掉|重写|更新)|替换掉?(原文件|原稿|旧稿|旧版)|(改|修改|重写|更新)(原文件|原稿|旧稿|旧版)|直接(改|修改|重写)(原文件|原稿|旧稿|旧版|那份|这份|它)|就地改|在这份上改|改这份文件|改上面那份|按门禁意见改|按意见改|按这个改)/.test(t);
}

/** 下一个可用版本名：`X.md` → `XV2.md` → `XV3.md` …（同目录判重；同目录已有 XV2 就继续往后） */
function nextVersionName(existingAbsPath, name) {
  const abs = String(existingAbsPath || '');
  const dir = abs ? path.dirname(abs) : '';
  const base0 = path.basename(String(name || (abs ? path.basename(abs) : 'file')));
  const ext = (path.extname(base0) || '');
  let stem = ext ? base0.slice(0, -ext.length) : base0;
  // 已经叫 XV2b 的，先剥掉版本尾巴再往后排，避免出现 XV2V2
  const m = /^(.*?)[_\- ]?[Vv]\d+[a-z]?$/.exec(stem);
  if (m && m[1]) stem = m[1];
  for (let n = 2; n <= 50; n++) {
    const nm = stem + 'V' + n + ext;
    if (!dir) return nm;
    try { if (!fs.existsSync(path.join(dir, nm))) return nm; } catch { return nm; }
  }
  return stem + 'V' + Date.now() + ext;
}

/**
 * 开轮前快照：把工作区里「文档类、≤3MB」的文件内容寻址存进 storeDir/blobs/<sha1>。
 * 返回 { at, cwd, dir, index: {absPath: {sha1, bytes}} }。失败不抛（保护失败只降级为不保护，不能拦住正常干活）。
 */
function snapshotWorkspace(cwd, storeDir) {
  const out = { at: new Date().toISOString(), cwd: String(cwd || ''), dir: String(storeDir || ''), index: {}, count: 0, bytes: 0, error: '' };
  try {
    const root = String(cwd || '');
    if (!root || !fs.existsSync(root)) return out;
    const blobDir = path.join(out.dir, 'blobs');
    fs.mkdirSync(blobDir, { recursive: true });
    const stack = [root];
    let n = 0;
    while (stack.length && n < MAX_FILES) {
      const dir = stack.pop();
      let ents = [];
      try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const e of ents) {
        if (!e || !e.name) continue;
        if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) { stack.push(full); continue; }
        if (!e.isFile()) continue;
        if (!DOC_EXT_RE.test(e.name)) continue;
        n += 1;
        let st; try { st = fs.statSync(full); } catch { continue; }
        if (!st.isFile() || st.size > MAX_BYTES) continue;
        let buf; try { buf = fs.readFileSync(full); } catch { continue; }
        const h = sha1(buf);
        out.index[full] = { sha1: h, bytes: st.size };
        const blob = path.join(blobDir, h);
        try { if (!fs.existsSync(blob)) fs.writeFileSync(blob, buf); } catch { /* 单个 blob 失败忽略 */ }
      }
    }
    out.count = Object.keys(out.index).length;
    try {
      const idxFile = path.join(out.dir, 'index.json');
      const slim = {};
      for (const k of Object.keys(out.index)) slim[path.relative(root, k) || k] = out.index[k];
      fs.writeFileSync(idxFile, JSON.stringify({ at: out.at, cwd: root, files: slim }, null, 0), 'utf8');
    } catch { /* ignore */ }
  } catch (e) { out.error = String((e && e.message) || e); }
  return out;
}

function readBlob(snap, h) {
  try { return fs.readFileSync(path.join(snap.dir, 'blobs', h)); } catch { return null; }
}

/**
 * 开轮前「改道计划」：哪些同名旧稿要保护、新稿应该叫什么。
 * @returns {{ snap, protect: Array<{name,path,v2Name,v2Path,sha1,bytes,reason}>, authorized: boolean }}
 */
function plan({ goal, userText, cwd, storeDir }) {
  const snap = snapshotWorkspace(cwd, storeDir);
  const explicit = isOverwriteAuthorized(userText);
  const protect = [];
  try {
    const names = [];
    for (const f of (Array.isArray(goal && goal.required_deliverables) ? goal.required_deliverables : [])) names.push(f);
    for (const f of ((goal && Array.isArray(goal.produced)) ? goal.produced : [])) names.push(path.basename(String(f || '')));
    // new56 · 本任务自己写过的（touched，实时落盘）也算「自己人」候选名——中断轮没法进 produced，靠它
    for (const f of ((goal && Array.isArray(goal.touched)) ? goal.touched : [])) names.push(path.basename(String(f || '')));
    // 用户本轮点名的文件名（形如 X.md / X.docx）
    const re = /([A-Za-z0-9\u4e00-\u9fff_（）()·\-【】]{1,60}\.(?:md|markdown|docx|xlsx|pptx|pdf|html?|txt|csv|json))/gi;
    let m;
    const ut = String(userText || '');
    while ((m = re.exec(ut))) names.push(m[1]);
    const seen = {};
    for (const raw of names) {
      const name = String(raw || '').trim();
      const base = path.basename(name);
      if (!base || !DOC_EXT_RE.test(base) || seen[base]) continue;
      seen[base] = 1;
      const abs = name && fs.existsSync(name) && fs.statSync(name).isFile() ? name : findByName(cwd, base);
      if (!abs) continue;
      const meta = snap.index[abs] || { sha1: sha1File(abs), bytes: 0 };
      if (!meta.sha1) continue;
      const own = (Array.isArray(goal && goal.produced) && goal.produced.indexOf(abs) >= 0)
        || (Array.isArray(goal && goal.touched) && goal.touched.indexOf(abs) >= 0);
      // 注意：**不认 preTurnPresent** —— 它是按「必交文件名」去盘上找的，新任务第一轮就会把同名旧稿捞进来，
      //   拿它当「本任务自己的产出」等于默认授权覆盖（实机 OW-A 第一跑踩到：旧稿被当成 own → 没改道）。
      if (explicit || own) continue;                     // 已获授权（或本就是本任务上一轮的产出）→ 只备份，不改道
      const v2Name = nextVersionName(abs, base);
      protect.push({ name: base, path: abs, v2Name, v2Path: path.join(path.dirname(abs), v2Name), sha1: meta.sha1, bytes: meta.bytes || 0, reason: '同名旧稿已存在且未授权覆盖' });
    }
  } catch { /* ignore */ }
  return { snap, protect, authorized: explicit };
}

function findByName(cwd, base) {
  const target = String(base || '').toLowerCase();
  if (!target) return '';
  const stack = [String(cwd || '')];
  let n = 0;
  while (stack.length && n < MAX_FILES) {
    const dir = stack.pop(); n += 1;
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (!e || !e.name || e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { stack.push(full); continue; }
      if (e.name.toLowerCase() === target) return full;
    }
  }
  return '';
}

/** 收尾执行：比对快照；被改写且未授权的 → 恢复旧稿 + 新内容另存 V2；已授权的 → 留档。 */
function enforce({ goal, userText, cwd, snap, protect }) {
  const res = { restored: [], authorized: [], shadow: [], recovered: [], error: '' };
  try {
    if (!snap || !snap.dir) return res;
    const explicit = isOverwriteAuthorized(userText);
    const prot = Array.isArray(protect) ? protect.slice() : [];
    const ownSet = {};
    for (const p of ((goal && goal.produced) || [])) ownSet[String(p)] = 1;
    for (const p of ((goal && goal.touched) || [])) ownSet[String(p)] = 1;
    // 同样**不认 preTurnPresent**：新任务第一轮就会把同名旧稿算进来 → 会把「未授权覆盖」误判成授权。
    const protByPath = {};
    for (const it of prot) protByPath[it.path] = it;

    // 1) 本轮被改写的文件（含被删的按改处理：旧稿消失 → 恢复回来）
    for (const abs of Object.keys(snap.index)) {
      const old = snap.index[abs];
      let cur = '';
      let curBuf = null;
      try { if (fs.existsSync(abs)) { curBuf = fs.readFileSync(abs); cur = sha1(curBuf); } } catch { cur = ''; }
      const it = protByPath[abs];
      if (cur === old.sha1) {
        if (it && !fs.existsSync(it.v2Path)) {
          // 模型听了改道指令、写了 V2（或压根没写）——不需要动作；若 V2 也不在，由交付判定去报缺失
        }
        continue;
      }
      const authorized = explicit || !!ownSet[abs] || (it && it.authorized);
      if (authorized) {
        res.authorized.push({ path: abs, name: path.basename(abs), backup: path.join(snap.dir, 'blobs', old.sha1), sha1: cur });
        continue;
      }
      // 未授权覆盖 → 恢复旧稿 + 新内容另存 V2
      const oldBuf = readBlob(snap, old.sha1);
      let v2Name = (it && it.v2Name) || nextVersionName(abs, path.basename(abs));
      let v2Path = path.join(path.dirname(abs), v2Name);
      if (fs.existsSync(v2Path)) {   // V2 名被占了（上一轮写过 / 同名冲突）→ 继续往后顺延，绝不覆盖已有文件
        v2Name = nextVersionName(abs, v2Name);
        v2Path = path.join(path.dirname(abs), v2Name);
      }
      if (!oldBuf) { res.error = '旧稿备份读不出来，无法恢复：' + abs; continue; }
      try {
        if (curBuf && curBuf.length && !fs.existsSync(v2Path)) fs.writeFileSync(v2Path, curBuf);
        fs.writeFileSync(abs, oldBuf);
        res.restored.push({ path: abs, name: path.basename(abs), v2Path, v2Name, backup: path.join(snap.dir, 'blobs', old.sha1) });
      } catch (e) {
        res.error = '恢复失败：' + ((e && e.message) || e) + '（备份仍在 ' + path.join(snap.dir, 'blobs', old.sha1) + '）';
      }
    }

    // 2) 同名新稿落到别的目录（遮蔽风险）：提示一下，不算覆盖
    const protNames = {};
    for (const it of prot) protNames[it.name.toLowerCase()] = it.path;
    const chk = (dir, depth) => {
      if (depth > 3) return;
      let ents = [];
      try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        if (!e || !e.name || e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) { chk(full, depth + 1); continue; }
        const k = e.name.toLowerCase();
        if (protNames[k] && protNames[k] !== full && !snap.index[full]) res.shadow.push(full);
      }
    };
    try { chk(String(cwd || ''), 0); } catch { /* ignore */ }
  } catch (e) { res.error = String((e && e.message) || e); }
  return res;
}

/** 送给模型的硬约束块（开轮前注入）。opts.redirected=必交交付物已被引擎改道成 V2 名。 */
function buildGuardBlock(planRes, opts) {
  const p = planRes && Array.isArray(planRes.protect) ? planRes.protect : [];
  if (!p.length) return '';
  const redirected = !!(opts && opts.redirected);
  const L = [];
  L.push('【同名旧稿保护（引擎硬约束 · 默认不许覆盖）】');
  for (const it of p) {
    L.push('- 盘上已有旧稿 `' + it.name + '`（' + it.path + '）。**本轮不许改写、不许覆盖、不许删它**。');
    L.push('- 本轮的新稿写成同目录的 `' + it.v2Name + '`' + (redirected ? '（引擎已把必交交付物登记成这个名字，原名不再作为本轮必交件）。' : '（换个名字另存，不要动旧稿）。'));
  }
  L.push('- 如果确有理由必须改原稿：先在回复里说明理由、请用户明确说「覆盖原文件」，不要自己动手。');
  L.push('- 引擎已在开轮前留存旧稿备份（内容寻址），即使用户已授权覆盖也随时可恢复。');
  return '\n\n' + L.join('\n');
}

/** 给人看的结论（notice 用）。 */
function describeEnforce(enr) {
  const e = enr || {};
  const parts = [];
  for (const r of (e.restored || [])) parts.push('《' + r.name + '》被改写，已按覆盖保护恢复原稿；新内容另存为《' + r.v2Name + '》');
  if (e.shadow && e.shadow.length) parts.push('同名新稿出现在别的目录：' + e.shadow.slice(0, 2).map((x) => path.basename(path.dirname(x)) + '/' + path.basename(x)).join('、'));
  if (e.error) parts.push(e.error);
  return parts.join('；');
}

/** 只保留同一个会话下最近 keep 个保管目录（每次 work 轮 5MB 级，不清理会一直涨）。
 *  new51d 修：调用处建的目录名是 `<sanitizedKey>-<ISO 时间戳>`（如 chat_n52_w1-2026-12-17T05-12-33-123Z）。
 *  旧实现按 /^\d{4}-\d{2}-\d{2}T/ 过滤 ⇒ 一个也匹配不上 ⇒ 从来不清理
 *  （实测 %APPDATA%/douya-claw/overwrite-guard 积到 20MB+，每 work 轮再加 ~5MB）。
 *  现在：从 storeDir 的目录名里剥出「key 前缀」，只清同一个 key 的旧目录（跨会话不共用配额，
 *  否则 A 会话刷几轮就把 B 会话刚留的可恢复备份删了）；组内按 ISO 后缀（定长可字典序）保留最近 keep 个。
 */
function pruneOld(storeDir, keep, maxTotal) {
  try {
    const base = path.basename(String(storeDir || ''));
    const dir = path.dirname(String(storeDir || ''));
    if (!base || !dir || !fs.existsSync(dir)) return 0;
    const ISO = '-\\d{4}-\\d{2}-\\d{2}T[0-9TZ:.\\-]+';
    const m = new RegExp('^(.*)' + ISO + '$').exec(base);
    if (!m) return 0; // 不是本模块建的目录名：不动（宁可不清理，也不误删别人的东西）
    const stem = m[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp('^' + stem + ISO + '$');
    const names = fs.readdirSync(dir).filter((n) => re.test(n) && n !== base).sort();
    const n = Number(keep) > 0 ? Number(keep) : 8;
    let rm = 0;
    while (names.length >= n) {
      const old = names.shift();
      try { fs.rmSync(path.join(dir, old), { recursive: true, force: true }); rm += 1; } catch { /* ignore */ }
    }
    // 全局上限：会话 id 是随机/带时间戳的，一个用户开几十个会话就是几十份 5MB 快照（实测攒到 100MB）。
    // 每会话的配额管不住总量 ⇒ 再按「时间戳」全局保留最近 maxTotal 个（默认 24 ≈ 120MB 上限）。
    const cap = Number(maxTotal) > 0 ? Number(maxTotal) : 24;
    try {
      const all = fs.readdirSync(dir)
        .map((nm) => { const g = new RegExp(ISO + '$').exec(nm); return g ? { nm, ts: g[0].slice(1) } : null; })
        .filter((x) => x && x.nm !== base)
        .sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
      while (all.length >= cap) {
        const old = all.shift();
        try { fs.rmSync(path.join(dir, old.nm), { recursive: true, force: true }); rm += 1; } catch { /* ignore */ }
      }
    } catch { /* 全局清理失败不影响按 key 的清理 */ }
    return rm;
  } catch { return 0; }
}

module.exports = {
  DOC_EXT_RE,
  isOverwriteAuthorized,
  nextVersionName,
  snapshotWorkspace,
  pruneOld,
  plan,
  enforce,
  buildGuardBlock,
  describeEnforce,
  sha1File,
};
