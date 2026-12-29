// _n56_recover_own_guard.test.js —— new56 · 中断轮自愈（4 条：自己人判定 / 空壳必交名回填 / 已有产出注入 / 更新卡片置顶）
// 用法：node tests/n56_recover_own_guard.test.js
// 纪律：判据先冻结；不改旧断言。行为断言用临时目录（os.tmpdir），不碰真实 workspace / APPDATA。
const fs = require('fs');
const path = require('path');
const os = require('os');
const Module = require('module');
const SRC = path.join(__dirname, '..', 'src', 'main');
const ow = require(path.join(SRC, 'overwriteGuard.js'));

let pass = 0, fail = 0;
function ok(id, name, cond, extra) {
  if (cond) { pass++; console.log('PASS ' + id + ' ' + name); }
  else { fail++; console.log('FAIL ' + id + ' ' + name + (extra !== undefined ? ' | ' + String(extra).slice(0, 300) : '')); }
}

const TMP = path.join(os.tmpdir(), 'douya_n56_guard_' + Date.now());
const WS = path.join(TMP, 'ws');
const DIR = path.join(WS, '2026-12-29-种植牙科普沙龙活动方案');
fs.mkdirSync(DIR, { recursive: true });
const F = path.join(DIR, '种植牙科普沙龙活动方案.md');

/* ===== ① 行为：touched（本任务自己写过的）算自己人 → 不再被当成「别人的旧稿」改道 V2 ===== */
{
  fs.writeFileSync(F, '第一轮半成品（写到一半中断）', 'utf8');
  const goal = { required_deliverables: ['种植牙科普沙龙活动方案.md'], produced: [], touched: [F], needs_artifact: true };
  const r = ow.plan({ goal, userText: '帮我做一场种植牙科普沙龙的活动方案', cwd: WS, storeDir: path.join(TMP, 'st1') });
  ok('O1', 'touched 里的文件算自己人 → 不进 protect（允许接着改）', r.protect.length === 0, 'protect=' + r.protect.length);

  // 用户没授权、模型重写了这个文件 → 也不该「恢复旧稿 + 改 V2」
  fs.writeFileSync(F, '第二轮续写后的内容', 'utf8');
  const e = ow.enforce({ goal, userText: '帮我做一场种植牙科普沙龙的活动方案', cwd: WS, snap: r.snap, protect: r.protect });
  ok('O4', 'touched 里的文件被改写 → 不恢复旧稿、新内容留在原名', e.restored.length === 0 && fs.readFileSync(F, 'utf8') === '第二轮续写后的内容', JSON.stringify(e.restored));
}

/* ===== ② 行为：touched / produced 都没有 → 旧稿保护照旧（不能把 P0 保护改没了） ===== */
{
  fs.writeFileSync(F, '别人的旧稿', 'utf8');
  const goal = { required_deliverables: ['种植牙科普沙龙活动方案.md'], produced: [], needs_artifact: true };
  const r = ow.plan({ goal, userText: '帮我做一场种植牙科普沙龙的活动方案', cwd: WS, storeDir: path.join(TMP, 'st2') });
  ok('O2', '无 touched / 无 produced → 旧稿仍进 protect（改道 V2）', r.protect.length === 1 && r.protect[0].v2Name === '种植牙科普沙龙活动方案V2.md', 'protect=' + r.protect.length);

  fs.writeFileSync(F, '模型硬覆盖', 'utf8');
  const e = ow.enforce({ goal, userText: '帮我做一场种植牙科普沙龙的活动方案', cwd: WS, snap: r.snap, protect: r.protect });
  ok('O5', '无 touched → 未授权硬覆盖仍恢复旧稿', e.restored.length === 1 && fs.readFileSync(F, 'utf8') === '别人的旧稿', JSON.stringify(e.restored.map((x) => x.name)));
  try { const v2 = path.join(DIR, '种植牙科普沙龙活动方案V2.md'); if (fs.existsSync(v2)) fs.rmSync(v2); } catch { /* ignore */ }
}

/* ===== ③ 行为：produced 也算自己人（旧行为不回退） ===== */
{
  fs.writeFileSync(F, '本轮自己产的', 'utf8');
  const goal = { required_deliverables: ['种植牙科普沙龙活动方案.md'], produced: [F], needs_artifact: true };
  const r = ow.plan({ goal, userText: '帮我做一场种植牙科普沙龙的活动方案', cwd: WS, storeDir: path.join(TMP, 'st3') });
  ok('O3', 'produced 里的文件算自己人 → 不进 protect（旧行为保持）', r.protect.length === 0, 'protect=' + r.protect.length);
}

/* ===== ④ 行为：空壳必交名（req=[]）+ touched → plan 也能拿到名字并判自己人 ===== */
{
  fs.writeFileSync(F, '半成品', 'utf8');
  const goal = { required_deliverables: [], produced: [], touched: [F], needs_artifact: true };
  const r = ow.plan({ goal, userText: '帮我做一场种植牙科普沙龙的活动方案', cwd: WS, storeDir: path.join(TMP, 'st4') });
  ok('O6', '空壳必交名 + touched → 从 touched 拿名（不 protect、不空转）', r.protect.length === 0, 'protect=' + r.protect.length);
}

/* ===== ⑤ 行为：buildGoalBlock 注入「本任务已落盘的产物」（断轮 / 换会话也看得到上一轮写到哪） ===== */
let E = null;
try {
  const orig = Module._load;
  Module._load = function (req) {
    if (req === 'electron') return { app: { getPath: () => 'C:/tmp', getVersion: () => '31' }, ipcMain: { handle() {}, on() {} }, BrowserWindow: function () {}, dialog: {}, shell: {}, safeStorage: { isEncryptionAvailable: () => false } };
    return orig.apply(this, arguments);
  };
  E = require(path.join(SRC, 'agentEngineDsh.js'));
  Module._load = orig;
} catch (e) { console.log('engine require failed: ' + (e && e.message)); }
{
  const goal = {
    primary_goal: '场种植牙科普沙龙的活动方案', required_deliverables: ['种植牙科普沙龙活动方案.md'],
    produced: [], touched: [F], needs_artifact: true, status: 'in_progress', turns: 1,
  };
  const blk = E ? E.buildGoalBlock(goal, 'answer', WS) : '';
  ok('B1', 'buildGoalBlock 列出「本任务已落盘的产物」+ 绝对路径 + 不要另写一份',
    /本任务已落盘的产物/.test(blk) && blk.indexOf(F) >= 0 && /不要另写一份/.test(blk), blk.slice(0, 120));

  const g0 = { primary_goal: 'x', required_deliverables: ['a.md'], produced: [], needs_artifact: true, status: 'in_progress', turns: 0 };
  const blk0 = E ? E.buildGoalBlock(g0, 'new_goal', WS) : '';
  ok('B2', '没有已落盘产物时 → 不出现这行（不误加）', E && blk0.indexOf('本任务已落盘的产物') < 0, blk0.slice(0, 120));
}

/* ===== ⑥ 静态断言：接线在源码里（锁位置，防以后改跑偏） ===== */
{
  const owSrc = fs.readFileSync(path.join(SRC, 'overwriteGuard.js'), 'utf8');
  const enSrc = fs.readFileSync(path.join(SRC, 'agentEngineDsh.js'), 'utf8');

  ok('W1', 'overwriteGuard.plan：own 判定含 touched', /goal\.touched\.indexOf\(abs\) >= 0/.test(owSrc));
  ok('W2', 'overwriteGuard.enforce：ownSet 含 touched', /goal\.touched\) \|\| \[\]\)\) ownSet\[String\(p\)\] = 1/.test(owSrc));
  ok('W3', 'engine：写回执 ok 时实时记 goal.touched 并落盘', /goal\.touched\.push\(r\.path\)/.test(enSrc) && /saveGoals\(cfg\)/.test(enSrc.slice(enSrc.indexOf('goal.touched.push(r.path)'), enSrc.indexOf('goal.touched.push(r.path)') + 400)));
  ok('W4', 'engine：开轮前把空壳必交名回填成具体名', /reqInferredEarly = true/.test(enSrc) && /goal\.required_deliverables = nm0\.slice\(0, 6\)/.test(enSrc));
  ok('W5', 'engine：buildGoalBlock 注入「已落盘的产物」', /本任务已落盘的产物/.test(enSrc));

  // 渲染层更新卡片 z-index（99999 会被 #dsb-side 2147481990 压住）
  try {
    const adir = path.join(__dirname, '..', 'dist', 'renderer', 'assets');
    const js = fs.readdirSync(adir).filter((f) => /^index-.*\.js$/.test(f));
    const txt = js.length ? fs.readFileSync(path.join(adir, js[0]), 'utf8') : '';
    ok('W6', '渲染层：更新卡片 z-index 已抬到 dsb 层之上（2147482100）', txt.indexOf('left:16,zIndex:2147482100') >= 0 && txt.indexOf('left:16,zIndex:99999') < 0, 'files=' + js.join(','));
  } catch (e) { ok('W6', '渲染层：更新卡片 z-index 检查', false, e && e.message); }
}

try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }

console.log('RESULT pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);
