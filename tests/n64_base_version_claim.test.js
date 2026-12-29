// _n64_base_version_claim.test.js —— new64 · 底层口径改对（2026-12-29 16:58 老板选 C）
// 用法：node tests/n64_base_version_claim.test.js
// 纪律：判据先冻结（本文件先写、先跑红，再改代码）。
//   事实：豆芽包的 dsh 是 DeepSeek Harness 0.4.0-rc.1（本机 DeepSeek Harness 2 的 package.json = @deepseek-ai/dsh-desktop 0.4.0-rc.1；
//     包内 dsh-installer = deepseek-harness-0.4.0-rc.1-win-x64.exe；dshBootstrap.js INSTALLER_NAME 同）。原口径写「基于 DSH 3.0」是错的，
//     且「以 Harness 为底层架构」+「基于 DSH 3.0」把同一个东西说了两遍。
//   老板选 C：不提版本号 —— 「以 DeepSeek Harness（DSH）为底层架构开发的企业版 Agent」（以后 dsh 升 0.5 也不用再改口径）。
const fs = require('fs');
const path = require('path');
const Module = require('module');

let pass = 0, fail = 0;
function ok(id, name, cond, extra) {
  if (cond) { pass++; console.log('PASS ' + id + ' ' + name); }
  else { fail++; console.log('FAIL ' + id + ' ' + name + (extra !== undefined ? ' | ' + String(extra).slice(0, 280) : '')); }
}

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'src', 'main');
const enPath = path.join(SRC, 'agentEngineDsh.js');
const psPath = path.join(SRC, 'douyaPersonaDsh.js');
const patchPath = path.join(ROOT, 'dist', 'renderer', 'assets', 'dsb-patch.js');
const enSrc = fs.readFileSync(enPath, 'utf8');
const psSrc = fs.readFileSync(psPath, 'utf8');
const patchSrc = fs.readFileSync(patchPath, 'utf8');

const NEW_CLAIM = '以 DeepSeek Harness（DSH）为底层架构开发的企业版 Agent';

/* ===== S · 静态：三个文件里都不再有 DSH 3.0 ===== */
{
  ok('S1', 'agentEngineDsh.js 不再出现「DSH 3.0」', enSrc.indexOf('DSH 3.0') < 0);
  ok('S2', 'douyaPersonaDsh.js 不再出现「DSH 3.0」', psSrc.indexOf('DSH 3.0') < 0);
  ok('S3', 'dsb-patch.js（用户协议 1.2）不再出现「DSH 3.0」', patchSrc.indexOf('DSH 3.0') < 0);
  ok('S4', '协议第 7 条改为新口径（DeepSeek Harness（DSH）单一名 + 不写版本号）', enSrc.indexOf(NEW_CLAIM) >= 0);
  ok('S5', '人设三处都改为新口径（42/43/47 行）', (psSrc.split(NEW_CLAIM).length - 1) >= 3, psSrc.split(NEW_CLAIM).length - 1);
  ok('S6', '用户协议 1.2 改为「以 DeepSeek Harness（DSH）为底层架构开发」',
    patchSrc.indexOf('本软件以 DeepSeek Harness（DSH）为底层架构开发。') >= 0);
  ok('S7', '口径仍禁止编造底层大模型型号/供应商 + 不主动报底层框架版本号',
    enSrc.indexOf('不要编造底层大模型的具体型号或供应商') >= 0 && enSrc.indexOf('不主动报底层框架的具体版本号') >= 0);
  ok('S8', '豆芽自己的版本名「DOUYA 3.0」保留（那是豆芽版本，不是 DSH 版本）', psSrc.indexOf('你叫豆芽（DOUYA 3.0）') >= 0);
}

/* ===== A · 行为：withProtocol / buildPersonaBlock 真带出新口径 ===== */
let E = null, P = null;
try {
  const orig = Module._load;
  Module._load = function (req) {
    if (req === 'electron') return { app: { getPath: () => 'C:/tmp', getVersion: () => '31' }, ipcMain: { handle() {}, on() {} }, BrowserWindow: function () {}, dialog: {}, shell: {}, safeStorage: { isEncryptionAvailable: () => false } };
    return orig.apply(this, arguments);
  };
  E = require(enPath);
  P = require(psPath);
  Module._load = orig;
} catch (e) { console.log('require failed: ' + (e && e.message)); }

if (E && typeof E.withProtocol === 'function') {
  const proto = String(E.withProtocol('你是谁'));
  ok('A1', 'withProtocol 带出新口径、不带 DSH 3.0', proto.indexOf(NEW_CLAIM) >= 0 && proto.indexOf('DSH 3.0') < 0);
} else { ok('A1', '引擎未加载', false); }

if (P && typeof P.buildPersonaBlock === 'function') {
  const pb = String(P.buildPersonaBlock({ userName: '潘一琪' }));
  ok('A2', 'buildPersonaBlock（默认口吻）带新口径、不带 DSH 3.0', pb.indexOf(NEW_CLAIM) >= 0 && pb.indexOf('DSH 3.0') < 0);
  const o = process.env.DOUYA_N58_TONE;
  process.env.DOUYA_N58_TONE = '0';
  let pbOld = '';
  try { delete require.cache[require.resolve(psPath)]; pbOld = String((require(psPath).buildPersonaBlock({ userName: '潘一琪' }))); } catch (e) { /* ignore */ }
  if (o === undefined) delete process.env.DOUYA_N58_TONE; else process.env.DOUYA_N58_TONE = o;
  ok('A3', 'buildPersonaBlock（老毒舌分支 DOUYA_N58_TONE=0）同样带新口径、不带 DSH 3.0',
    pbOld.indexOf(NEW_CLAIM) >= 0 && pbOld.indexOf('DSH 3.0') < 0);
} else { ok('A2', '人设模块未加载', false); ok('A3', '人设模块未加载', false); }

console.log('RESULT pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);
