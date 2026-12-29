// _n55_stuck_guidance.test.js —— new55 · 「苍蓝星」：员工不知道怎么做时指方向（v0 判据）
// 用法：node tests/n55_stuck_guidance.test.js
// 纪律：纯函数、不写盘；判据先冻结 → 再接线（W2–W9 锁接线，不改旧断言）。
const fs = require('fs');
const path = require('path');
const SRC = path.join(__dirname, '..', 'src', 'main');
const G = require(path.join(SRC, 'guidanceGuard.js'));
let pass = 0, fail = 0;
function ok(id, name, cond, extra) {
  if (cond) { pass++; console.log('PASS ' + id + ' ' + name); }
  else { fail++; console.log('FAIL ' + id + ' ' + name + (extra !== undefined ? ' | ' + String(extra).slice(0, 300) : '')); }
}
const D = (t, o) => G.detect(t, o);

/* ===== ① 必 stuck（7 句实测卡壳话术里 5 句 + 2 句变体） ===== */
const MUST = [
  ['A1', '我想搞个活动 但是不知道怎么弄'],
  ['A2', '我们诊所想做活动 不知道做什么'],
  ['A3', '第一次做直播 完全没思路'],
  ['A4', '活动怎么做比较好'],
  ['A5', '元旦活动不知道怎么搞 你帮我想想'],
  ['A6', '抖音号一直没流量 不知道从哪下手'],
  ['A7', '客户问我们有没有优惠 我该怎么回'],
];
for (const [id, t] of MUST) {
  const r = D(t);
  ok(id, '必 stuck：' + t, r.stuck === true && r.reason === 'stuck', JSON.stringify(r));
}

/* ===== ② 必不 stuck（六类误伤，逐一挡） ===== */
const NOT = [
  ['B1', '帮我策划一个活动', 'no-stuck-signal', '无卡壳词：仍走活动问卷（3.0.3 的门不动）'],
  ['B2', '给我做一个元旦的活动', 'no-stuck-signal', '无卡壳词：仍走活动问卷'],
  ['B3', '第一次做直播 帮我写脚本', 'clear-ask', '带产物（脚本）+ 命令式（帮我写）= 派活，不拦'],
  ['B4', '我不知道预算够不够', 'fact-question', '带「不知道」但是在说困难，不是问方向'],
  ['B5', '上次活动真不错', 'no-stuck-signal', '评价复盘，不是求助'],
  ['B6', '算了 不用了', 'cancel', '取消'],
  ['B7', '活动预算大概 3 万 帮我做个排期表', 'no-stuck-signal', '有卡壳词吗？没有 → 走原路'],
  ['B8', '', 'empty', '空文本'],
];
for (const [id, t, reason, why] of NOT) {
  const r = D(t);
  ok(id, '不 stuck（' + reason + '）：' + t + ' —— ' + why, r.stuck === false && r.reason === reason, JSON.stringify(r));
}

/* ===== ③ 有产物但卡住 → guide-then-work（先指路，再开工） ===== */
{
  const r = D('老板让我做个方案 我不知道怎么开始');
  ok('C1', '有产物 + 卡住 → stuck 且 mode=guide-then-work（不是 clear-ask，不是 work）',
    r.stuck === true && r.mode === 'guide-then-work' && r.hasArtifact === true, JSON.stringify(r));
  const g = D('我想搞个活动 但是不知道怎么弄');
  ok('C2', '无产物 + 卡住 → mode=guide', g.stuck === true && g.mode === 'guide' && g.hasArtifact === false, JSON.stringify(g));
}

/* ===== ④ 跨源对照：这 5 句在 3.0.6 现有引擎判的是什么（说明「现在是反的」，不是推测） ===== */
{
  const Module = require('module');
  const orig = Module._load;
  Module._load = function (req) {
    if (req === 'electron') return { app: { getPath: () => 'C:/tmp', getVersion: () => '31' }, ipcMain: { handle() {}, on() {} }, BrowserWindow: function () {}, dialog: {}, shell: {}, safeStorage: { isEncryptionAvailable: () => false } };
    return orig.apply(this, arguments);
  };
  const E = require(path.join(SRC, 'agentEngineDsh.js'));
  Module._load = orig;
  const cur = D('第一次做直播 完全没思路');
  const it = E.intentOf('第一次做直播 完全没思路');
  ok('X1', '现状对照：这句 engine 判 ' + it.intent + '/' + it.rule + '，而 guidance 判 stuck（它现在会被拖去硬写文件）',
    cur.stuck === true && it.intent === 'work', JSON.stringify({ it: it.intent, rule: it.rule, stuck: cur.stuck }));

  const A = require(path.join(SRC, 'activityBriefGuard.js'));
  const os = require('os');
  const dd = path.join(os.tmpdir(), 'douya_n55_probe');
  try { fs.rmSync(dd, { recursive: true, force: true }); } catch { /* ignore */ }
  // new63（2026-12-29）：活动门收窄后这句不再弹问卷（它本来就该走 guidance 指路轮）。
  //   本条是「改前现状对照」，用 DOUYA_N63=0 复现旧行为（同时验证回退开关）。
  process.env.DOUYA_N63 = '0';
  const gate = A.gate({ userText: '元旦活动不知道怎么搞 你帮我想想', key: 'n55', turnKind: 'chat', cfg: { userDataDir: dd } });
  if (process.env.DOUYA_N63 === '0') delete process.env.DOUYA_N63;
  try { fs.rmSync(dd, { recursive: true, force: true }); } catch { /* ignore */ }
  ok('X2', '现状对照：「你帮我想想」这句话 engine 先弹活动问卷（ask/need-form），而 guidance 判 stuck',
    gate.action === 'ask' && gate.reason === 'need-form' && D('元旦活动不知道怎么搞 你帮我想想').stuck === true,
    JSON.stringify({ gate: gate.action + '/' + gate.reason }));
}

/* ===== ⑤ 提示词块的 5 条可验收规格（缺一不可） ===== */
{
  const b = G.guidanceBlock();
  ok('P1', '块里有一条「明确推荐」的要求（先给一个，且是今天能动手的第一步）', /先给一个明确推荐/.test(b) && /今天就能动手的第一步/.test(b));
  ok('P2', '块里限定备选「最多 1 个」（不是 2~3 套）', /最多再给 1 个备选/.test(b) && /不是 2~3 套/.test(b));
  ok('P3', '块里要求标「这是我的假设」并分「已确认 / 假设 / 待确认」', /这是我的假设/.test(b) && /已确认 \/ 假设 \/ 待确认/.test(b));
  ok('P4', '块里要求结尾收成一个能回的动作（「就按这个」/「就按第二套」——引擎认的句式，不是「回 1」）',
    /回「就按这个」我就开工/.test(b) && /「就按第二套」/.test(b));
  ok('P8', '块里不许给「回 1 / 回 2」这种引擎接不住的回执（实测「1」→ chat/R7，不建任务）',
    !/回 1 我就按这个开工/.test(b) && /就按这个/.test(b));
  ok('P5', '块里写明不写文件、不落盘、不宣布完成', /不写文件、不落盘、不宣布完成/.test(b) && /不弹问卷/.test(b));
  ok('P6', '块有优先级声明（压过「对话模式·一次最多问一个」「共创分支·给 2~3 套」「活动块·不要先摆做法」）',
    /本块优先级最高/.test(b) && /共创分支/.test(b) && /不要先摆做法/.test(b));
  ok('P7', '块里带默认假设值与活动门同一套（活动方案文档 / 新做一套）', /活动方案文档/.test(b) && /新做一套/.test(b));
}

/* ===== ⑥ 接线用字段：pending 回执（「回 1」「就按这个」下一轮要能接上） ===== */
{
  const r = D('我想搞个活动 但是不知道怎么弄');
  ok('W1', 'detect 给出接线用的 candidate（referent=用户原话、askCount=1）',
    r.candidate && typeof r.candidate.referent === 'string' && r.candidate.referent.length > 0 && r.candidate.askCount === 1);
}

/* ===== ⑦ 接线（new55 施工：只改 agentEngineDsh.js 若干处 + 新 guidanceGuard.js；activityBriefGuard 不动） ===== */
{
  const eng = fs.readFileSync(path.join(SRC, 'agentEngineDsh.js'), 'utf8');
  const abg = fs.readFileSync(path.join(SRC, 'activityBriefGuard.js'), 'utf8');
  ok('W2', '接线：引擎 require 了 guidanceGuard 并调 detect()', /require\('\.\/guidanceGuard'\)/.test(eng) && /\.detect\(ut\)/.test(eng));
  ok('W3', '活动门文件本批未动（activityBriefGuard.js 里没有 guidance 字样）', abg.indexOf('guidance') < 0);
  ok('W4', 'detect 只在「无主任务 + chat/clarify」时接管：stuck 会把 intent 改写成 chat/G1（不建 goal、不进 work 硬验收）',
    /gd\.stuck && !goal && \(it\.intent === 'chat' \|\| it\.intent === 'clarify'\)/.test(eng) && /intent: 'chat', rule: 'G1'/.test(eng));
  ok('W5', '指路轮活动门让位：gate 直接给 none/guide-turn（不弹问卷、不写状态）',
    /_guideThisTurn \? \{ action: 'none', reason: 'guide-turn' \} : abg\.gate\(/.test(eng));
  ok('W6', '指路轮不注「活动还缺…」块（activityBlock 首行就返回空；buildOpsAuxBlocks 那行未改）',
    /if \(_guideThisTurn\) return '';/.test(eng) && /const act = confirmedActivity \? '' : activityBlock\(t, allU\);/.test(eng));
  ok('W7', '指路块被拼进 promptText（promptText += require(\'./guidanceGuard\').guidanceBlock()）',
    /promptText \+= require\('\.\/guidanceGuard'\)\.guidanceBlock\(\)/.test(eng));
  ok('W8', '指路轮不跑 recordDiscussContext（否则模型回复里的「提议」会覆盖指路轮记下的候选动作）',
    /if \(isChatTurn && !goal && !_guideThisTurn\)/.test(eng));
  ok('W9', '指路轮恒为 chat（turnKind 被强制回 chat，不进 work 硬验收）', /if \(_guideThisTurn\) turnKind = 'chat';/.test(eng));
}

/* ===== ⑧ 回执链（行为断言）：「就按这个」/「就按第二套」下一轮真能建任务（靠指路轮记的 pending） ===== */
{
  const Module = require('module');
  const orig = Module._load;
  Module._load = function (req) {
    if (req === 'electron') return { app: { getPath: () => 'C:/tmp', getVersion: () => '31' }, ipcMain: { handle() {}, on() {} }, BrowserWindow: function () {}, dialog: {}, shell: {}, safeStorage: { isEncryptionAvailable: () => false } };
    return orig.apply(this, arguments);
  };
  const E = require(path.join(SRC, 'agentEngineDsh.js'));
  Module._load = orig;
  const now = Date.now();
  const topic = '我想搞个活动 但是不知道怎么弄';
  const pend = {
    session_id: 'n55k', kind: 'discuss', status: 'discussing', at: now, expires_at: now + 1800000,
    referent: topic.slice(0, 40),
    candidate_action: '按推荐的第一套做法，就「' + topic.slice(0, 40) + '」出一份方案文档',
    proposed_artifact: '方案文档.md', proposed_files: ['方案文档.md'], options: 2, proposals: 1, chosen: '',
    raw: topic,
  };
  const r1 = E.resolveTurnIntent('就按这个', pend, now, 'n55k');
  ok('R1', '「就按这个」→ work/C4（建任务）', r1.intent === 'work' && r1.rule === 'C4', r1.intent + '/' + r1.rule);
  const r2 = E.resolveTurnIntent('就按第二套', pend, now, 'n55k');
  ok('R2', '「就按第二套」→ work/C2（按备选建任务）', r2.intent === 'work' && r2.rule === 'C2', r2.intent + '/' + r2.rule);
  const r3 = E.resolveTurnIntent('我不知道预算够不够', { session_id: 'n55k', kind: 'discuss', status: 'discussing', at: now, expires_at: now + 1800000, referent: '', candidate_action: '', raw: '' }, now, 'n55k');
  ok('R3', '对照：事实询问不算回执（不建任务）', r3.intent === 'chat' || r3.intent === 'clarify', r3.intent + '/' + r3.rule);
}

console.log('RESULT pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);
