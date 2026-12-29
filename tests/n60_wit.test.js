// _n60_wit.test.js —— new60 · 风趣回来（毒舌+风趣，但不许挤掉输出）2026-12-29 14:1x 老板：「讲话方式不怎么风趣…太正经」
// 用法：node tests/n60_wit.test.js
// 纪律：判据先冻结（本文件先写、先跑红，再改代码）；不改旧断言。
// 设计：默认开（n60WitOn，DOUYA_N60_WIT=0 回滚到 new59 那套「客观陈述、不用戏谑」的正经版）；
//   DOUYA_N58_TONE=0 的老毒舌分支原样保留（不受 N60 影响）。
//   风趣 = 允许口语/贴切比喻/自嘲/轻点槽 ≤1~2 处；但结论、数字、文件名、步骤一个不能少；交付件正文保持专业；只损做法不损人。
const fs = require('fs');
const path = require('path');
const Module = require('module');

let pass = 0, fail = 0;
function ok(id, name, cond, extra) {
  if (cond) { pass++; console.log('PASS ' + id + ' ' + name); }
  else { fail++; console.log('FAIL ' + id + ' ' + name + (extra !== undefined ? ' | ' + String(extra).slice(0, 260) : '')); }
}

const SRC = path.join(__dirname, '..', 'src', 'main');
const enSrc = fs.readFileSync(path.join(SRC, 'agentEngineDsh.js'), 'utf8');
const psSrc = fs.readFileSync(path.join(SRC, 'douyaPersonaDsh.js'), 'utf8');

/* ===== 静态 ===== */
{
  ok('S1', 'agentEngineDsh.js 有 n60WitOn / DOUYA_N60_WIT 开关', /function n60WitOn\(\)/.test(enSrc) && enSrc.indexOf('DOUYA_N60_WIT') >= 0);
  ok('S2', 'douyaPersonaDsh.js 有 n60 开关与「风趣与吐槽」块', /function n60WitOn\(\)/.test(psSrc) && psSrc.indexOf('【风趣与吐槽（new60') >= 0);
  ok('S3', 'protocol 0 有 ②b 风趣句（带「不许挤掉输出」）', enSrc.indexOf('②b. 可以风趣') >= 0 && enSrc.indexOf('不许挤掉输出') >= 0);
  ok('S4', '风趣块含「不影响输出」硬约束：交付件正文保持专业 + 一条最多 1~2 处 + 只损做法不损人',
    psSrc.indexOf('保持专业') >= 0 && psSrc.indexOf('最多 1~2 处') >= 0 && psSrc.indexOf('只损做法和材料，永远不损人') >= 0);
  ok('S5', 'N-11 旧断言文本未被动（不是表演吐槽 / 也别强制吐槽（最多一处）仍在）',
    psSrc.indexOf('不是表演吐槽') >= 0 && psSrc.indexOf('也别强制吐槽（最多一处）') >= 0);
}

/* ===== 行为：加载两个模块 ===== */
function loadWithElectron(p) {
  const orig = Module._load;
  Module._load = function (req) {
    if (req === 'electron') return { app: { getPath: () => 'C:/tmp', getVersion: () => '31' }, ipcMain: { handle() {}, on() {} }, BrowserWindow: function () {}, dialog: {}, shell: {}, safeStorage: { isEncryptionAvailable: () => false } };
    return orig.apply(this, arguments);
  };
  try { return require(p); } finally { Module._load = orig; }
}
let E = null, P = null;
try { E = loadWithElectron(path.join(SRC, 'agentEngineDsh.js')); } catch (e) { console.log('engine require failed: ' + (e && e.message)); }
try { P = require(path.join(SRC, 'douyaPersonaDsh.js')); } catch (e) { console.log('persona require failed: ' + (e && e.message)); }

function withEnv(kv, fn) {
  const old = {};
  for (const k of Object.keys(kv)) { old[k] = process.env[k]; if (kv[k] === null) delete process.env[k]; else process.env[k] = kv[k]; }
  try { return fn(); } finally { for (const k of Object.keys(kv)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } }
}

if (E && P) {
  // 默认（N60 未设 = 开）：风趣回来，且带护栏
  withEnv({ DOUYA_N60_WIT: null, DOUYA_N58_TONE: null }, () => {
    const pb = P.buildPersonaBlock({ userName: '潘一琪' });
    ok('A1', '默认人设含【风趣与吐槽】块', pb.indexOf('【风趣与吐槽（new60') >= 0);
    ok('A2', '块内带示例（排期/许愿 那条）与「先结论、数字步骤一个不能少」', pb.indexOf('这不是排期，是许愿') >= 0 && pb.indexOf('一个都不能少') >= 0);
    ok('A3', '块内写明「不影响输出是前提 / 交付件正文保持专业」', pb.indexOf('不影响输出是前提') >= 0 && pb.indexOf('交付件正文') >= 0 && pb.indexOf('保持专业') >= 0);
    const proto = E.withProtocol('测试一轮');
    ok('A4', '默认协议里带 ②b 风趣句（指向人设块，不挤输出）', proto.indexOf('②b. 可以风趣') >= 0 && proto.indexOf('不许挤掉输出') >= 0);
  });

  // 回滚：N60=0 → 回到 new59 的正经版（无风趣块、无 ②b）
  withEnv({ DOUYA_N60_WIT: '0', DOUYA_N58_TONE: null }, () => {
    const pb0 = P.buildPersonaBlock({ userName: '潘一琪' });
    ok('B1', 'DOUYA_N60_WIT=0 → 人设不含风趣块（回退 new59 正经版）', pb0.indexOf('【风趣与吐槽（new60') < 0 && pb0.indexOf('不是表演吐槽') >= 0);
    // PROTOCOL_PREFIX 是模块加载时的常量 ⇒ 要拿到「环境里 N60=0」的协议，必须重新 require（真实进程里 env 在启动时就定了）
    const enPath = path.join(SRC, 'agentEngineDsh.js');
    const E2 = (function () { try { delete require.cache[require.resolve(enPath)]; return loadWithElectron(enPath); } catch (e) { return null; } })();
    const proto0 = E2 ? E2.withProtocol('测试一轮') : '';
    ok('B2', 'DOUYA_N60_WIT=0 → 协议不含 ②b', proto0.indexOf('②b. 可以风趣') < 0 && proto0.indexOf('口吻（最高优先级') >= 0);
    try { delete require.cache[require.resolve(enPath)]; loadWithElectron(enPath); } catch (e) { /* restore default-loaded */ }
  });

  // 老毒舌分支（N58=0）不受 N60 影响
  withEnv({ DOUYA_N58_TONE: '0', DOUYA_N60_WIT: null }, () => {
    const pb1 = P.buildPersonaBlock({ userName: '潘一琪' });
    ok('C1', 'DOUYA_N58_TONE=0 → 走老毒舌分支（每轮真吐槽一处），不掺 new60 块', pb1.indexOf('每轮至少真吐槽一处') >= 0 && pb1.indexOf('【风趣与吐槽（new60') < 0);
  });
} else {
  ok('A0', '模块加载成功', false);
}

console.log('\nRESULT pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);
