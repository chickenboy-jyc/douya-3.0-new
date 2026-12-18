// _n50b_unit.js —— new50b 单测：C0c「条件变更询问 = 继续算账，不落地」+ 不误拦执行令
const path = require('path');
const SRC = path.join(__dirname, '..', 'src', 'main');
const E = require(path.join(SRC, 'agentEngineDsh.js'));
let pass = 0, fail = 0;
function ok(cond, name) { if (cond) { pass++; console.log('  ✓ ' + name); } else { fail++; console.log('  ✗ ' + name); } }
const now = Date.now();
const pend3 = { session_id: 'x', status: 'discussing', proposals: 3, options: 3, candidate_action: '', referent: '春季活动怎么做，预算5万', kind: 'discuss', expires_at: now + 3600000 };

console.log('== D3-1 实机原句（C0c 主用例）==');
{
  const t = '第二套不错，但预算太高了，压到 2 万还能做吗？';
  const r1 = E.resolveTurnIntent(t, pend3);
  const r2 = E.resolveTurnIntent(t, null);
  ok(r1.intent === 'chat' && r1.rule === 'C0c', '有 3 方案上下文 → chat/C0c（不再 clarify/work）');
  ok(r2.intent === 'chat' && r2.rule === 'C0c', '无上下文 → chat/C0c');
  ok(r1.chosen === '第二套', '仍记录他点了「第二套」（供重算时对齐）');
}
console.log('== 条件变更 + 征询，各种说法都算 chat ==');
for (const t of [
  '时间压到 10 天还能做吗？',
  '预算只剩 5000 了，这个方案还行吗？',
  '人力砍到 1 个人，够不够？',
  '改成 2 万的话怎么样？',
  '预算太高了，降到 1 万呢',
]) {
  const r = E.resolveTurnIntent(t, pend3);
  ok(r.intent === 'chat' && r.rule === 'C0c', 'chat/C0c ← 「' + t + '」');
}
console.log('== 执行令不许被误拦（带 帮我/请/直接/保存为/生成 或没问号）==');
for (const [t, want] of [
  ['把预算压到 2 万，帮我重写这份方案保存为 春季方案B.md', 'work'],
  ['第二套，生成正式版', 'work'],
  ['预算压到 2 万，直接改成 2 万版', 'clarify'],
  ['预算改成 3 万，按这个改吧', 'clarify'],
  ['重新生成一份预算 2 万的方案', 'work'],
]) {
  const r = E.resolveTurnIntent(t, null);
  ok(r.intent === want, want + ' ← 「' + t + '」(实际 ' + r.intent + '/' + r.rule + ')');
}
console.log('== 49a 冻结矩阵体检（C0/C1/C2/C3/C4 原样）==');
const pend1 = Object.assign({}, pend3, { proposals: 1, options: 1, candidate_action: '生成正式版', proposed_artifact: '春季活动方案V2.md' });
for (const [t, want, p] of [
  ['第二套，生成正式版', 'work', pend1],
  ['就按第二套', 'chat', pend3],
  ['第二套好像更合适', 'chat', pend3],
  ['好的', 'chat', pend3],
  ['按你的思路做吧。', 'clarify', pend3],
  ['先别写，我再想想', 'chat', pend3],
]) {
  const r = E.resolveTurnIntent(t, p);
  ok(r.intent === want, want + ' ← 「' + t + '」(实际 ' + r.intent + '/' + r.rule + ')');
}
console.log('TOTAL pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);
