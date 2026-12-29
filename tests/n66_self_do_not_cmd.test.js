// n66_self_do_not_cmd.test.js —— new66 · 自指排除：用户说「我自己改」 不是 给豆芽下指令
// 用法：node tests/n66_self_do_not_cmd.test.js
// 纪律：判据先冻结（本文件先写、先跑红，再改代码）；不改旧断言。
//
// 事故（老板 2026-12-29 18:0x 实测复现）：
//   任务「某竞品跟我们有什么区别」交付后，老板接着发：
//     「你稍等下 我改完你在帮我看下」
//   引擎回：「我没接上上文（可能是新会话，或者之前聊的已经过期了）。你说的这句我当成「你要我开始做某件事」——」
//   （模型完全没被调用）。取证：agentEngineDsh.js:672 的 f.dirStrong 词表里有「改完 / 改一下 / 马上 / 立刻 / 动手 / 开始做」
//   等，不区分是谁在改；这句话 14 字、无 target、非提问 → :1084 shortConfirm=true → :1086 startLike=true →
//   :1094 hasCand=false 且 ctx.referent 空 → clarify/C4n → :2269 固定话术。
//   同一现象也命中：我改完你在帮我看下 / 我改一下再给你 / 等下我改完发你 / 我马上改 / 我直接改了 / 我动手了 /
//   我这边开始做了 / 你等下 我改好叫你 / 等我改完（全部 clarify/C4n，有上下文时 clarify/C4q）。
//
// new66 判据（等价方案 A，老板 12-29 选 A）：
//   · 新增 isSelfDoing(text)：「我」前面是分隔符/起始（不是 帮/给/替/让/叫/要/想/请 之后），
//     且「我」后面（可夹 自己/这边/先/待会/马上/一下/立刻… ）跟的是动作词（改/写/做/弄/修/调/看/发/动手/开始…）
//     ⇒ 施事是用户自己，f.dirStrong 置 false（落回 chat，不再 shortConfirm/C4n/C4q）；
//   · 使令句（帮我改一下这段 / 你把这段改一下 / 改一下 / 改好发我 / 动手吧 / 开始做 / 马上给我改）不受影响；
//   · 回退开关 DOUYA_N66=0 → 回到旧行为（dirStrong 照旧、老板原话仍 clarify/C4n）。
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

/* ===== S · 静态 ===== */
{
  ok('S1', '有 n66On() + DOUYA_N66 开关', /function n66On\(\)/.test(enSrc) && enSrc.indexOf('DOUYA_N66') >= 0);
  ok('S2', '有 isSelfDoing(text) 判定', /function isSelfDoing\(text\)/.test(enSrc));
  ok('S3', 'dirStrong 算完后按 isSelfDoing 覆写为 false（且受 n66On 开关控制）',
    /if \(n66On\(\) && isSelfDoing\(t\)\) f\.dirStrong = false;/.test(enSrc));
  ok('S4', '自指判定只处理「我」前一个非空白字不是使令词（帮/给/替/让/叫/要/想/请/被）',
    enSrc.indexOf('if (prev && /[帮给替让叫要想请被]/.test(prev)) continue;') >= 0);
  ok('S5', '启动口吻也按自指摘掉（tone = (n66On() && isSelfDoing(t)) ? \'\' : confirmToneOf(t)）',
    enSrc.indexOf("const tone = (n66On() && isSelfDoing(t)) ? '' : confirmToneOf(t);") >= 0);
}

/* ===== 行为：假 electron 加载引擎 ===== */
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

const NOW = Date.now();
const P = (o) => Object.assign({ session_id: 'chat:n66', kind: 'discuss', raw: '', referent: '',
  candidate_action: '', proposed_artifact: '', proposed_files: [], confirmation_required: false,
  chosen: '', options: 0, proposals: 0, status: 'discussing', at: NOW, expires_at: NOW + 30 * 60 * 1000 }, o || {});
const withCtx = P({ referent: '某竞品跟我们的区别', candidate_action: '做一份竞品对比' });

if (E && typeof E.resolveTurnIntent === 'function' && typeof E.extractIntentFeatures === 'function') {
  /* ---- 自指句：不再落 clarify/C4n / C4q ---- */
  const selfCases = [
    ['B1', '老板原话「你稍等下 我改完你在帮我看下」（无上下文）', '你稍等下 我改完你在帮我看下', null],
    ['B2', '「我改完你在帮我看下」', '我改完你在帮我看下', null],
    ['B3', '「我改一下再给你」', '我改一下再给你', null],
    ['B4', '「等下我改完发你」', '等下我改完发你', null],
    ['B5', '「我马上改」', '我马上改', null],
    ['B6', '「我直接改了」', '我直接改了', null],
    ['B7', '「我动手了」', '我动手了', null],
    ['B8', '「我这边开始做了」', '我这边开始做了', null],
    ['B9', '「你等下 我改好叫你」', '你等下 我改好叫你', null],
    ['B10', '「等我改完」', '等我改完', null],
    ['B11', '老板原话（有上下文 referent）→ 也不落 C4q / 不执行', '你稍等下 我改完你在帮我看下', withCtx],
    ['B12', '「我改一下再给你」（有上下文）→ 不落 C4q', '我改一下再给你', withCtx],
  ];
  for (const [id, name, text, pend] of selfCases) {
    const r = E.resolveTurnIntent(text, pend, NOW);
    ok(id, name + ' → chat（非 clarify/C4n/C4q）',
      r.intent === 'chat' && r.rule !== 'C4n' && r.rule !== 'C4q', r.intent + '/' + r.rule);
  }

  /* ---- 使令句 / 非自指：保持原样（回归护栏） ---- */
  const keepCases = [
    ['R1', '「帮我改一下这段」→ work/R2 不动', '帮我改一下这段', 'work', 'R2'],
    ['R2', '「你把这段改一下」→ work/R2 不动', '你把这段改一下', 'work', 'R2'],
    ['R3', '「改一下」→ 原本就 clarify/C4n（没「我」）', '改一下', 'clarify', 'C4n'],
    ['R4', '「你改完发我」→ 仍 clarify/C4n（是让豆芽改）', '你改完发我', 'clarify', 'C4n'],
    ['R5', '「改好发我」→ 仍 clarify/C4n', '改好发我', 'clarify', 'C4n'],
    ['R6', '「动手吧」→ 仍 clarify/C4n', '动手吧', 'clarify', 'C4n'],
    ['R7', '「开始做」→ 仍 clarify/C4n', '开始做', 'clarify', 'C4n'],
    ['R8', '「马上给我改」→ 仍 clarify/C4n（给+我 不是自指）', '马上给我改', 'clarify', 'C4n'],
    ['R9', '「给我做一份竞品对比」→ work/R2 不动', '给我做一份竞品对比', 'work', 'R2'],
  ];
  for (const [id, name, text, wantIntent, wantRule] of keepCases) {
    const r = E.resolveTurnIntent(text, null, NOW);
    ok(id, name, r.intent === wantIntent && r.rule === wantRule, r.intent + '/' + r.rule);
  }

  /* ---- 特征层：dirStrong 被摘掉 / 不被摘掉 ---- */
  ok('F1', 'extractIntentFeatures(老板原话).dirStrong === false',
    E.extractIntentFeatures('你稍等下 我改完你在帮我看下').dirStrong === false);
  ok('F2', '「帮我改一下这段」dirStrong 仍为 true（使令词「帮」不摘）',
    E.extractIntentFeatures('帮我改一下这段').dirStrong === true);
  ok('F3', '「你把这段改一下」dirStrong 仍为 true',
    E.extractIntentFeatures('你把这段改一下').dirStrong === true);

  /* ---- 开关 DOUYA_N66=0 → 回旧行为 ---- */
  const old = process.env.DOUYA_N66;
  process.env.DOUYA_N66 = '0';
  const rOld = E.resolveTurnIntent('你稍等下 我改完你在帮我看下', null, NOW);
  const dOld = E.extractIntentFeatures('你稍等下 我改完你在帮我看下').dirStrong;
  if (old === undefined) delete process.env.DOUYA_N66; else process.env.DOUYA_N66 = old;
  ok('D1', 'DOUYA_N66=0：dirStrong 照旧 true 且老板原话回 clarify/C4n（可回退）',
    dOld === true && rOld.intent === 'clarify' && rOld.rule === 'C4n', JSON.stringify({ dOld, r: rOld.intent + '/' + rOld.rule }));
  ok('D2', 'DOUYA_N66 恢复后：老板原话 → chat（开关是唯一开关点）', (function () {
    const r = E.resolveTurnIntent('你稍等下 我改完你在帮我看下', null, NOW);
    return r.intent === 'chat';
  })(), E.resolveTurnIntent('你稍等下 我改完你在帮我看下', null, NOW).intent);
} else {
  ['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8', 'B9', 'B10', 'B11', 'B12', 'R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'R9', 'F1', 'F2', 'F3', 'D1', 'D2']
    .forEach((id) => ok(id, '引擎未加载出 resolveTurnIntent / extractIntentFeatures', false));
}

console.log('RESULT pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);
