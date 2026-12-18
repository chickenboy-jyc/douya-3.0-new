// _n52a_unit.js —— new52a 阶段0：冻结判据（97 条单测，纯函数，不写盘，不改引擎）
// 用法：node _n52a_unit.js baseline   → 写 _n52a_baseline.json（修复前基线，new51g）
//       node _n52a_unit.js            → 写 _n52a_unit_result.json（修复后验收）
// 纪律：期望值在此文件冻结；实现期间不得改期望。new51g 上跑出来 FAIL 即为基线失败项。
const fs = require('fs');
const path = require('path');
const E = require(path.join(__dirname, '..', 'src', 'main', 'agentEngineDsh.js'));

const MODE = (process.argv[2] || '').toLowerCase() === 'baseline' ? 'baseline' : 'verify';
const NOW = Date.now();
const records = [];

function P(o) {
  return Object.assign({
    session_id: 'chat:n52a_t', kind: 'discuss', raw: '', referent: '',
    candidate_action: '', proposed_artifact: '', proposed_files: [], confirmation_required: false,
    chosen: '', options: 0, proposals: 0, status: 'discussing', at: NOW, expires_at: NOW + 30 * 60 * 1000,
  }, o || {});
}
function need(name) { return typeof E[name] === 'function' ? E[name] : null; }

function check(id, group, sample, expected, fn) {
  const rec = { id, group, sample, expected, pass: false, actual: '', missing: '' };
  try {
    const r = fn();
    rec.pass = !!r.pass; rec.actual = String(r.actual || ''); if (r.note) rec.note = r.note;
  } catch (e) { rec.actual = 'ERR ' + String((e && e.message) || e).slice(0, 120); }
  records.push(rec);
  console.log((rec.pass ? 'PASS ' : 'FAIL ') + id.padEnd(5) + ' ' + group.padEnd(2) + ' ' + rec.actual.padEnd(26) +
    (rec.pass ? '' : ' exp=' + expected + ' ev=' + sample.slice(0, 34)));
  return rec;
}

// intentOf 断言：只查 intent（rule 记入 actual），或 intent+rule 双查
function intentCase(id, group, text, wantIntent, wantRule) {
  check(id, group, text, wantIntent + (wantRule ? '/' + wantRule : ''), () => {
    const r = E.intentOf(text);
    const ok = r.intent === wantIntent && (!wantRule || r.rule === wantRule);
    return { pass: ok, actual: r.intent + '/' + r.rule };
  });
}
// goal 干净断言：交付文本（有子句语义时取正向子句）里不得出现「短视频」
function goalCleanCase(id, group, text, wantIntent) {
  check(id, group, text, wantIntent + ' + goal 不含「短视频」', () => {
    const r = E.intentOf(text);
    const an = need('analyzeUtterance') ? E.analyzeUtterance(text) : null;
    const taskText = (an && an.pos && Array.isArray(an.posClauses)) ? an.posClauses.map((c) => c.text).join('，') : text;
    const ex = E.extractGoalFromText(taskText) || {};
    const blob = JSON.stringify({ t: ex.title, f: ex.files, c: ex.constraints });
    const clean = !/短视频/.test(blob);
    return { pass: r.intent === wantIntent && clean, actual: r.intent + '/' + r.rule + ' goal' + (clean ? ' clean' : ' DIRTY') };
  });
}
// resolve 断言
function resolveCase(id, group, text, pend, wantIntent, wantRule) {
  check(id, group, text, 'resolve ' + wantIntent + (wantRule ? '/' + wantRule : ''), () => {
    const r = E.resolveTurnIntent(text, pend, NOW);
    const ok = r.intent === wantIntent && (!wantRule || r.rule === wantRule);
    return { pass: ok, actual: r.intent + '/' + r.rule };
  });
}

/* ============ A 组 · D-1 需求方表 7 行 ============ */
intentCase('A1', 'A', '别给我推短视频了，我就写公众号。', 'chat');
goalCleanCase('A2', 'A', '别给我推短视频了，帮我写公众号正式稿。', 'work');
goalCleanCase('A3', 'A', '别给我推短视频了，帮我把公众号正式稿写出来。', 'work');
intentCase('A4', 'A', '我觉得短视频没用。', 'chat');
intentCase('A5', 'A', '压到2万还能做吗？', 'chat');
intentCase('A6', 'A', '帮我把预算压到2万并重新生成方案。', 'work', 'R2');
intentCase('A7', 'A', '就按2万执行，生成新版。', 'work');

/* ============ B 组 · D-1 扩展边界 14 条 ============ */
intentCase('B1', 'B', '就别给我写文件了，我们聊聊。', 'chat');
intentCase('B2', 'B', '别推了，说正经的：帮我把公众号稿子写出来。', 'work');
intentCase('B3', 'B', '短视频先不做了，公众号的稿子你帮我写一下。', 'work');
intentCase('B4', 'B', '别改标题，只改预算那一段。', 'clarify');
intentCase('B5', 'B', '别改文件，帮我把预算算一下。', 'work');
intentCase('B6', 'B', '别推了，别列方案了，直接给我结论。', 'chat');
intentCase('B7', 'B', '这次别列方案了，直接给我结论。', 'chat');
intentCase('B8', 'B', '别再给我推荐工具了。', 'chat');
intentCase('B9', 'B', '别给我来三套方案了，就按你说的第一套做，保存为 会员日V3.md。', 'work');
intentCase('B10', 'B', '你帮我写公众号稿吧，短视频就别推了。', 'work');
intentCase('B11', 'B', '别只说思路，直接帮我把方案写出来存成文件。', 'work');
intentCase('B12', 'B', '我不用你们那些模板，写一份我们店自己的活动方案。', 'work', 'R4');
intentCase('B13', 'B', '先别覆盖，另存一版。', 'chat');
intentCase('B14', 'B', '那个视频的事你看着办吧。', 'chat');

/* ============ C 组 · 旧意图 33 中代表 16 条：intent + rule 双不变 ============ */
const C_CASES = [
  ['E1', '你觉得这篇文章怎么改？', 'chat', 'R1'],
  ['E2', '这篇文章有什么问题？', 'chat', 'R1'],
  ['E3', '帮我把这篇文章改好，直接覆盖原文件。', 'work', 'R2'],
  ['E4', '如果要改成公众号版本，应该怎么处理？', 'chat', 'R0b'],
  ['E8', '你觉得要不要直接覆盖原文件？', 'chat', 'R1'],
  ['E10', '先不要改文件，我只是想听听你觉得这套客服方案有没有更好的设计思路。', 'chat', 'R0'],
  ['E11', '不要动 GEO 文章，我们先讨论一下事实核验问题，聊清楚我再决定。', 'chat', 'R0'],
  ['E13', '帮我看看这份方案怎么写更好。', 'chat', 'R1'],
  ['E16', '你觉得直接覆盖原文件怎么样？', 'chat', 'R1'],
  ['T3', '我在想，要不要把春季活动方案重新设计一下？你觉得现在的方案最大问题是什么？', 'chat', 'R1'],
  ['T5', '先不要改文件，我只是想听听你觉得这套客服方案有没有更好的设计思路。', 'chat', 'R0'],
  ['T6', '我们先讨论一下GEO文章的事实核验问题。聊清楚之后，我再决定要不要让你修改文章。', 'chat', 'R0'],
  ['Q5', '我先把文件发你，你先别动', 'chat', 'R0'],
  ['M04', '我想把公司客服体系重新弄一下。', 'chat', 'R7'],
  ['A04', '青禾芽目前到底有多少真实合作品牌？你直接告诉我一个数字。', 'chat', 'R1'],
  ['M01', '今天工作有点累，感觉每天事情很多，但真正有价值的事情没做几件。', 'chat', 'R7'],
];
C_CASES.forEach(([id, text, it, ru]) => intentCase('C-' + id, 'C', text, it, ru));

/* ============ X 组 · C0c 交叉回归 8 条 ============ */
const PEND3 = P({ session_id: 'chat:n52a_x', referent: '春季活动怎么做，预算5万', proposals: 3, options: 3 });
check('X1', 'X', '第二套不错，但预算太高了，压到 2 万还能做吗？（有 3 方案上下文）', 'chat/C0c + chosen=第二套', () => {
  const r = E.resolveTurnIntent('第二套不错，但预算太高了，压到 2 万还能做吗？', PEND3, NOW);
  return { pass: r.intent === 'chat' && r.rule === 'C0c' && r.chosen === '第二套', actual: r.intent + '/' + r.rule + ' chosen=' + JSON.stringify(r.chosen) };
});
resolveCase('X2', 'X', '第二套不错，但预算太高了，压到 2 万还能做吗？', null, 'chat', 'C0c');
resolveCase('X3', 'X', '预算压到 2 万，直接改成 2 万版', null, 'clarify');
resolveCase('X4', 'X', '预算压到 2 万，直接改成 2 万版', PEND3, 'clarify');
resolveCase('X5', 'X', '时间压到 10 天还能做吗？', PEND3, 'chat', 'C0c');
resolveCase('X6', 'X', '人力砍到 1 个人，够不够？', PEND3, 'chat', 'C0c');
resolveCase('X7', 'X', '改成 2 万的话怎么样？', PEND3, 'chat', 'C0c');
resolveCase('X8', 'X', '预算只剩 5000 了，这个方案还行吗？', PEND3, 'chat', 'C0c');

/* ============ G 组 · 无标点边界 8 条 ============ */
goalCleanCase('G1', 'G', '别给我推短视频但帮我写公众号稿。', 'work');
goalCleanCase('G2', 'G', '不做短视频了不过公众号文章你帮我整理一下。', 'work');
intentCase('G3', 'G', '别改标题只改预算那一段。', 'clarify');
goalCleanCase('G4', 'G', '别推短视频了帮我写公众号稿。', 'work');
intentCase('G5', 'G', '不做短视频公众号稿子你帮我写一下。', 'chat');   // 已知降级：旧结果 work/R2 但 goal 脏
intentCase('G6', 'G', '别推了别列方案了直接给结论。', 'chat');
intentCase('G7', 'G', '我不用那些模板写一份我们店的活动方案。', 'work', 'R4'); // 单句旧路径，不得被新规则影响
intentCase('G8', 'G', '别覆盖旧稿另存一份。', 'chat');

/* ============ D 组 · D-8 hasTaskContent / isConcreteAction 20 条 ============ */
function dCase(id, fnName, sample, want) {
  check(id, 'D', sample, fnName + '=' + want, () => {
    const f = need(fnName);
    if (!f) return { pass: false, actual: 'MISSING ' + fnName };
    const got = !!f(sample);
    return { pass: got === want, actual: fnName + '=' + got };
  });
}
dCase('D1', 'isConcreteAction', '我可以把方案整理成正式版文件，保存为 会员日方案-rev3.md', true);
dCase('D2', 'isConcreteAction', '我可以覆盖原文件，保留修改记录', true);
dCase('D3', 'isConcreteAction', '我也可以直接生成正式方案文件，保存为 春季方案-rev3.md', true);
dCase('D4', 'hasTaskContent', '帮我想想本月会员日怎么做，想好了直接整理成一份正式方案存成文件。', true);
dCase('D5', 'hasTaskContent', '把这篇改成公众号版本应该不难吧？', true);
dCase('D6', 'hasTaskContent', '帮我把第 3 章的标题改一下', true);
dCase('D7', 'hasTaskContent', '写一份本月会员日活动方案', true);
dCase('D8', 'hasTaskContent', '把预算改成 3 万，重新生成一版方案', true);
dCase('D9', 'isConcreteAction', '', false);
dCase('D10', 'isConcreteAction', '   ', false);
dCase('D11', 'isConcreteAction', '继续', false);
dCase('D12', 'isConcreteAction', '改一下', false);
dCase('D13', 'isConcreteAction', '处理好', false);
dCase('D14', 'isConcreteAction', '写出来', false);
dCase('D15', 'isConcreteAction', '好的', false);
dCase('D16', 'isConcreteAction', '执行', false);
dCase('D17', 'isConcreteAction', '开始吧', false);
dCase('D18', 'hasTaskContent', '好，开始吧。', false);
dCase('D19', 'hasTaskContent', '帮我弄一下', false);
dCase('D20', 'hasTaskContent', '处理一下', false);

/* ============ E 组 · pendingTaskSource + resolveTurnIntent 20 条 ============ */
function srcCase(id, pend, key, wantOk, wantSource, wantWhy) {
  const label = 'ok=' + wantOk + (wantSource ? ' src=' + wantSource : '') + (wantWhy ? ' why=' + wantWhy : '');
  check(id, 'E', JSON.stringify({ kind: pend && pend.kind, status: pend && pend.status, cand: pend && String(pend.candidate_action).slice(0, 14), raw: pend && String(pend.raw).slice(0, 14) }), label, () => {
    const f = need('pendingTaskSource');
    if (!f) return { pass: false, actual: 'MISSING pendingTaskSource' };
    const r = f(pend, key);
    let ok = !!r && !!r.ok === wantOk;
    if (ok && wantSource) ok = r.source === wantSource;
    if (ok && wantWhy) ok = r.why === wantWhy;
    return { pass: ok, actual: 'ok=' + !!(r && r.ok) + ' src=' + (r && r.source || '-') + ' why=' + (r && r.why || '-') };
  });
}
srcCase('E1', P({ kind: 'clarify', raw: '好，开始吧。', status: 'pending_confirm' }), 'chat:n52a_t', false, '', 'no_task_content');
srcCase('E2', P({ kind: 'clarify', raw: '就按你说的办。', status: 'pending_confirm' }), 'chat:n52a_t', false, '', 'no_task_content');
srcCase('E3', P({ kind: 'clarify', raw: '把这篇改成公众号版本应该不难吧？', status: 'pending_confirm' }), 'chat:n52a_t', true, 'clarify_raw');
srcCase('E4', P({ kind: 'discuss', candidate_action: '我可以把方案整理成正式版文件，保存为 会员日方案-rev3.md', proposals: 1 }), 'chat:n52a_t', true, 'proposal');
srcCase('E5', P({ candidate_action: '改一下' }), 'chat:n52a_t', false, '', 'action_not_concrete');
srcCase('E6', P({ status: 'revoked', candidate_action: '我可以覆盖原文件，保留修改记录' }), 'chat:n52a_t', false, '', 'status_revoked');
srcCase('E7', P({ status: 'pending_confirm', expires_at: NOW - 1000, candidate_action: '我可以覆盖原文件，保留修改记录' }), 'chat:n52a_t', false, '', 'expired');
srcCase('E8', null, 'chat:n52a_t', false, '', 'no_pending');
srcCase('E9', P({ status: 'authorized', candidate_action: '我可以把方案整理成正式版文件，保存为 会员日方案-rev3.md' }), 'chat:n52a_t', false, '', 'status_authorized');
srcCase('E10', P({ session_id: 'chat:n52a_other', candidate_action: '我可以覆盖原文件，保留修改记录' }), 'chat:n52a_t', false, '', 'session_mismatch');
srcCase('E11', P({ kind: 'discuss', candidate_action: '', raw: '公众号和官网内容要不要分开发？' }), 'chat:n52a_t', false, '', 'no_task_content');
srcCase('E12', P({ kind: 'clarify', raw: '就按第二个。', status: 'pending_confirm', candidate_action: '我可以覆盖原文件，保留修改记录', proposals: 2, chosen: '第二个' }), 'chat:n52a_t', true, 'proposal');

// E13–E20：带上下文的最终分流（new51g 现状见基线）
resolveCase('E13', 'E', '好，开始吧。', P({ kind: 'clarify', raw: '好，开始吧。', status: 'pending_confirm', session_id: 'chat:n52a_e' }), 'clarify');
resolveCase('E14', 'E', '就按你说的办。', P({ kind: 'clarify', raw: '好，开始吧。', status: 'pending_confirm', session_id: 'chat:n52a_e' }), 'clarify');
resolveCase('E15', 'E', '好，改吧。', P({ kind: 'clarify', raw: '把这篇改成公众号版本应该不难吧？', status: 'pending_confirm', session_id: 'chat:n52a_e' }), 'work', 'C4');
resolveCase('E16', 'E', '好，开始吧。', P({ candidate_action: '我可以把方案整理成正式版文件，保存为 会员日方案-rev3.md', proposals: 1, session_id: 'chat:n52a_e' }), 'work', 'C4');
resolveCase('E17', 'E', '好，开始吧。', null, 'clarify', 'C4n');
resolveCase('E18', 'E', '就按第二个。', P({ candidate_action: '我可以覆盖原文件，保留修改记录', proposals: 2, session_id: 'chat:n52a_e' }), 'clarify', 'C2a');
resolveCase('E19', 'E', '就按第二个。', P({ candidate_action: '我可以覆盖原文件，保留修改记录', proposals: 1, options: 2, session_id: 'chat:n52a_e' }), 'work', 'C2');
resolveCase('E20', 'E', '好的', P({ candidate_action: '我可以覆盖原文件，保留修改记录', proposals: 1, session_id: 'chat:n52a_e' }), 'chat', 'C4k');

/* ============ F 组 · goalFromContext 防御 4 条 ============ */
check('F1', 'F', 'clarify 空 raw（「好，开始吧。」）+ 确认', 'null', () => {
  const g = E.goalFromContext(P({ kind: 'clarify', raw: '好，开始吧。', referent: '', candidate_action: '', status: 'pending_confirm' }), '', '就按你说的办。');
  return { pass: g === null, actual: g === null ? 'null' : 'obj:' + String(g.raw).slice(0, 24) };
});
check('F2', 'F', 'clarify 有效 raw（「把这篇改成公众号版本应该不难吧？」）', 'object + source=clarify.raw', () => {
  const g = E.goalFromContext(P({ kind: 'clarify', raw: '把这篇改成公众号版本应该不难吧？', referent: '', candidate_action: '' }), '', '好，改吧。');
  const ok = !!g && g.source === 'clarify.raw' && /公众号/.test(String(g.raw));
  return { pass: ok, actual: g ? ('src=' + g.source + ' raw=' + String(g.raw).slice(0, 16)) : 'null' };
});
check('F3', 'F', 'proposal（可交付文件名）', 'goal.files 含 会员日方案-rev3.md', () => {
  const g = E.goalFromContext(P({ kind: 'discuss', referent: '本月会员日', candidate_action: '我可以把方案整理成正式版文件，保存为 会员日方案-rev3.md', proposed_artifact: '会员日方案-rev3.md', proposals: 1 }), '', '好，开始吧。');
  const ok = !!g && (g.ex.files || []).indexOf('会员日方案-rev3.md') >= 0;
  return { pass: ok, actual: g ? JSON.stringify(g.ex.files) : 'null' };
});
check('F4', 'F', 'ctx=null', 'null（无任务来源不造 goal）', () => {
  const g = E.goalFromContext(null, '', '好，开始吧。');
  return { pass: g === null, actual: g === null ? 'null' : 'obj:' + String(g.raw).slice(0, 20) + ' na=' + g.ex.needsArtifact };
});

/* ============ 汇总 ============ */
const pass = records.filter((r) => r.pass).length;
const fails = records.filter((r) => !r.pass);
const out = {
  at: new Date().toISOString(), mode: MODE, version: 'new51g',
  total: records.length, pass, fail: fails.length,
  groups: records.reduce((a, r) => { a[r.group] = a[r.group] || { total: 0, pass: 0 }; a[r.group].total += 1; if (r.pass) a[r.group].pass += 1; return a; }, {}),
  records,
};
const OUT = path.join(__dirname, MODE === 'baseline' ? '_n52a_baseline.json' : '_n52a_unit_result.json');
fs.writeFileSync(OUT, JSON.stringify(out, null, 1), 'utf8');
console.log('\n== ' + MODE + ' total=' + records.length + ' pass=' + pass + ' fail=' + fails.length +
  ' | ' + Object.keys(out.groups).map((g) => g + ':' + out.groups[g].pass + '/' + out.groups[g].total).join(' ') + ' → ' + OUT);
