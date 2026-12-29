// _n63_activity_gate_narrow.test.js —— new63 · 活动 Brief 门禁误拦修（2026-12-29 16:29 老板选 C）
// 用法：node tests/n63_activity_gate_narrow.test.js
// 纪律：判据先冻结（本文件先写、先跑红，再改代码）。
//   背景：老板发了一段 300 字的 GEO/竞品判断（里面有「借着学习做线下沙龙的」），被 activityBriefGuard 当成
//   「要做沙龙」的请求，不调模型、直接甩「出活动方案前，先对齐 3 件事」问卷。老板原话：「what？这是什么鬼」。
//   A 收窄触发：请求动词必须落在「祈使位置」（子句开头，可带 帮我/给我/我想/周末 等前缀；长文 >160 字须有显式「帮我…」）——
//     观点 / 定语里的「做…沙龙」不再算请求。
//   B 改问法：三行问卷砍成一行；不答不追问，下一轮直接按默认开工（engine-default）。
//   回滚：DOUYA_N63=0。
const fs = require('fs');
const os = require('os');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src', 'main');
const A = require(path.join(SRC, 'activityBriefGuard.js'));
const src = fs.readFileSync(path.join(SRC, 'activityBriefGuard.js'), 'utf8');

let pass = 0, fail = 0;
function ok(id, name, cond, extra) {
  if (cond) { pass++; console.log('PASS ' + id + ' ' + name); }
  else { fail++; console.log('FAIL ' + id + ' ' + name + (extra !== undefined ? ' | ' + String(extra).slice(0, 280) : '')); }
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'douya_n63_'));
const cfg = { userDataDir: TMP };
let keyN = 0;
function nk(tag) { return (tag || 's') + '_' + (++keyN); }
function G(key, text, turnKind) {
  return A.gate({ cfg, key, goal: null, userText: text, turnKind: turnKind || 'new_goal' });
}

const BOSS_TEXT = 'GEO你应该知道的 需要先做SEO 你可以看我们的前端页 他几乎写满了别爬我 没有认证的东西 GEO再怎么做都是缺乏持续性的你应该比我更了解 更别说我们某内容平台上的文章都用了ai编造的内容 当然我做这个调研并不是想夸对手有多好 在我看来半斤八两 但是他们至少像个正规军 而我们还在四处游击 所有的资源都是靠抢的 还有一点某行业学堂你可能搜不到 你可以试试另一个平台 借着学习做线下沙龙的 品牌方做赞助 趁机卖卖货 宣传品类这样';

/* ===== S · 静态 ===== */
{
  ok('S1', '有 DOUYA_N63 开关 + n63On()', /function n63On\(\)/.test(src) && src.indexOf('DOUYA_N63') >= 0);
  ok('S2', '有祈使位置判定函数 imperativeRequestOf', /function imperativeRequestOf\(/.test(src));
  ok('S3', 'ask 句已砍成单行（askSentence 里不再有换行 join）',
    /function askSentence\(\)/.test(src) && /askSentence\(\)[\s\S]{0,900}?if \(n63On\(\)\) return '/.test(src));
  ok('S4', 'n63 分支在旧 ask-again 之前返回（不答直接按默认），DOUYA_N63=0 才走旧绕路',
    (function () { const a = src.indexOf("'engine-default-no-answer'"); const b = src.indexOf("reason: 'ask-again'"); return a > 0 && b > a; })());
  ok('S5', 'engine-default 不答路径：reason engine-default-no-answer', src.indexOf("'engine-default-no-answer'") >= 0);
}

/* ===== A · 收窄：观点/定语不再触发 ===== */
{
  const g1 = G(nk('boss'), BOSS_TEXT, 'new_goal');
  ok('A1', '老板原话（含「借着学习做线下沙龙的」）→ none（不再拦成活动问卷）', g1.action === 'none', JSON.stringify(g1).slice(0, 160));
  const g2 = G(nk('attr'), '借着学习做线下沙龙的 品牌方做赞助 趁机卖卖货', 'new_goal');
  ok('A2', '定语里的「做线下沙龙的」→ none', g2.action === 'none', JSON.stringify(g2).slice(0, 160));
  const g3 = G(nk('view'), 'GEO 再怎么做都是缺乏持续性的，我们某内容平台上的文章还用了 AI 编的内容', 'new_goal');
  ok('A3', '观点句里的「做」→ none', g3.action === 'none', JSON.stringify(g3).slice(0, 160));
  const g4 = G(nk('disc'), '这场活动大概什么时候办合适', 'new_goal');
  ok('A4', '讨论式问句（这场活动什么时候办）→ none（不是祈使请求）', g4.action === 'none', JSON.stringify(g4).slice(0, 160));

  // 真请求仍要拦（回归护栏，旧 A1/A9/A14/I4 的同类）
  const t1 = G(nk('ok1'), '给我做一个元旦的活动', 'new_goal');
  ok('A5', '「给我做一个元旦的活动」→ 仍 ask（旧行为保持）', t1.action === 'ask' && t1.reason === 'need-form', JSON.stringify(t1).slice(0, 120));
  const t2 = G(nk('ok2'), '帮我策划一场春季新品发布活动', 'new_goal');
  ok('A6', '「帮我策划一场春季新品发布活动」→ 仍 ask', t2.action === 'ask' && t2.reason === 'need-form', JSON.stringify(t2).slice(0, 120));
  const t3 = G(nk('ok3'), '帮我策划一个春季直播活动', 'new_goal');
  ok('A7', '「帮我策划一个春季直播活动」→ 仍 ask', t3.action === 'ask' && t3.reason === 'need-form', JSON.stringify(t3).slice(0, 120));
  const t4 = G(nk('ok4'), '周末想办个线下沙龙', 'new_goal');
  ok('A8', '「周末想办个线下沙龙」→ 仍 ask（祈使开头带时间前缀）', t4.action === 'ask' && t4.reason === 'need-form', JSON.stringify(t4).slice(0, 120));
  const t5 = G(nk('ok5'), '办个活动吧', 'new_goal');
  ok('A9', '「办个活动吧」→ 仍 ask', t5.action === 'ask' && t5.reason === 'need-form', JSON.stringify(t5).slice(0, 120));
  const t6 = G(nk('ok6'), '我想做一场年底的线下沙龙', 'new_goal');
  ok('A10', '「我想做一场年底的线下沙龙」→ 仍 ask', t6.action === 'ask' && t6.reason === 'need-form', JSON.stringify(t6).slice(0, 120));

  // 评价 / 无请求 / 已说形态：旧判据不变
  const e1 = G(nk('eval'), '上次活动真不错', 'new_goal');
  ok('A11', '「上次活动真不错」→ none/evaluation-not-request（旧判据不变）', e1.action === 'none' && e1.reason === 'evaluation-not-request', JSON.stringify(e1).slice(0, 120));
  const e2 = G(nk('what'), '春季活动是什么时候', 'new_goal');
  ok('A12', '「春季活动是什么时候」→ none/no-request-signal（旧判据不变）', e2.action === 'none' && e2.reason === 'no-request-signal', JSON.stringify(e2).slice(0, 120));
  const e3 = G(nk('form'), '帮我做一张活动海报', 'new_goal');
  ok('A13', '「帮我做一张活动海报」→ none/form-already-given（旧判据不变）', e3.action === 'none' && e3.reason === 'form-already-given', JSON.stringify(e3).slice(0, 120));
}

/* ===== B · 改问法：单行 + 不答不追问直接按默认 ===== */
{
  const sent = A.askSentence();
  ok('B1', 'ask 句单行（无换行），且仍含 形态 / 默认 / 给谁看 三要素', typeof sent === 'string' && sent.indexOf('\n') < 0
    && /形态/.test(sent) && /默认/.test(sent) && /给谁看/.test(sent), sent);
  const k = nk('b2');
  const q0 = G(k, '给我做一个元旦的活动', 'new_goal');
  ok('B2', '第一轮 → ask（单行）', q0.action === 'ask' && q0.sentence === sent);
  // 旧规格会再问一次（ask-again）；新规格：不答不追问，直接按默认
  const q1 = G(k, '这场活动大概什么时候办合适', 'new_goal');
  ok('B3', '没答、下一轮还在说活动 → 直接 confirm/engine-default-no-answer（不追问）',
    q1.action === 'confirm' && q1.reason === 'engine-default-no-answer' && q1.brief && q1.brief.source === 'engine-default',
    JSON.stringify(q1).slice(0, 180));
  ok('B4', '按默认开工的 brief：form=活动方案文档、relation=新做一套',
    q1.brief && q1.brief.form === '活动方案文档' && q1.brief.relation === '新做一套', JSON.stringify(q1.brief || {}));
  // 回答形态仍走 answered（回归）
  const k2 = nk('b5');
  G(k2, '给我做一个元旦的活动', 'new_goal');
  const a = G(k2, '做一张海报，给门店导购执行', 'new_goal');
  ok('B5', '答了形态 → confirm/answered，form=海报（旧行为）', a.action === 'confirm' && a.reason === 'answered' && a.brief.form === '海报', JSON.stringify(a).slice(0, 160));
  // pending 期间换话题不乱按默认
  const k3 = nk('b6');
  G(k3, '给我做一个元旦的活动', 'new_goal');
  const t = G(k3, '帮我查一下昨天的销售数据', 'new_goal');
  ok('B6', '未答且换话题 → none（不按默认、不追问）', t.action === 'none' && t.reason === 'pending-other-topic', JSON.stringify(t).slice(0, 160));
}

/* ===== C · 回退开关 DOUYA_N63=0 → 旧行为（三行问卷 + 追问两次） ===== */
{
  const o = process.env.DOUYA_N63;
  process.env.DOUYA_N63 = '0';
  const s0 = A.askSentence();
  ok('C1', 'DOUYA_N63=0 → ask 句回旧三行（含换行）', s0.indexOf('\n') >= 0, s0.slice(0, 80));
  const k = nk('c2');
  G(k, '给我做一个元旦的活动', 'new_goal');
  const q1 = G(k, '这场活动大概什么时候办合适', 'new_goal');
  ok('C2', 'DOUYA_N63=0 → 旧行为：第二次问（ask-again）', q1.action === 'ask' && q1.reason === 'ask-again', JSON.stringify(q1).slice(0, 120));
  if (o === undefined) delete process.env.DOUYA_N63; else process.env.DOUYA_N63 = o;
}

try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
console.log('RESULT pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);
