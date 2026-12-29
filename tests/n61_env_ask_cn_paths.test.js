// _n61_env_ask_cn_paths.test.js —— new61 · 备忘会话五条（2026-12-29 15:xx 老板多选批准 A/B/C/D + E）
// 用法：node tests/n61_env_ask_cn_paths.test.js
// 纪律：判据先冻结（本文件先写、先跑红，再改代码）；不改旧断言。
//   A 环境变量泄漏（引擎）：dsh 以 Electron Node 模式起必须 ELECTRON_RUN_AS_NODE=1，但 dsh 的 bash 孙进程会继承它
//     → 模型在豆芽里起的 Electron 应用被当 Node 跑。修法：起 dsh 时 --require 预加载把该变量从 dsh 进程环境摘掉。
//   B 问完还被扣未完成（引擎）：0 工具调用 + 回复在等用户回话（结尾问句 / 给了 A/B 选项）→ 不发「尚未生成 / 下一步继续写」硬话术。
//   C 没验证的不当主交付（提示词）：协议 2n。
//   D 正文只用中文（提示词）：协议 3b。
//   E 文件地址不裸显示（渲染层）：正文里的 Windows 绝对路径 → 「📁 文件名」小标签，点击 → showInFolder（文件夹直接打开）。
const fs = require('fs');
const path = require('path');
const os = require('os');
const vm = require('vm');
const Module = require('module');
const cp = require('child_process');

let pass = 0, fail = 0;
function ok(id, name, cond, extra) {
  if (cond) { pass++; console.log('PASS ' + id + ' ' + name); }
  else { fail++; console.log('FAIL ' + id + ' ' + name + (extra !== undefined ? ' | ' + String(extra).slice(0, 300) : '')); }
}

const SRC = path.join(__dirname, '..', 'src', 'main');
const ADIR = path.join(__dirname, '..', 'dist', 'renderer', 'assets');
const enSrc = fs.readFileSync(path.join(SRC, 'agentEngineDsh.js'), 'utf8');
const dcSrc = fs.readFileSync(path.join(SRC, 'dshClient.js'), 'utf8');
const mainSrc = fs.readFileSync(path.join(SRC, 'main.js'), 'utf8');
const patchSrc = fs.readFileSync(path.join(ADIR, 'dsb-patch.js'), 'utf8');

/* ===== A · 静态 ===== */
{
  ok('A-S1', 'dshClient：有 DOUYA_N61_ENVGUARD 开关 + 预加载守护脚本', /function n61EnvGuardOn\(\)/.test(dcSrc)
    && dcSrc.indexOf('DOUYA_N61_ENVGUARD') >= 0 && /function ensureDshEnvGuard\(\)/.test(dcSrc));
  ok('A-S2', '守护脚本内容：进程里 delete process.env.ELECTRON_RUN_AS_NODE', dcSrc.indexOf('delete process.env.ELECTRON_RUN_AS_NODE') >= 0);
  ok('A-S3', 'spawn dsh 时在 bin.js 前插 --require（仅当守护文件拿到）',
    /\["--expose-internals"\]\.concat\(guardArgs,\s*\[paths\.bin, "--profile", profile\]\)|'--expose-internals'\]\.concat\(guardArgs,\s*\[paths\.bin, '--profile', profile\]\)/.test(dcSrc)
    && dcSrc.indexOf("'--require'") >= 0);
  ok('A-S4', '起 dsh 仍要 ELECTRON_RUN_AS_NODE=1（回归护栏，不能把 dsh 自己搞挂）', dcSrc.indexOf("const childEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };") >= 0);
  ok('A-S5', 'MCP 桥（skillMcpServers）的 ELECTRON_RUN_AS_NODE 保留（回归护栏）',
    /ELECTRON_RUN_AS_NODE: '1'/.test(enSrc.slice(enSrc.indexOf('skillMcpServers'), enSrc.indexOf('skillMcpServers') + 2000)));
  ok('A-S6', 'envShrink 的 drop 名单补进 ELECTRON_RUN_AS_NODE', /const drop = \/\^\([^)]*ELECTRON_RUN_AS_NODE/.test(enSrc));
}

/* ===== A · 行为：守护脚本真能把变量摘掉（用 node --require 实测；对照组不带守护 → 变量还在） ===== */
let DC = null;
try { DC = require(path.join(SRC, 'dshClient.js')); } catch (e) { console.log('dshClient require failed: ' + (e && e.message)); }
if (DC && typeof DC.ensureDshEnvGuard === 'function') {
  const guard = DC.ensureDshEnvGuard();
  ok('A-B1', 'ensureDshEnvGuard 写出临时文件且内容含 delete', !!guard && fs.existsSync(guard) && fs.readFileSync(guard, 'utf8').indexOf('delete process.env.ELECTRON_RUN_AS_NODE') >= 0, guard);
  const env1 = Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' });
  const r1 = cp.spawnSync(process.execPath, ['--require', guard, '-e', 'process.stdout.write(String(process.env.ELECTRON_RUN_AS_NODE === undefined ? "GONE" : process.env.ELECTRON_RUN_AS_NODE))'], { env: env1, encoding: 'utf8', windowsHide: true });
  ok('A-B2', '带 --require 守护：子进程里 ELECTRON_RUN_AS_NODE 已不在（GONE）', String(r1.stdout).trim() === 'GONE', JSON.stringify({ out: r1.stdout, err: String(r1.stderr).slice(0, 120) }));
  const r2 = cp.spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.env.ELECTRON_RUN_AS_NODE === undefined ? "GONE" : process.env.ELECTRON_RUN_AS_NODE))'], { env: env1, encoding: 'utf8', windowsHide: true });
  ok('A-B3', '对照组（不带守护）：变量照旧继承 = 1（证明泄漏链就是环境继承）', String(r2.stdout).trim() === '1', JSON.stringify({ out: r2.stdout }));
  ok('A-B4', '开关关掉时 ensureDshEnvGuard 仍可用、n61EnvGuardOn 认 DOUYA_N61_ENVGUARD=0',
    typeof DC.n61EnvGuardOn === 'function' && (function () { const o = process.env.DOUYA_N61_ENVGUARD; process.env.DOUYA_N61_ENVGUARD = '0'; const v = DC.n61EnvGuardOn(); if (o === undefined) delete process.env.DOUYA_N61_ENVGUARD; else process.env.DOUYA_N61_ENVGUARD = o; return v === false; })());
} else {
  ['A-B1', 'A-B2', 'A-B3', 'A-B4'].forEach((id) => ok(id, 'dshClient 未导出 ensureDshEnvGuard', false));
}

/* ===== B/C/D · 静态 ===== */
{
  ok('B-S1', '引擎有 n61On 开关（DOUYA_N61）+ isAskingTurn 判定', /function n61On\(\)/.test(enSrc) && enSrc.indexOf('DOUYA_N61') >= 0 && /function isAskingTurn\(r\)/.test(enSrc));
  ok('B-S2', 'questionOnly 把等确认轮也算进去（askRound || 旧判定）', /const askRound = n61On\(\) && isAskingTurn\(r\);/.test(enSrc) && /const questionOnly = askRound \|\| /.test(enSrc));
  ok('B-S3', '等确认轮不发「尚未生成」硬话术（if (goalIncomplete && !askRound)）', /if \(goalIncomplete && !askRound\) \{/.test(enSrc));
  ok('C-S1', '协议含 2n【没验证的不当主交付】（不许「先双击它」）', enSrc.indexOf('【没验证的不当主交付（硬要求）】') >= 0 && enSrc.indexOf('先双击它') >= 0 && enSrc.indexOf('没验证') >= 0);
  ok('D-S1', '协议含 3b【正文只用中文】（思考过程不许漏进正文）', enSrc.indexOf('【正文只用中文（硬要求）】') >= 0 && /不许漏进正文/.test(enSrc));
}

/* ===== B/C/D · 行为（假 electron 加载引擎） ===== */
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

const BOSS_REPLY = '方案和选项已经放在上面，等你回一个 A 或 B，我再动手写文件，本轮没有落盘任何产物，也不会先造一个文件名占位。';
if (E && typeof E.isAskingTurn === 'function') {
  ok('B1', '老板原话（0 工具 + 等你回一个 A 或 B）→ 等确认轮 = true', E.isAskingTurn({ toolCalls: [], text: BOSS_REPLY }) === true);
  ok('B2', '0 工具 + 结尾问句 → true', E.isAskingTurn({ toolCalls: [], text: '你要单机版还是共享版？' }) === true);
  ok('B3', '0 工具 + 「选 A 吧」类等回话 → true', E.isAskingTurn({ toolCalls: [], text: '你选 A 或 B，我马上开工。' }) === true);
  ok('B4', '有工具调用 + 同样的话 → false（做了事就不算光在问）', E.isAskingTurn({ toolCalls: [{ name: 'bash' }], text: BOSS_REPLY }) === false);
  ok('B5', '正常交付陈述（0 工具）→ false（该催还得催）', E.isAskingTurn({ toolCalls: [], text: '已写完并保存为 使用说明.md，放在工作区目录里。' }) === false);
  ok('B6', '空文本 / 无文本 → false', E.isAskingTurn({ toolCalls: [], text: '' }) === false && E.isAskingTurn({ toolCalls: [], text: '   ' }) === false);
  ok('B7', '带长问句但末尾在汇报（陈述句）→ false', E.isAskingTurn({ toolCalls: [], text: '问题 3 个：数据存哪，稍后再说。结论：先做单机版，明早给你。' }) === false);
  const proto = String(E.withProtocol('hi'));
  ok('C1', 'withProtocol 真带出 2n（没验证的不当主交付 + 不许先双击它 + 未验证与已交付分开列）',
    proto.indexOf('2n. 【没验证的不当主交付（硬要求）】') >= 0 && proto.indexOf('先双击它') >= 0 && proto.indexOf('已交付（验证过）') >= 0);
  ok('C2', 'withProtocol 真带出 3b（正文只用中文 + 思考过程不许漏进正文）',
    proto.indexOf('3b. 【正文只用中文（硬要求）】') >= 0 && proto.indexOf('不许漏进正文') >= 0);
  ok('D1', '开关 DOUYA_N61=0 → n61On() = false（B 可回退；C/D 提示词不跟开关）', (function () {
    const o = process.env.DOUYA_N61; process.env.DOUYA_N61 = '0';
    const v = E.n61On();
    if (o === undefined) delete process.env.DOUYA_N61; else process.env.DOUYA_N61 = o;
    return v === false;
  })());
} else {
  ['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'C1', 'C2', 'D1'].forEach((id) => ok(id, '引擎未导出 isAskingTurn', false));
}

/* ===== E · 静态（dsb-patch.js 末段 + main.js showInFolder） ===== */
{
  ok('E-S1', 'dsb-patch.js 有 new61 段（幂等标记 __DSB_PATH_CHIP__）', patchSrc.indexOf('__DSB_PATH_CHIP__') >= 0 && patchSrc.indexOf('__DSB_PATH_CHIP_API__') >= 0);
  ok('E-S2', '只处理已定稿气泡：生成中（data-chat-generating）跳过', patchSrc.indexOf('[data-chat-generating="1"]') >= 0);
  ok('E-S3', '点击走 window.api.showInFolder（旧入口，已有 IPC）', patchSrc.indexOf('showInFolder') >= 0 && patchSrc.indexOf('.dsb-path-chip') >= 0);
  ok('E-S4', '不裸显整条路径：标签文本只放文件名（chipLabel），完整路径进 title/data 属性', /el\.title\s*=\s*"点击在文件夹里定位："\s*\+\s*(x\.v|p);/.test(patchSrc) && patchSrc.indexOf('chipLabel(x.v)') >= 0);
  ok('E-S5', 'main.js file:showInFolder：文件夹直接打开、文件才选中', /if \(st && st\.isDirectory\(\)\)/.test(mainSrc)
    && mainSrc.slice(mainSrc.indexOf("ipcMain.handle('file:showInFolder'"), mainSrc.indexOf("ipcMain.handle('file:showInFolder'") + 900).indexOf('isDirectory') >= 0);
}

/* ===== E · 行为：把新61段放进 vm（假 window/document）测纯函数 splitPaths / chipLabel ===== */
let API = null;
try {
  const idx = patchSrc.lastIndexOf('/* ════ new61');
  const code = idx >= 0 ? patchSrc.slice(idx) : '';
  const win = {};
  const docStub = { addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; }, getElementById() { return null; } };
  vm.runInNewContext(code, { window: win, document: docStub, setTimeout, console, NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 } });
  API = win.__DSB_PATH_CHIP_API__ || null;
} catch (e) { console.log('path chip vm failed: ' + (e && e.message)); }

if (API && typeof API.splitPaths === 'function') {
  const segs = API.splitPaths('已生成：C:\\Users\\kjhmm260330\\douya-claw-workspace\\2026-12-29-公司备忘录小工具\\使用说明.md，双击看看');
  const paths = segs.filter((x) => x.t === 'path').map((x) => x.v);
  ok('E-B1', '中文文件名路径被整条切出来（不截断在中文处）',
    paths.length === 1 && paths[0] === 'C:\\Users\\kjhmm260330\\douya-claw-workspace\\2026-12-29-公司备忘录小工具\\使用说明.md', JSON.stringify(paths));
  ok('E-B2', '中文逗号/句号不进路径（尾巴干净）', paths.length === 1 && !/[，。]$/.test(paths[0]));
  ok('E-B3', 'chipLabel 只留文件名（正文不裸显整条地址）', API.chipLabel(paths[0]) === '使用说明.md');
  const segs2 = API.splitPaths('输出在 D:/dyout21/DOUYA-3.0.9-setup.exe.');
  const p2 = segs2.filter((x) => x.t === 'path').map((x) => x.v);
  ok('E-B4', '正斜杠路径也认 + 句末英文句点不吞', p2.length === 1 && p2[0] === 'D:/dyout21/DOUYA-3.0.9-setup.exe' && API.chipLabel(p2[0]) === 'DOUYA-3.0.9-setup.exe', JSON.stringify(p2));
  const segs3 = API.splitPaths('文件夹 C:\\Users\\a\\2026-12-29-公司备忘录小工具\\ 里');
  const p3 = segs3.filter((x) => x.t === 'path').map((x) => x.v);
  ok('E-B5', '目录路径（结尾反斜杠）也能切出，标签是目录名', p3.length === 1 && API.chipLabel(p3[0]) === '2026-12-29-公司备忘录小工具', JSON.stringify(p3));
  const segs4 = API.splitPaths('链接 https://example.com/a/b 和版本 3.0.9 不是路径');
  ok('E-B6', 'URL / 版本号 / 普通文字不误伤（0 个 path 片段）', segs4.filter((x) => x.t === 'path').length === 0, JSON.stringify(segs4.map((x) => x.v)));
  ok('E-B7', '文本片段拼回去 = 原文（一个字符不丢）', segs.map((x) => x.v).join('') === '已生成：C:\\Users\\kjhmm260330\\douya-claw-workspace\\2026-12-29-公司备忘录小工具\\使用说明.md，双击看看');
} else {
  ['E-B1', 'E-B2', 'E-B3', 'E-B4', 'E-B5', 'E-B6', 'E-B7'].forEach((id) => ok(id, 'new61 段未加载出 __DSB_PATH_CHIP_API__', false));
}

console.log('RESULT pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);
