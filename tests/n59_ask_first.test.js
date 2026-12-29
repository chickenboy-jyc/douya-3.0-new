// _n59_ask_first.test.js —— new59 · 会问再动手（2026-12-29 老板 P0：没了解需求就直接做 / 对话里替你拍板）
// 用法：node tests/n59_ask_first.test.js
// 纪律：判据先冻结（本文件先写、先跑红，再改代码）；不改旧断言。
// 三条：
//   ① 做东西：非写作类 new_goal（工具 / 网页 / 程序…）不再说「写作类一次成型，不要弹 A/B/C」→ 先走 2b 方案门问清再动手；
//      写作类（文章 / 公众号 / 方案 / 报告…）保持原样一次成型。
//   ② 对话：buildChatBlock 加「先问清再给结论」块——没摸清前提前不许替他拍板，要倾向只能给条件句。
//   ③ 卡死：buildPausedStatement 多两行（原本要做的是 / 还没做完），继续方式保留。
// 开关：DOUYA_N59=0 → ①②回退旧文案（③的两行是纯增量，不依赖开关）。
const fs = require('fs');
const path = require('path');
const Module = require('module');

let pass = 0, fail = 0;
function ok(id, name, cond, extra) {
  if (cond) { pass++; console.log('PASS ' + id + ' ' + name); }
  else { fail++; console.log('FAIL ' + id + ' ' + name + (extra !== undefined ? ' | ' + String(extra).slice(0, 300) : '')); }
}

const SRC = path.join(__dirname, '..', 'src', 'main');
const enSrc = fs.readFileSync(path.join(SRC, 'agentEngineDsh.js'), 'utf8');
const dsgSrc = fs.readFileSync(path.join(SRC, 'deliveryStateGate.js'), 'utf8');

/* ===== ① 静态：开关与分支都在源码里 ===== */
{
  ok('S1', '源码有 DOUYA_N59 开关（n59On）', /function n59On\(\)/.test(enSrc) && enSrc.indexOf('DOUYA_N59') >= 0);
  ok('S2', 'goalKindHint 的 new_goal 分支按 n59GoalKind 分流（非写作类走 2b 方案门）',
    /n59GoalKind\(goal\)\s*!==\s*'writing'/.test(enSrc) && enSrc.indexOf('2b 方案门走') >= 0 && enSrc.indexOf('不许自己发明文件名先写文件占位') >= 0);
  ok('S3', '写作类那句话原样保留（回归护栏）', enSrc.indexOf('写作类一次成型，不要弹 A/B/C 选项块，直接写完整篇并保存成必交文件名') >= 0);
  ok('S4', 'buildChatBlock 有「先问清再给结论」块', enSrc.indexOf('【对话轮 · 先问清再给结论') >= 0 && enSrc.indexOf('不许下「就选 A」') >= 0);
  ok('S5', '暂停说明传了 goalTitle / missing（引擎侧）', enSrc.indexOf('goalTitle: pausedGoalTitle') >= 0 && enSrc.indexOf('missing: pausedMissing') >= 0);
  ok('S6', 'buildPausedStatement 输出「原本要做的是 / 还没做完」两行', dsgSrc.indexOf('原本要做的是：') >= 0 && dsgSrc.indexOf('还没做完：') >= 0);
}

/* ===== ② 行为：加载引擎（假 electron）===== */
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

function blockFor(text) {
  const ex = E.extractGoalFromText(text);
  const g = E.makeGoal(ex || { title: text, files: [], constraints: [], needsArtifact: false }, text);
  return E.buildGoalBlock(g, 'new_goal', 'C:/tmp/ws');
}

if (E && typeof E.buildGoalBlock === 'function') {
  // A1 老板原话：桌面小工具 → 不是写作类
  const b1 = blockFor('我要做一个公司里面用的 桌面小工具 它类似于一个备忘录');
  ok('A1', '工具类 goal（桌面小工具 / 备忘录）不再出现「写作类一次成型」', b1.indexOf('写作类一次成型') < 0, b1.slice(-260));
  ok('A2', '工具类 goal 要求先走 2b 方案门（先别写文件 + 问一个真问题 + 等回复）',
    b1.indexOf('2b 方案门走') >= 0 && b1.indexOf('先别写文件') >= 0 && b1.indexOf('等回复') >= 0 && b1.indexOf('不许自己发明文件名先写文件占位') >= 0);

  // A3 写作类保持一次成型
  const b2 = blockFor('帮我写一篇公众号文章，讲种植牙术后护理');
  ok('A3', '写作类 goal（公众号文章）仍走「写作类一次成型”', b2.indexOf('写作类一次成型') >= 0 && b2.indexOf('2b 方案门走') < 0, b2.slice(-200));

  // A4 活动方案 / 报告 → 写作类（方案豁免，活动门禁另有 3 问）
  const b3 = blockFor('给我做一个元旦的活动方案');
  ok('A4', '方案类 goal（活动方案）走写作类分支', b3.indexOf('写作类一次成型') >= 0 && b3.indexOf('2b 方案门走') < 0);
  const b4 = blockFor('写一份竞品分析报告');
  ok('A5', '报告类 goal 走写作类分支', b4.indexOf('写作类一次成型') >= 0);

  // A6 脚本 / 网页 / 系统 → 非写作类
  const b5 = blockFor('帮我写个脚本，把工作区里的文件批量改名');
  ok('A6', '脚本类 goal 走 2b 方案门（不再一次成型）', b5.indexOf('2b 方案门走') >= 0 && b5.indexOf('写作类一次成型') < 0);
  const b6 = blockFor('做一个报名页，群里扫码填信息');
  ok('A7', '网页/页面类 goal 走 2b 方案门', b6.indexOf('2b 方案门走') >= 0 && b6.indexOf('写作类一次成型') < 0, b6.slice(-200));

  // A8 回滚开关：DOUYA_N59=0 → 回到旧句（所有 new_goal 一律写作类一次成型）
  const old = process.env.DOUYA_N59;
  process.env.DOUYA_N59 = '0';
  const b7 = blockFor('我要做一个公司里面用的 桌面小工具 它类似于一个备忘录');
  if (old === undefined) delete process.env.DOUYA_N59; else process.env.DOUYA_N59 = old;
  ok('A8', 'DOUYA_N59=0 → 回到旧句（写作类一次成型）', b7.indexOf('写作类一次成型') >= 0 && b7.indexOf('2b 方案门走') < 0);

  // B1 对话模式块：先问清再给结论
  const cb = (typeof E.buildChatBlock === 'function') ? E.buildChatBlock() : '';
  ok('B1', 'buildChatBlock 有「先问清再给结论」块 + 条件句 + 拍板禁令',
    cb.indexOf('先问清再给结论') >= 0 && cb.indexOf('条件句') >= 0 && cb.indexOf('没摸清前提之前') >= 0 && cb.indexOf('以本条为准') >= 0);
  ok('B2', 'buildChatBlock 允许一条短清单问 2~3 个（而非死守「一次最多问一个」）', cb.indexOf('可以一条短清单问 2~3 个') >= 0);
  // B3 开关关掉后对话块不注入
  const old2 = process.env.DOUYA_N59;
  process.env.DOUYA_N59 = '0';
  const cb0 = E.buildChatBlock();
  if (old2 === undefined) delete process.env.DOUYA_N59; else process.env.DOUYA_N59 = old2;
  ok('B3', 'DOUYA_N59=0 → 对话块不注入（回退旧行为）', cb0.indexOf('先问清再给结论') < 0 && cb0.indexOf('对话模式（引擎判定') >= 0);

  // C 暂停说明（行为，不走开关）
  const { buildPausedStatement } = require(path.join(SRC, 'deliveryStateGate.js'));
  const s1 = buildPausedStatement({
    label: '执行暂停：视觉自检已达 3 轮上限', reason: 'visual_rounds', tools: 21, overrun: 15, withheldChars: 1316,
    receipts: [], diskScanned: true, diskFiles: ['备忘录.html'],
    goalTitle: '公司里面用的 桌面小工具 它类似于一个备忘录', missing: '必交文件名还没定，可交付成品还没确认交出去（本轮写出的文件见上面磁盘核对）',
  });
  ok('C1', '暂停说明含「原本要做的是」+ 目标原文', s1.indexOf('原本要做的是：公司里面用的 桌面小工具') >= 0);
  ok('C2', '暂停说明含「还没做完：…」', s1.indexOf('还没做完：必交文件名还没定') >= 0);
  ok('C3', '继续方式仍在（继续 / 不会丢）+ 不再 undefined', s1.indexOf('继续') >= 0 && s1.indexOf('不会丢') >= 0 && !/undefined|null/.test(s1));
  const s0 = buildPausedStatement({ label: '执行暂停', reason: 'tool_budget', tools: 3, receipts: [] });
  ok('C4', '旧调用（不传 goalTitle/missing）不炸、不多行', s0.indexOf('原本要做的是') < 0 && s0.indexOf('还没做完') < 0 && s0.indexOf('继续') >= 0);
} else {
  ok('A0', '引擎加载成功', false, 'engine require 失败');
}

console.log('\nRESULT pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);
