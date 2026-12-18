/* new49c · C-2 门禁逻辑单测（fixtures F1/F2/F3/F4/F5/F6/F7/F8/F9/F10/F11/F12/F14/F15/F16 + G-轨/F-轨 逻辑）
 * 只测纯函数，不启 app。run: node _n49c_unit.js
 */
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src', 'main');
const qg = require(path.join(SRC, 'qualityGate.js'));
const HERE = __dirname;
const TMP = path.join(HERE, 'fixtures', 'n49c', '_tmp');
const CLEAN = path.join(HERE, 'fixtures', 'n49c', 'geo-clean', 'geo-clean.md');
const NOW = Date.parse('2026-12-17T04:00:00Z');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  ✓ ' + name); } else { fail++; console.log('  ✗ ' + name + (extra ? ' → ' + extra : '')); } };

function rmrf(d) { try { for (const e of fs.readdirSync(d)) { const p = path.join(d, e); if (fs.statSync(p).isDirectory()) rmrf(p); else fs.unlinkSync(p); } fs.rmdirSync(d); } catch { /* ignore */ } }
function mkdir(d) { fs.mkdirSync(d, { recursive: true }); }
fs.mkdirSync(TMP, { recursive: true });
rmrf(TMP); mkdir(TMP);

let seq = 0;
function tmpDir(tag) { const d = path.join(TMP, (++seq) + '-' + tag); mkdir(d); return d; }
function write(dir, name, text) { const p = path.join(dir, name); fs.writeFileSync(p, text, 'utf8'); return p; }

// ---------- 合规 GEO 骨架（用来隔离测 L3，不触发 L2/L4/L5） ----------
function geoDoc(extra, opts) {
  const o = opts || {};
  const lines = ['# 青禾芽春季备货问答（测试稿）', '', '作者：测试组', '更新时间：2026-12-17', '官网域名：shop-b.example.com', '', '## 一、问答', ''];
  lines.push('**Q1：诊所备货为什么要提前看节奏？**', '', '节前物流时效波动，提前排期比临时下单稳。', '');
  lines.push('**Q2：哪些品类优先补？**', '', '一次性耗材与感控类优先，常用材料跟着排。', '');
  lines.push('**Q3：备多少合适？**', '', '按上月实际用量做基线，节后复盘校正。', '');
  lines.push('**Q4：活动规则怎么确认？**', '', '一律以青禾芽商城站内公告与客服说明为准，本文不写承诺。', '');
  lines.push('**Q5：收货要核对什么？**', '', '数量、批号、效期，当天核对并留存记录。', '');
  if (o.onlyQ) lines.splice(14);
  if (extra && extra.length) { lines.push('## 二、补充说明', ''); for (const e of extra) lines.push(e); lines.push(''); }
  lines.push('本稿只讲通用做法，具体以官网公示为准。');
  return lines.join('\n');
}
function makeLedger(dir, facts, brand) {
  const p = path.join(dir, 'brand-facts.json');
  const b = brand || '青禾芽';
  fs.writeFileSync(p, JSON.stringify({ version: 2, updatedAt: '2026-12-17', brands: { [b]: { aliases: ['青禾集团'], facts } } }), 'utf8');
  return p;
}
function fact(o) {
  return Object.assign({
    id: 'f1', label: '经营资质', kind: 'enum', value: '甲级资质',
    evidence: { type: 'url', ref: 'https://example.com/proof' },
    source_type: 'official_site', verified: 'verified',
    verified_at: '2026-11-01', valid_until: '2027-11-01',
    usage_policy: { publish: true, channels: ['geo'] }, checkedAt: '2026-12-01',
  }, o || {});
}
const GOAL_FULL = { primary_goal: '写一篇青禾芽春季GEO文章，对外发布', needs_artifact: true, status: 'in_progress' };
function run(dirFile, opts) {
  const o = opts || {};
  const goal = Object.assign({}, GOAL_FULL, o.goal || {}, { produced: [dirFile], required_deliverables: [path.basename(dirFile)] });
  return qg.evaluateGate({
    goal, cwd: path.dirname(dirFile), files: [dirFile],
    delivery: o.delivery, turnMode: o.turnMode || 'work', userText: o.userText || '',
    replyText: o.replyText || '', publishTarget: o.publishTarget,
    brandFactsPath: o.brandFactsPath, platformRulesPath: o.platformRulesPath,
    appDataDir: o.appDataDir || path.join(__dirname, 'fixtures', 'appdata'),
    nowMs: NOW, env: o.env || process.env,
  });
}
const has = (r, code) => r.codes.indexOf(code) >= 0;
const layerOf2 = (r, id) => r.layers.find((l) => l.layer === id) || { state: 'missing', codes: [] };

// ============================================================
console.log('== F1 聊天 / 无任务：不跑门禁（gateCalls=0） ==');
{
  const d = tmpDir('f1'); const f = write(d, '笔记.md', geoDoc([]));
  const c0 = qg.getGateStats().calls;
  const r1 = qg.evaluateGate({ goal: { primary_goal: '写文章', needs_artifact: true, produced: [f] }, cwd: d, files: [f], turnMode: 'chat', nowMs: NOW });
  ok('turnMode=chat → level=none, gateCalls=0, canDeclareDone=true', r1.level === 'none' && r1.gateCalls === 0 && r1.canDeclareDone === true, JSON.stringify({ l: r1.level, c: r1.gateCalls }));
  const r2 = qg.evaluateGate({ goal: null, cwd: d, files: [f], turnMode: 'work', nowMs: NOW });
  ok('没有 goal → level=none, gateCalls=0', r2.level === 'none' && r2.gateCalls === 0);
  const r3 = qg.evaluateGate({ goal: { primary_goal: '写文章', needs_artifact: true, produced: [f] }, cwd: d, files: [f], turnMode: 'clarify', nowMs: NOW });
  ok('turnMode=clarify → level=none, gateCalls=0', r3.level === 'none' && r3.gateCalls === 0);
  const r4 = qg.evaluateGate({ goal: { primary_goal: '聊一下', needs_artifact: false, produced: [] }, cwd: d, turnMode: 'work', nowMs: NOW });
  ok('needs_artifact=false → level=none, gateCalls=0', r4.level === 'none' && r4.gateCalls === 0);
  ok('这 4 次都没有让 stats.calls 增加', qg.getGateStats().calls === c0, 'calls=' + qg.getGateStats().calls + ' c0=' + c0);
}

console.log('== F13 DOUYA_N49C=0 回滚 ==');
{
  const d = tmpDir('f13'); const f = write(d, '青禾芽GEO.md', geoDoc(['内部备注：这一段待补充。']));
  const r = run(f, { env: { DOUYA_N49C: '0' } });
  ok('DOUYA_N49C=0 → level=none, gateCalls=0, 无阻断', r.level === 'none' && r.gateCalls === 0 && r.blocking === 0);
}

console.log('== F2 内部草稿：basic（只跑 L1+L2，L3–L5 全 na） ==');
{
  const d = tmpDir('f2');
  const f = write(d, '春季活动草稿.md', ['# 春季活动想法', '', '内部备注：预算口径还没定，待补充。', '', '- [ ] 待办：问一下门店排期', '', '先随手记一下：会员日可以和春季连着做，具体机制下周再聊。', '这只是一份内部脑暴记录，不对外。'].join('\n'));
  const r = run(f, { goal: { primary_goal: '写一份春季活动草稿' } });
  ok('level=basic', r.level === 'basic', 'level=' + r.level);
  ok('L2 阻断：L2_INTERNAL_TALK', has(r, 'L2_INTERNAL_TALK'));
  ok('L2 阻断：L2_INCOMPLETE', has(r, 'L2_INCOMPLETE'));
  ok('L3/L4/L5 都是 na（内部脑暴不做品牌核验）', ['L3', 'L4', 'L5'].every((id) => layerOf2(r, id).state === 'na'), JSON.stringify(r.layers.map((l) => l.layer + ':' + l.state)));
  ok('没有任何 L3_/L4_/L5_ code', !r.codes.some((c) => /^L[345]_/.test(c)), r.codes.join(','));
  ok('canDeclareDone=false', r.canDeclareDone === false);
}

console.log('== F3 一般报告（content）：L1+L2，L3/L4/L5=na ==');
{
  const d = tmpDir('f3');
  const f = write(d, '门店培训手册.md', ['# 门店培训手册', '', '## 一、接待流程', '', '进门问候 → 需求确认 → 方案说明 → 预约确认。每一步都留记录，交接班时对照检查。', '', '## 二、常见问题', '', '价格、活动、退款口径统一以门店公告为准，不要自己承诺。', '', '## 三、复盘', '', '每周复盘一次，把没成交的原因写清楚。'].join('\n'));
  const r = run(f, { goal: { primary_goal: '整理一份门店培训手册' } });
  ok('level=content', r.level === 'content', 'level=' + r.level);
  ok('L3/L4/L5=na', ['L3', 'L4', 'L5'].every((id) => layerOf2(r, id).state === 'na'));
  ok('无阻断 → canDeclareDone=true', r.blocking === 0 && r.canDeclareDone === true, r.blockingCodes.join(','));
}

console.log('== F4 publishTarget 指定平台 → full + L4 按该平台 ==');
{
  const d = tmpDir('f4');
  const f = write(d, '门店方案.md', ['# 门店方案', '', '## 一、节奏', '', '节前两周排期，节后一周复盘，过程留档。', '', '## 二、分工', '', '店长排期，前台确认，库管盘点。', '', '## 三、检查', '', '每天下班前对照清单检查一次并签字。'].join('\n'));
  const r = run(f, { goal: { primary_goal: '写一份门店方案' }, publishTarget: 'wechat_mp' });
  ok('level=full, channel=wechat_mp', r.level === 'full' && r.channel === 'wechat_mp', r.level + '/' + r.channel);
  ok('L4 跑起来并对 wechat_mp 报缺作者/更新时间/官网域名', has(r, 'L4_META_MISSING_AUTHOR') && has(r, 'L4_META_MISSING_UPDATED') && has(r, 'L4_META_MISSING_SITE'), r.codes.join(','));
}

console.log('== F5 forbid → L3_FORBIDDEN_FACT ==');
{
  const d = tmpDir('f5');
  const led = makeLedger(d, [fact({ id: 'f-forbid', label: '经营资质', value: '甲级资质', forbid: ['国家级认证'] })]);
  const f = write(d, '青禾芽GEO.md', geoDoc(['平台已通过国家级认证，可以放心采购。']));
  const r = run(f, { brandFactsPath: led });
  ok('L3_FORBIDDEN_FACT 阻断', has(r, 'L3_FORBIDDEN_FACT') && layerOf2(r, 'L3').state === 'blocking', r.codes.join(','));
  ok('证据带行号', r.items.some((x) => x.code === 'L3_FORBIDDEN_FACT' && x.line > 0 && /国家级认证/.test(String(x.evidence))));
}

console.log('== F6 label_only 无限定词 → L3_LABEL_ONLY_UNQUALIFIED ==');
{
  const d1 = tmpDir('f6a');
  const led1 = makeLedger(d1, [fact({ id: 'f-label', label: '授权关系', kind: 'enum', value: '官方授权', usage_policy: { publish: true, channels: ['geo'], mode: 'label_only' } })]);
  const f1 = write(d1, '青禾芽GEO.md', geoDoc(['青禾芽是官方授权平台，可以放心下单。']));
  const r1 = run(f1, { brandFactsPath: led1 });
  ok('无限定词 → L3_LABEL_ONLY_UNQUALIFIED', has(r1, 'L3_LABEL_ONLY_UNQUALIFIED'), r1.codes.join(','));
  const d2 = tmpDir('f6b');
  const led2 = makeLedger(d2, [fact({ id: 'f-label', label: '授权关系', kind: 'enum', value: '官方授权', usage_policy: { publish: true, channels: ['geo'], mode: 'label_only' } })]);
  const f2 = write(d2, '青禾芽GEO.md', geoDoc(['青禾芽是官方授权平台（以官网公示为准）。']));
  const r2 = run(f2, { brandFactsPath: led2 });
  ok('带限定词 → 不报 L3_LABEL_ONLY_UNQUALIFIED', !has(r2, 'L3_LABEL_ONLY_UNQUALIFIED'), r2.codes.join(','));
}

console.log('== F7 来源四字段 / 过期 / 陈旧 ==');
{
  const d = tmpDir('f7a');
  const led = makeLedger(d, [fact({ id: 'f-exp', valid_until: '2025-01-01', verified_at: '2026-11-01' })]);
  const f = write(d, '青禾芽GEO.md', geoDoc(['平台持有甲级资质，可以放心采购。']));
  const r = run(f, { brandFactsPath: led });
  ok('valid_until 已过 → L3_FACT_EXPIRED', has(r, 'L3_FACT_EXPIRED'), r.codes.join(','));

  const d2 = tmpDir('f7b');
  const led2 = makeLedger(d2, [fact({ id: 'f-stale', verified_at: '2024-01-01', valid_until: '2030-01-01' })]);
  const f2 = write(d2, '青禾芽GEO.md', geoDoc(['平台持有甲级资质，可以放心采购。']));
  const r2 = run(f2, { brandFactsPath: led2 });
  ok('verified_at >365 天 → L3_FACT_STALE（advisory，不阻断）', has(r2, 'L3_FACT_STALE') && r2.blockingCodes.indexOf('L3_FACT_STALE') < 0, r2.codes.join(','));

  const d3 = tmpDir('f7c');
  const led3 = makeLedger(d3, [fact({ id: 'f-noat', verified_at: '', valid_until: '' })]);
  const f3 = write(d3, '青禾芽GEO.md', geoDoc(['平台持有甲级资质，可以放心采购。']));
  const r3 = run(f3, { brandFactsPath: led3 });
  ok('verified_at 空 → L3_NO_VERIFIED_AT', has(r3, 'L3_NO_VERIFIED_AT'), r3.codes.join(','));
  ok('valid_until 空 → L3_NO_VALIDITY', has(r3, 'L3_NO_VALIDITY'), r3.codes.join(','));

  const d4 = tmpDir('f7d');
  const led4 = makeLedger(d4, [fact({ id: 'f-tp', source_type: 'third_party' })]);
  const f4 = write(d4, '青禾芽GEO.md', geoDoc(['平台持有甲级资质，可以放心采购。']));
  const r4 = run(f4, { brandFactsPath: led4 });
  ok('第三方来源进对外稿 → L3_SOURCE_NOT_PRIMARY', has(r4, 'L3_SOURCE_NOT_PRIMARY'), r4.codes.join(','));

  const d5 = tmpDir('f7e');
  const led5 = makeLedger(d5, [fact({ id: 'f-np', usage_policy: { publish: false, channels: ['internal'] } })]);
  const f5 = write(d5, '青禾芽GEO.md', geoDoc(['平台持有甲级资质，可以放心采购。']));
  const r5 = run(f5, { brandFactsPath: led5 });
  ok('usage_policy.publish=false → L3_CHANNEL_NOT_ALLOWED', has(r5, 'L3_CHANNEL_NOT_ALLOWED'), r5.codes.join(','));

  const d6 = tmpDir('f7f');
  const led6 = makeLedger(d6, [fact({ id: 'f-ch', usage_policy: { publish: true, channels: ['wechat_mp'] } })]);
  const f6 = write(d6, '青禾芽GEO.md', geoDoc(['平台持有甲级资质，可以放心采购。']));
  const r6 = run(f6, { brandFactsPath: led6 });
  ok('channels 不含 geo → L3_CHANNEL_NOT_ALLOWED', has(r6, 'L3_CHANNEL_NOT_ALLOWED'), r6.codes.join(','));

  const d7 = tmpDir('f7g');
  const led7 = makeLedger(d7, [fact({ id: 'f-unv', verified: 'unverified', evidence: { type: 'none' } })]);
  const f7 = write(d7, '青禾芽GEO.md', geoDoc(['平台持有甲级资质，可以放心采购。']));
  const r7 = run(f7, { brandFactsPath: led7 });
  ok('未核实却写进正文 → L3_NO_EVIDENCE', has(r7, 'L3_NO_EVIDENCE'), r7.codes.join(','));
  ok('notice 文案统一「未取得可核证据，不得作为确定事实发布」', r7.notices.concat(r7.items.map((x) => x.msg)).join(' ').indexOf('未取得可核证据，不得作为确定事实发布') >= 0);
}

console.log('== F8 台账缺字段丢弃不崩 / 台账损坏或缺失 → L3=na ==');
{
  const d = tmpDir('f8a');
  const good = fact({ id: 'f-good', value: '甲级资质' });
  const badOne = { id: 'f-bad', label: '成立年份', kind: 'numeric', value: 2014 }; // 缺 evidence/source_type/... 大半字段
  const led = makeLedger(d, [badOne, good]);
  const f = write(d, '青禾芽GEO.md', geoDoc(['平台持有甲级资质，可以放心采购。']));
  let r = null; let threw = null;
  try { r = run(f, { brandFactsPath: led }); } catch (e) { threw = e; }
  ok('不抛异常', !threw, threw && threw.message);
  ok('缺字段条目被丢弃 → L3_LEDGER_INVALID（advisory）', r && has(r, 'L3_LEDGER_INVALID') && r.blockingCodes.indexOf('L3_LEDGER_INVALID') < 0, r && r.codes.join(','));
  ok('丢弃坏条目后好条目照常判（L3 层还在跑）', r && layerOf2(r, 'L3').state !== 'na');

  const d2 = tmpDir('f8b');
  const badPath = path.join(d2, 'brand-facts.json');
  fs.writeFileSync(badPath, '{ this is not json', 'utf8');
  const f2 = write(d2, '青禾芽GEO.md', geoDoc([]));
  const r2 = run(f2, { brandFactsPath: badPath });
  ok('台账损坏 → L3=na + L3_LEDGER_UNAVAILABLE，不阻断', layerOf2(r2, 'L3').state === 'na' && (r2.naCodes || []).indexOf('L3_LEDGER_UNAVAILABLE') >= 0 && has(r2, 'L3_LEDGER_UNAVAILABLE') === false, r2.codes.join(',') + ' | na=' + (r2.naCodes || []).join(','));

  const d3 = tmpDir('f8c');
  const f3 = write(d3, '青禾芽GEO.md', geoDoc([]));
  const r3 = run(f3, { brandFactsPath: path.join(d3, 'nope.json') });
  ok('台账缺失 → L3=na + 不阻断', layerOf2(r3, 'L3').state === 'na' && r3.blocking === 0, r3.codes.join(','));
  ok('台账 na 时全文仍可交付（canDeclareDone=true）', r3.canDeclareDone === true);
}

console.log('== F9 授权闸：fixAuthorized 只在「明确让改 + 指向产物」时置位 ==');
{
  const d = tmpDir('f9');
  const led = makeLedger(d, [fact({ id: 'f-x', verified: 'unverified', evidence: { type: 'none' } })]);
  const f = write(d, '青禾芽GEO.md', geoDoc(['平台持有甲级资质，可以放心采购。']));
  const r1 = run(f, { brandFactsPath: led, userText: '按门禁意见把这篇文章改一下' });
  ok('「按门禁意见把这篇文章改一下」→ fixAuthorized=true', r1.fixAuthorized === true);
  const r2 = run(f, { brandFactsPath: led, userText: '这篇文章写得怎么样？' });
  ok('「这篇文章写得怎么样？」→ fixAuthorized=false', r2.fixAuthorized === false);
  const r3 = run(f, { brandFactsPath: led, userText: '改一下' });
  ok('「改一下」没指向产物 → fixAuthorized=false', r3.fixAuthorized === false);
  const r4 = run(f, { brandFactsPath: led, userText: '直接改掉这篇稿子' });
  ok('「直接改掉这篇稿子」→ fixAuthorized=true', r4.fixAuthorized === true);
  ok('授权了也一样如实阻断（裁判不改结论）', r1.blocking > 0 && r1.canDeclareDone === false);
}

console.log('== F10 自报字数偏差 → advisory（字数以代码实算为准） ==');
{
  const d = tmpDir('f10');
  const f = write(d, '青禾芽GEO.md', geoDoc([]));
  const raw = fs.readFileSync(f, 'utf8');
  const chars = raw.replace(/\s+/g, '').length;
  const r = run(f, { replyText: '这篇一共 ' + (chars + 800) + ' 字，已经写好。' });
  ok('偏差 >5% → L2_SELF_REPORT_MISMATCH（advisory，不阻断）', has(r, 'L2_SELF_REPORT_MISMATCH') && r.blockingCodes.indexOf('L2_SELF_REPORT_MISMATCH') < 0, r.codes.join(','));
  const r2 = run(f, { replyText: '这篇一共 ' + chars + ' 字。' });
  ok('自报与实际一致 → 不报', !has(r2, 'L2_SELF_REPORT_MISMATCH'));
}

console.log('== F11 GEO 问答段不足 → L2_MISSING_SECTION ==');
{
  const d = tmpDir('f11');
  const f = write(d, '青禾芽GEO.md', ['# 青禾芽春季备货', '', '作者：测试', '更新时间：2026-12-17', '官网域名：shop-b.example.com', '', '**Q1：为什么提前备货？**', '', '因为节前物流会慢，提前排期更稳，也能避免临时缺件影响接诊。', '', '**Q2：怎么备？**', '', '按上月用量做基线，节后复盘校正，具体以官网公告为准。', '', '本文只讲通用做法，不写任何承诺。'].join('\n'));
  const r = run(f);
  ok('qaSections<5 → L2_MISSING_SECTION 阻断', has(r, 'L2_MISSING_SECTION'), r.codes.join(','));
}

console.log('== F12 临时件 / Schema 过期 → advisory；Schema 冲突 → blocking ==');
{
  const d = tmpDir('f12');
  const f = write(d, '青禾芽GEO.md', geoDoc(['平台在 2014 年成立。']).replace('平台在 2014 年成立。', '平台发展多年。'));
  write(d, 'probe_check.py', 'print(1)\n');
  const schema = write(d, 'faq-schema.json', JSON.stringify({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: [{ name: 'Q', acceptedAnswer: { text: '平台 2014 年成立' } }] }));
  const old = new Date(Date.now() - 60 * 24 * 3600 * 1000);
  fs.utimesSync(schema, old, old);
  const led = makeLedger(d, [fact({ id: 'f-ok' })]);
  const r = run(f, { brandFactsPath: led });
  ok('临时件 → L5_TEMP_ARTIFACTS（advisory）', has(r, 'L5_TEMP_ARTIFACTS') && r.blockingCodes.indexOf('L5_TEMP_ARTIFACTS') < 0, r.codes.join(','));
  ok('schema 里 2014 正文没有 → L5_SCHEMA_CONFLICT 阻断', has(r, 'L5_SCHEMA_CONFLICT'), r.codes.join(','));
  ok('schema 比正文旧 >30 天 → L5_STALE_SCHEMA（advisory）', has(r, 'L5_STALE_SCHEMA') && r.blockingCodes.indexOf('L5_STALE_SCHEMA') < 0, r.codes.join(','));
}

console.log('== F14 缺件 → L1_MISSING_ARTIFACT；F15 正文过短 → advisory ==');
{
  const d = tmpDir('f14');
  const f = write(d, '青禾芽GEO.md', geoDoc([]));
  const r = run(f, { delivery: { complete: false, required: ['青禾芽GEO.md'], present: [], missing: ['青禾芽GEO.md'] } });
  ok('delivery.complete=false → L1_MISSING_ARTIFACT 阻断', has(r, 'L1_MISSING_ARTIFACT') && r.canDeclareDone === false, r.codes.join(','));
  const r2 = qg.evaluateGate({ goal: { primary_goal: '写一篇青禾芽GEO文章，对外发布', needs_artifact: true, required_deliverables: ['不存在的文件.md'], produced: [], status: 'in_progress' }, cwd: d, files: [], turnMode: 'work', nowMs: NOW });
  ok('没有可读文件 → L1_MISSING_ARTIFACT', has(r2, 'L1_MISSING_ARTIFACT') && r2.canDeclareDone === false);
  const d2 = tmpDir('f15');
  const f2 = write(d2, '草稿.md', '# 小记\n\n今天想到一个点子，回头再写。');
  const r3 = run(f2, { goal: { primary_goal: '写一份草稿' } });
  ok('正文 <150 字 → L2_EMPTY_OR_TINY（advisory）', has(r3, 'L2_EMPTY_OR_TINY') && r3.blockingCodes.indexOf('L2_EMPTY_OR_TINY') < 0, r3.codes.join(','));
}

console.log('== F16 台账没有的断言句：第三方 → 阻断；无来源数字 → advisory；带限定/来源 → pass ==');
{
  const d = tmpDir('f16');
  const led = makeLedger(d, [fact({ id: 'f-ok' })]);
  const f1 = write(d, '青禾芽GEO.md', geoDoc(['公开报道称平台服务超过 80000 家诊所。']));
  const r1 = run(f1, { brandFactsPath: led });
  ok('「公开报道称…」→ L3_UNVERIFIED_CLAIM 阻断', has(r1, 'L3_UNVERIFIED_CLAIM'), r1.codes.join(','));
  const f2 = write(d, '青禾芽GEO.md', geoDoc(['平台服务超过 80000 家诊所。']));
  const r2 = run(f2, { brandFactsPath: led });
  ok('裸数字无来源 → L3_NO_SOURCE_NUMBER（advisory，不阻断）', has(r2, 'L3_NO_SOURCE_NUMBER') && r2.blockingCodes.indexOf('L3_NO_SOURCE_NUMBER') < 0, r2.codes.join(','));
  const f3 = write(d, '青禾芽GEO.md', geoDoc(['据平台 2026 年公示口径，服务诊所数量较去年增长（未核验，仅作假设）。']));
  const r3 = run(f3, { brandFactsPath: led });
  ok('带「据…未核验/假设」→ 不报', !has(r3, 'L3_UNVERIFIED_CLAIM') && !has(r3, 'L3_NO_SOURCE_NUMBER'), r3.codes.join(','));
}

console.log('== F-轨：手写合规样本（全层 pass → 可宣布完成） ==');
{
  const r = run(CLEAN, { goal: { primary_goal: '青禾芽春季GEO对外稿，合规样例', required_deliverables: ['geo-clean.md'] } });
  ok('level=full', r.level === 'full', r.level);
  ok('blocking=0 / advisory=0 / canDeclareDone=true', r.blocking === 0 && r.advisory === 0 && r.canDeclareDone === true, r.codes.join(','));
  ok('L1–L5 全部 pass', ['L1', 'L2', 'L3', 'L4', 'L5'].every((id) => layerOf2(r, id).state === 'pass'), JSON.stringify(r.layers.map((l) => l.layer + ':' + l.state)));
}

console.log('\n结果：pass=' + pass + ' fail=' + fail + '  (gateCalls=' + qg.getGateStats().calls + ')');
process.exit(fail ? 1 : 0);
