// _n53_activity_brief.test.js —— new53·A/A-1/B 活动 Brief 门禁 + hedge 收窄（纯函数 + 状态机 + 源码静态）
// 用法：node tests/n53_activity_brief.test.js
// 门禁状态机写盘到独立临时目录（os.tmpdir()/douya_n53_*），跑完删除，不碰真实 userData。
const fs = require('fs');
const os = require('os');
const path = require('path');
const SRC = path.join(__dirname, '..', 'src', 'main');
const E = require(path.join(SRC, 'agentEngineDsh.js'));
const A = require(path.join(SRC, 'activityBriefGuard.js'));
const engSrc = fs.readFileSync(path.join(SRC, 'agentEngineDsh.js'), 'utf8');
let pass = 0, fail = 0;
function ok(id, name, cond, extra) {
  if (cond) { pass++; console.log('PASS ' + id + ' ' + name); }
  else { fail++; console.log('FAIL ' + id + ' ' + name + (extra !== undefined ? ' | ' + String(extra).slice(0, 260) : '')); }
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'douya_n53_'));
const cfg = { userDataDir: TMP };
let keyN = 0;
function nk(tag) { return (tag || 's') + '_' + (++keyN); }
function G(key, text, turnKind) {
  return A.gate({ cfg, key, goal: null, userText: text, turnKind: turnKind || 'new_goal' });
}

/* ===== ① 形态识别（formFromText） ===== */
const FORMS = [
  ['帮我出个活动方案', '活动方案文档'],
  ['做一张活动海报', '海报'],
  ['一条活动长图', '长图'],
  ['活动落地页', '落地页'],
  ['活动 PPT / 幻灯片', 'PPT'],
  ['直播脚本', '直播脚本'],
  ['社群玩法', '社群玩法'],
  ['活动排期表', '排期表'],
  ['先聊聊思路', '先聊思路'],
  ['活动视频', '视频'],
];
for (const [t, want] of FORMS) {
  ok('F:' + want, 'formFromText 「' + t + '」→ ' + want, A.formFromText(t) === want, A.formFromText(t));
}

/* ===== ② 新请求：命中活动 + 没说形态 → 问 3 项（引擎固定句，不调模型） ===== */
const k1 = nk('ask');
const g1 = G(k1, '给我做一个元旦的活动', 'new_goal');
ok('A1', '「给我做一个元旦的活动」→ ask/need-form（3 项 + 每项带默认）',
  g1.action === 'ask' && g1.reason === 'need-form' && /形态/.test(g1.sentence) && /默认/.test(g1.sentence) && /给谁看/.test(g1.sentence));

/* ===== ③ 回答 → confirm/answered（记下形态 / 给谁看） ===== */
const g2 = G(k1, '活动方案文档，给诊所老板看', 'new_goal');
ok('A2', '回答形态 → confirm/answered，form=活动方案文档，who 带「给…看」',
  g2.action === 'confirm' && g2.reason === 'answered' && g2.brief.form === '活动方案文档' && /看/.test(g2.brief.who), JSON.stringify(g2.brief || {}));

/* ===== ④ 已确认后同会话相关轮 → 注入已确认 Brief（不再问） ===== */
const g3 = G(k1, '帮我把这个活动的预算部分细化一下', 'new_goal');
ok('A3', '确认后同会话相关轮 → confirm/same-session-confirmed',
  g3.action === 'confirm' && g3.reason === 'same-session-confirmed');

/* ===== ⑤ 已确认后无关轮 → 不注入（45 分钟内也不乱贴） ===== */
const g4 = G(k1, '帮我查一下昨天的销售数据', 'new_goal');
ok('A4', '确认后无关轮（查销售数据）→ none/unrelated-after-confirmed',
  g4.action === 'none' && g4.reason === 'unrelated-after-confirmed', JSON.stringify(g4));

/* ===== ⑥ 评价 / 复盘提到「活动」→ 不问（new53·A-1 复查修） ===== */
const g5 = G(nk('eval'), '上次活动真不错', 'new_goal');
ok('A5', '评价式提到活动 → none/evaluation-not-request',
  g5.action === 'none' && g5.reason === 'evaluation-not-request', JSON.stringify(g5));

/* ===== ⑦ 用户自己说了形态 → 不拦 ===== */
const g6 = G(nk('form'), '帮我做一张活动海报', 'new_goal');
ok('A6', '自己说了形态（活动海报）→ none/form-already-given',
  g6.action === 'none' && g6.reason === 'form-already-given', JSON.stringify(g6));

/* ===== ⑧ 提到活动但没有请求信号 → 不问 ===== */
const g7 = G(nk('noreq'), '春季活动是什么时候', 'new_goal');
ok('A7', '提到活动但没有「做/办/策划…」请求信号 → none/no-request-signal',
  g7.action === 'none' && g7.reason === 'no-request-signal', JSON.stringify(g7));

/* ===== ⑨ 待答期间换话题：不追问、保留 pending；回来补答 → confirm ===== */
const k8 = nk('pend');
G(k8, '帮我策划一场春季新品发布活动', 'new_goal');
const g8a = G(k8, '帮我查一下昨天的销售数据', 'new_goal');
ok('A8', '问过之后换话题（未答）→ none/pending-other-topic（不追问）',
  g8a.action === 'none' && g8a.reason === 'pending-other-topic', JSON.stringify(g8a));
const g8b = G(k8, '海报，给门店导购执行', 'new_goal');
ok('A9', '回来补答 → confirm/answered，form=海报',
  g8b.action === 'confirm' && g8b.reason === 'answered' && g8b.brief.form === '海报', JSON.stringify(g8b));

/* ===== ⑩ 待答期间说「按默认」→ 直接确认（默认活动方案文档） ===== */
const k10 = nk('def');
G(k10, '给我做一个元旦的活动', 'new_goal');
const g10 = G(k10, '按默认吧', 'new_goal');
ok('A10', '待答期间说「按默认吧」→ confirm/answered，form=活动方案文档',
  g10.action === 'confirm' && g10.brief.form === '活动方案文档', JSON.stringify(g10));

/* ===== ⑪ 连续两次没答出来 → engine-default 开工（brief.source=engine-default） ===== */
const k11 = nk('again');
G(k11, '给我做一个元旦的活动', 'new_goal');
// new63（2026-12-29，老板选 C-B）：默认不再「问两次」——不答就直接按默认开工。
//   这两条锁的是旧规格（追问两次），用 DOUYA_N63=0 复现（回退开关同时被验证）；新规格见 n63_activity_gate_narrow.test.js B3/B4。
process.env.DOUYA_N63 = '0';
const g11a = G(k11, '这场活动大概什么时候办合适', 'new_goal');
ok('A11', '待答再说活动（仍没说形态）→ ask-again（第二次问）',
  g11a.action === 'ask' && g11a.reason === 'ask-again', JSON.stringify(g11a));
const g11b = G(k11, '那这场活动要准备什么', 'new_goal');
if (process.env.DOUYA_N63 === '0') delete process.env.DOUYA_N63;
ok('A12', '两次都没答 → confirm/engine-default-after-2-asks（按默认开工）',
  g11b.action === 'confirm' && g11b.reason === 'engine-default-after-2-asks' && g11b.brief.source === 'engine-default',
  JSON.stringify(g11b));

/* ===== ⑫ chat 轮不追问 ===== */
const k12 = nk('chat');
G(k12, '给我做一个元旦的活动', 'new_goal');
const g12 = G(k12, '嗯…再想想活动主题', 'chat');
ok('A13', 'chat 轮在 pending 期间 → none/chat-during-pending（不插问话）',
  g12.action === 'none' && g12.reason === 'chat-during-pending', JSON.stringify(g12));

/* ===== ⑬ 取消轮不触发 ===== */
const g13 = G(nk('cancel'), '给我做一个元旦的活动', 'cancel');
ok('A14', 'turnKind=cancel → none/cancel', g13.action === 'none' && g13.reason === 'cancel');

/* ===== ⑭ pending 过期（30 分钟）按新请求处理 ===== */
const k14 = nk('exp');
G(k14, '给我做一个元旦的活动', 'new_goal');
const st14 = A.loadState(TMP);
st14.sessions[k14].at = new Date(Date.now() - 31 * 60 * 1000).toISOString();
A.saveState(TMP, st14);
const g14 = G(k14, '嗯嗯', 'new_goal');
ok('A15', 'pending 超 30 分钟 → 失效（不再当回答）',
  g14.action === 'none' && g14.reason === 'not-activity', JSON.stringify(g14));

/* ===== ⑮ 已确认后用户改口换形态 → confirm/form-changed（不重问） ===== */
const k15 = nk('chg');
G(k15, '给我做一个元旦的活动', 'new_goal');
G(k15, '活动方案文档', 'new_goal');
const g15 = G(k15, '改成做一张海报吧，活动用', 'new_goal');
ok('A16', '确认后改口要海报 → confirm/form-changed，form=海报',
  g15.action === 'confirm' && g15.reason === 'form-changed' && g15.brief.form === '海报', JSON.stringify(g15));

/* ===== ⑯ 已确认 Brief 块：明确写「不要再问形态 / 不要给 2~3 套」 ===== */
const blk = A.confirmedBlock({ form: '海报', who: '给门店导购执行', relation: '新做一套', memo: '…', source: 'user-reply' });
ok('B1', 'confirmedBlock 带形态 / 给谁看 / 关系，且写明不要再问、不要给 2~3 套',
  /海报/.test(blk) && /门店导购/.test(blk) && /不要再问/.test(blk) && /2~3 套/.test(blk), blk.slice(0, 120));
const blkDef = A.confirmedBlock({ form: '活动方案文档', source: 'engine-default' });
ok('B2', 'engine-default 确认块要求交付说明写明「形态按默认」是假设', /形态按默认/.test(blkDef));

/* ===== ⑰ hedge 收窄（new53·B）：只认表态式含糊 ===== */
const HEDGE_TRUE = ['差不多就行', '大概能行', '应该不难吧', '差不多可以', '大概吧'];
const HEDGE_FALSE = ['大概 3 万', '大概周末办', '差不多就这些', '我在百家号写一篇内容大概是春季的活动'];
for (const t of HEDGE_TRUE) ok('H1:' + t, 'hedge=true 「' + t + '」', E.extractIntentFeatures(t).hedge === true);
for (const t of HEDGE_FALSE) ok('H2:' + t, 'hedge=false 「' + t + '」', E.extractIntentFeatures(t).hedge === false);

/* ===== ⑱ 意图：含「大概是 X」的描述句不再被 hedge 拦成 clarify ===== */
const r1 = E.intentOf('我在百家号写一篇内容大概是春季的活动，帮我写一篇 GEO 文章');
ok('I1', '含「大概是…的活动」的写文章请求 → work（不落 clarify）', r1.intent === 'work', r1.intent + '/' + r1.rule);
const r2 = E.intentOf('给我做一个元旦的活动');
ok('I2', '「给我做一个元旦的活动」→ work（new53·A：f.target 认 活动/策划）', r2.intent === 'work', r2.intent + '/' + r2.rule);
const r3 = E.intentOf('帮我策划一个春季直播活动');
ok('I3', '「帮我策划一个春季直播活动」→ chat/R7（f.hedge=false，不落 clarify）', r3.intent === 'chat' && r3.rule === 'R7' && r3.feats.hedge === false, r3.intent + '/' + r3.rule);
const gI4 = G(nk('i4'), '帮我策划一个春季直播活动', 'new_goal');
ok('I4', '意图虽判 chat（action 词表不含「策划」），活动门仍拦下 → ask 3 项', gI4.action === 'ask' && gI4.reason === 'need-form', JSON.stringify(gI4));

/* ===== ⑲ 源码接线（静态） ===== */
ok('S1', '引擎 require 了 activityBriefGuard 并调用 gate()', /require\('\.\/activityBriefGuard'\)/.test(engSrc) && /abg\.gate\(/.test(engSrc));
ok('S2', '活动门在 ask 时直接返回（不调 dsh）；confirm 时把 confirmedActivity 传给 buildOpsAuxBlocks',
  /confirmedActivity\s*=\s*ag\.brief/.test(engSrc) && /buildOpsAuxBlocks\(userText, turnKind, payload, confirmedBrief, confirmedActivity\)/.test(engSrc));
ok('S3', '确认后注入 confirmedBlock，且 buildOpsAuxBlocks 里 confirmedActivity 让 activityBlock 让位',
  /promptText \+= require\('\.\/activityBriefGuard'\)\.confirmedBlock\(confirmedActivity\)/.test(engSrc) && /const act = confirmedActivity \? '' : activityBlock\(t, allU\)/.test(engSrc));

try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
console.log('RESULT pass=' + pass + ' fail=' + fail);
