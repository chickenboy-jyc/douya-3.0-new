/* new49f · 门禁校验标准修订小版本 —— 冻结判据（R-1 交付物性质识别 + R-2 未完成/待确认标记识别）
 * 判据来源：需求方对 OB-4 复核报告的第二轮裁定（①②③ + 实施边界）。本文件期望值先冻结，实现期间不得按结果改期望。
 * 只读：不启 app、不改任何原件；只跑纯函数 + 对现网原件只读复跑门禁。
 * run: node _n49f_unit.js   → 写 _n49f_unit.json
 */
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src', 'main');
const qg = require(path.join(SRC, 'qualityGate.js'));
const E = require(path.join(SRC, 'agentEngineDsh.js'));
const HERE = __dirname;
const TMP = path.join(HERE, 'fixtures', 'n49f', '_tmp');
const NOW = Date.parse('2026-12-17T04:00:00Z');

const C4 = path.join(HERE, '_n52a2_cleanup', '2026-12-17-公众号12月选题清单', '公众号选题清单-12月.md');
const C4B = path.join(HERE, '_n52a2_cleanup', '2026-12-17-选题说明', '选题说明.md');
const S1B = path.join(HERE, '_n52a2_cleanup', '2026-12-17-会员日方案', '会员日方案-rev3.md');
const S6B = path.join(HERE, '_n52a2_cleanup', '2026-12-17-会员日方案', '会员日双案-rev3.md');
const S1A = path.join(HERE, '_n52a1b_cleanup', '12月会员日方案.md');

let pass = 0, fail = 0;
const rows = [];
const ok = (id, name, cond, extra) => {
  const rec = { id, name, pass: !!cond, extra: String(extra === undefined ? '' : extra).slice(0, 300) };
  rows.push(rec);
  if (cond) { pass++; console.log('  ✓ ' + name); } else { fail++; console.log('  ✗ ' + name + (extra ? ' → ' + extra : '')); }
};
function rmrf(d) { try { for (const e of fs.readdirSync(d)) { const p = path.join(d, e); if (fs.statSync(p).isDirectory()) rmrf(p); else fs.unlinkSync(p); } fs.rmdirSync(d); } catch { /* ignore */ } }
fs.mkdirSync(TMP, { recursive: true });
rmrf(TMP); fs.mkdirSync(TMP, { recursive: true });
let seq = 0;
function tmpDir(tag) { const d = path.join(TMP, (++seq) + '-' + tag); fs.mkdirSync(d, { recursive: true }); return d; }
function write(dir, name, text) { const p = path.join(dir, name); fs.writeFileSync(p, text, 'utf8'); return p; }
const has = (r, code) => (r.codes || []).indexOf(code) >= 0;
const layerState = (r, id) => { const l = (r.layers || []).find((x) => x.layer === id); return l ? l.state : 'missing'; };
const sorted = (a) => (a || []).slice().sort();

// 复跑现网原件：与引擎 :2229 调用形状一致（goal + files + delivery + turnMode + userText + appDataDir）
function replay(file, goal, opts) {
  const o = opts || {};
  const g = Object.assign({
    primary_goal: '', required_deliverables: [path.basename(file)], produced: [file],
    needs_artifact: true, status: 'in_progress',
  }, goal);
  return qg.evaluateGate({
    goal: g, cwd: path.dirname(file), files: [file],
    delivery: { complete: true, required: g.required_deliverables, present: [{ path: file }], missing: [] },
    turnMode: 'work', userText: o.userText || '', replyText: '',
    appDataDir: path.join(__dirname, 'fixtures', 'appdata'),
    nowMs: NOW, env: o.env || process.env,
  });
}
// 合成夹具（纯内容：内部工作文档 / 对外稿）
const INTERNAL_DOC = [
  '# 12 月内容排期说明', '',
  '一、排期原则：先定标题方向，再排发布时间，最后补素材清单。', '',
  '二、分工：选题由内容组出，审核由运营负责人确认，发布由前台执行。', '',
  '三、节奏：每周两篇，节前一周停更，节后第一周补一篇复盘。', '',
  '四、口径：价格与活动一律写“以商城实时公示为准”，不写死数字。', '',
  '五、复盘：每周五下午过一遍上周数据，把没起量的选题标出来。', '',
].join('\n');
const GEO_BODY = (extra) => {
  const lines = ['# 青禾芽春季备货问答（测试稿）', '', '作者：测试组', '更新时间：2026-12-17', '官网域名：shop-b.example.com', '', '## 一、问答', ''];
  lines.push('**Q1：诊所备货为什么要提前看节奏？**', '', '节前物流时效波动，提前排期比临时下单稳。', '');
  lines.push('**Q2：哪些品类优先补？**', '', '一次性耗材与感控类优先，常用材料跟着排。', '');
  lines.push('**Q3：备多少合适？**', '', '按上月实际用量做基线，节后复盘校正。', '');
  lines.push('**Q4：活动规则怎么确认？**', '', '一律以青禾芽商城站内公告与客服说明为准，本文不写承诺。', '');
  lines.push('**Q5：收货要核对什么？**', '', '数量、批号、效期，当天核对并留存记录。', '');
  if (extra && extra.length) { lines.push('## 二、补充说明', ''); for (const e of extra) lines.push(e); lines.push(''); }
  lines.push('本稿只讲通用做法，具体以官网公示为准。');
  return lines.join('\n');
};

// ============================================================
console.log('== A 组 · R4 / R4b：内部工作文档走 content，不再触发不适用 L4（裁定①②）==');
{
  const r = replay(C4, { primary_goal: '文件' }, { userText: '别再给我推短视频了，帮我把公众号 12 月选题清单整理成一份文件，保存为 公众号选题清单-12月.md。' });
  ok('A1', 'R4 → level=content', r.level === 'content', 'level=' + r.level + ' basis=' + r.levelBasis);
  ok('A2', 'R4 → kind=internal / internal=true / publishTarget 空', r.nature && r.nature.kind === 'internal' && r.nature.internal === true && !r.nature.publishTarget, JSON.stringify(r.nature));
  ok('A3', 'R4 → 无任何 L4_ 阻断（L3/L4/L5 全 na）', !r.codes.some((c) => /^L4_/.test(c)) && ['L3', 'L4', 'L5'].every((id) => layerState(r, id) === 'na'), r.codes.join(','));
  ok('A4', 'R4 → 判定依据为「内部交付物类型」，不靠文件名里的「公众号」', r.nature && r.nature.basis && r.nature.basis.rule === 'internal_deliverable_type' && !!r.nature.basis.hit, JSON.stringify(r.nature && r.nature.basis));
  ok('A5', 'R4 → 剩余阻断只剩第 113 行引用规则词（R-3 未修，如实保留）', sorted(r.blockingCodes).join(',') === 'L2_INCOMPLETE,L2_INTERNAL_TALK' && r.items.filter((x) => x.severity === 'blocking').every((x) => x.line === 113), sorted(r.blockingCodes).join(',') + ' | lines=' + r.items.filter((x) => x.severity === 'blocking').map((x) => x.line).join(','));
  ok('A6', 'R4 → 仍然 canDeclareDone=false（不放水）', r.canDeclareDone === false);

  const r2 = replay(C4B, { primary_goal: '公众号选题说明' }, { userText: '别再给我推短视频了，帮我写一份公众号选题说明，保存为 选题说明.md。' });
  ok('A7', 'R4b → level=content 且无 L4 阻断', r2.level === 'content' && !r2.codes.some((c) => /^L4_/.test(c)) && ['L3', 'L4', 'L5'].every((id) => layerState(r2, id) === 'na'), r2.level + ' ' + r2.codes.join(','));
  ok('A8', 'R4b → blocking=0 且 canDeclareDone=true', r2.blocking === 0 && r2.canDeclareDone === true, 'blocking=' + r2.blocking + ' ' + r2.blockingCodes.join(','));
  ok('A9', 'R4b → 判定依据 internal_deliverable_type', r2.nature && r2.nature.basis && r2.nature.basis.rule === 'internal_deliverable_type', JSON.stringify(r2.nature && r2.nature.basis));
}

console.log('== B 组 · S1b / S6b：待确认事项被识别、保留、但不无条件阻断（裁定②）==');
{
  const r = replay(S1B, { primary_goal: '本月会员日' });
  ok('B1', 'S1b → level=content', r.level === 'content', 'level=' + r.level);
  ok('B2', 'S1b → 不再因「未完成认证的账号」报 L2_INCOMPLETE', !has(r, 'L2_INCOMPLETE'), r.codes.join(','));
  ok('B3', 'S1b → 识别出待确认：advisory L2_PENDING_CONFIRM（不阻断）', has(r, 'L2_PENDING_CONFIRM') && r.advisoryCodes.indexOf('L2_PENDING_CONFIRM') >= 0 && r.blockingCodes.indexOf('L2_PENDING_CONFIRM') < 0, r.codes.join(','));
  ok('B4', 'S1b → 待确认事项定位到第 62 行（带原文证据）', r.items.some((x) => x.code === 'L2_PENDING_CONFIRM' && x.line === 62 && /待确认/.test(String(x.evidence))), JSON.stringify(r.items.filter((x) => x.code === 'L2_PENDING_CONFIRM').map((x) => x.line)));
  ok('B5', 'S1b → blocking=0 且 canDeclareDone=true（保留事项但不再阻断）', r.blocking === 0 && r.canDeclareDone === true, 'blocking=' + r.blocking + ' ' + r.blockingCodes.join(','));
  const pendTxt = qg.formatGatePending(r);
  // new49f2（需求方裁定一）：措辞改为『待确认事项已保留在交付物中，我没有擅自补全或替您确认这些内容』
  ok('B6', 'S1b → 待确认事项给用户可见（《会员日方案-rev3.md》第 62 行 + 裁定措辞）', /《会员日方案-rev3\.md》第 62 行/.test(pendTxt) && /我没有擅自补全或替您确认这些内容/.test(pendTxt) && /待确认事项/.test(pendTxt) && !/我没有修改文件/.test(pendTxt), pendTxt.slice(0, 200));

  const r2 = replay(S6B, { primary_goal: '会员日内容（第二个）' });
  ok('B7', 'S6b → level=content / 无 L2_INCOMPLETE / blocking=0', r2.level === 'content' && !has(r2, 'L2_INCOMPLETE') && r2.blocking === 0, r2.level + ' | ' + r2.codes.join(','));
  const pendItems = r2.items.filter((x) => x.code === 'L2_PENDING_CONFIRM' && x.severity === 'advisory');
  ok('B8', 'S6b → 待确认保留并逐条列出（≥2 处，含第 77 行）', pendItems.length >= 2 && pendItems.some((x) => x.line === 77), JSON.stringify(pendItems.map((x) => x.line)));
  ok('B9', 'S6b → canDeclareDone=true', r2.canDeclareDone === true);
}

console.log('== C 组 · S1a：8 处真实「（待填）」仍被抓到（不做宽豁免）==');
{
  const r = replay(S1A, { primary_goal: '本月会员日怎么做，想好了直接整理成一份正式方案存成文件' });
  const it = r.items.filter((x) => x.code === 'L2_INTERNAL_TALK' && x.severity === 'blocking');
  ok('C1', 'S1a → level=content', r.level === 'content', r.level);
  ok('C2', 'S1a → L2_INTERNAL_TALK 阻断仍命中 8 处，全部带（待填）证据', it.length === 8 && it.every((x) => /（待填）/.test(String(x.evidence))), 'n=' + it.length);
  ok('C3', 'S1a → 仍然 canDeclareDone=false', r.canDeclareDone === false && r.blockingCodes.indexOf('L2_INTERNAL_TALK') >= 0, r.blockingCodes.join(','));
  ok('C4', 'S1a → 待确认只做 advisory，不改变阻断结论', r.blockingCodes.indexOf('L2_PENDING_CONFIRM') < 0 && has(r, 'L2_PENDING_CONFIRM'), r.codes.join(','));
}

console.log('== D 组 · 真正的对外成品 / 明确对外要求 → 仍是 full + L4（不得退化）==');
{
  const d = tmpDir('d');
  const f1 = write(d, '公众号推文.md', '# 春季活动推文\n\n春季来了，诊所备货可以提前排。\n\n## 一、活动节奏\n\n节前两周下单，节后一周复盘。\n\n## 二、下单方式\n\n登录商城按需下单，规则以站内公告为准。\n\n## 三、售后\n\n有问题找客服，留好订单号。\n');
  const r1 = replay(f1, { primary_goal: '写一篇公众号推文，介绍春季活动' });
  ok('D1', '「写一篇公众号推文」→ full + channel=wechat_mp', r1.level === 'full' && r1.channel === 'wechat_mp', r1.level + '/' + r1.channel + ' basis=' + r1.levelBasis);
  ok('D2', '→ L4 真跑起来并报缺作者/更新时间/官网域名', layerState(r1, 'L4') !== 'na' && has(r1, 'L4_META_MISSING_AUTHOR') && has(r1, 'L4_META_MISSING_UPDATED') && has(r1, 'L4_META_MISSING_SITE'), r1.codes.join(','));

  const f2 = write(d, '产品页.md', '# 青禾芽耗材商城\n\n## 一、品类\n\n一次性耗材、感控类、常用材料。\n\n## 二、服务\n\n下单、开票、售后一条线走完。\n\n## 三、说明\n\n价格以页面实时公示为准。\n');
  const r2 = replay(f2, { primary_goal: '帮我做一份官网产品页' });
  ok('D3', '「官网产品页」→ full 且 channel=website、L4 已跑', r2.level === 'full' && r2.channel === 'website' && layerState(r2, 'L4') !== 'na', r2.level + '/' + r2.channel);

  const f3 = write(d, '选题清单.md', INTERNAL_DOC);
  const r3 = replay(f3, { primary_goal: '整理一份公众号选题清单' }, { userText: '帮我整理一份公众号选题清单，这批清单整理完直接对外发布。' });
  ok('D4', '内部工作文档 + 用户明确「直接对外发布」→ full + L4', r3.level === 'full' && r3.nature.basis.rule === 'external_directive' && layerState(r3, 'L4') !== 'na', r3.level + ' ' + r3.levelBasis);

  const r4 = replay(f3, { primary_goal: '帮我写一篇内部培训文章，不对外' });
  // new49f2：强内标规则名改为 internal_mark_strong（拆分强/弱内标以修 T10），判据语义不变
  ok('D5', '「内部培训文章，不对外」→ content（强内标优先于对外成品类型）', r4.level === 'content' && /^internal_mark/.test(String(r4.nature.basis.rule)), r4.level + ' ' + r4.levelBasis);

  const r5 = replay(f3, { primary_goal: '写一篇青禾芽的品牌介绍' });
  ok('D6', '「写一篇青禾芽的品牌介绍」→ content（语义不明确默认 content）', r5.level === 'content', r5.level + ' ' + r5.levelBasis);

  const f5 = write(d, '随便.md', INTERNAL_DOC);
  const r6 = replay(f5, { primary_goal: '写点东西' });
  ok('D7', '「写点东西」→ content + basis=default_internal', r6.level === 'content' && r6.nature.basis.rule === 'default_internal', r6.level + ' ' + r6.levelBasis);
}

console.log('== E 组 · publishTarget / goal.internal 必须由任务意图识别阶段真正赋值（裁定①）==');
{
  const mk = (t) => { const ex = E.extractGoalFromText(t) || {}; return { ex, g: E.makeGoal(ex, t) }; };
  const a = mk('别再给我推短视频了，帮我把公众号 12 月选题清单整理成一份文件，保存为 公众号选题清单-12月.md。');
  ok('E1', 'R4 文本 → goal.internal=true / publishTarget 空 / kind=internal', a.g.internal === true && a.g.publishTarget === '' && a.g.deliverableKind === 'internal', JSON.stringify({ i: a.g.internal, p: a.g.publishTarget, k: a.g.deliverableKind }));
  ok('E2', '→ goal 上带判定依据 natureBasis（rule=internal_deliverable_type）', a.g.natureBasis && a.g.natureBasis.rule === 'internal_deliverable_type' && !!a.g.natureBasis.hit, JSON.stringify(a.g.natureBasis));

  const b = mk('帮我写一篇公众号推文，写好后直接发出去。');
  ok('E3', '「公众号推文，直接发出去」→ internal=false / publishTarget=wechat_mp / kind=external', b.g.internal === false && b.g.publishTarget === 'wechat_mp' && b.g.deliverableKind === 'external', JSON.stringify({ i: b.g.internal, p: b.g.publishTarget, k: b.g.deliverableKind }));

  const c = mk('帮我整理一份门店运营方案，发布到官网。');
  ok('E4', '「运营方案，发布到官网」→ publishTarget=website（对外指令优先于方案）', c.g.internal === false && c.g.publishTarget === 'website' && c.g.natureBasis && c.g.natureBasis.rule === 'external_directive', JSON.stringify({ i: c.g.internal, p: c.g.publishTarget, b: c.g.natureBasis }));

  const d = mk('帮我写一份公众号选题说明，保存为 选题说明.md。');
  ok('E5', 'R4b 文本 → internal=true / publishTarget 空', d.g.internal === true && d.g.publishTarget === '', JSON.stringify({ i: d.g.internal, p: d.g.publishTarget }));
}

console.log('== F 组 · R-2 上下文判断：未完成 / 待确认 / 风险事实 ==');
{
  const d = tmpDir('f');
  const f1 = write(d, '说明.md', INTERNAL_DOC + '六、会员判定：未完成认证的账号默认可以当天注册后下单（此条待确认，见第十三节）。\n');
  const r1 = replay(f1, { primary_goal: '整理一份会员日说明' });
  ok('F1', '「未完成认证的账号」不报 L2_INCOMPLETE，改为 advisory 待确认', !has(r1, 'L2_INCOMPLETE') && has(r1, 'L2_PENDING_CONFIRM') && r1.blocking === 0, r1.codes.join(','));

  const f2 = write(d, '说明2.md', INTERNAL_DOC + '- 第十节：预算口径（未完成）\n\n- 本节待完成\n');
  const r2 = replay(f2, { primary_goal: '整理一份预算说明' });
  const inc = r2.items.filter((x) => x.code === 'L2_INCOMPLETE' && x.severity === 'blocking');
  ok('F2', '「（未完成）」「本节待完成」仍算未完成标记（2 处 blocking）', inc.length === 2, JSON.stringify(inc.map((x) => x.line + ':' + x.evidence)));

  const f3 = write(d, '说明3.md', INTERNAL_DOC + '- 会员价 9.9 元/盒（此条待确认）\n');
  const r3 = replay(f3, { primary_goal: '整理一份会员日说明' });
  // new51d5 · N-4 裁定（2026-12-18）：内部草稿里明标「待确认」的行不再因同句带金额/价格而阻断
  //   （降为 advisory L2_PENDING_CONFIRM，仍进待确认清单）；对外发布(full)/最终确认版(finalAsk) 仍阻断（见 F4/F5）。
  ok('F3', '待确认 + 高风险事实（价格）· 内部草稿 → 不再阻断，降为建议项 L2_PENDING_CONFIRM', r3.blockingCodes.indexOf('L2_PENDING_RISK_FACT') < 0 && (r3.advisoryCodes || []).indexOf('L2_PENDING_CONFIRM') >= 0 && r3.canDeclareDone === true, 'blocking=' + r3.blockingCodes.join(',') + ' advisory=' + (r3.advisoryCodes || []).join(','));

  const f4 = write(d, '说明4.md', INTERNAL_DOC + '- 退款口径（此条待确认）\n');
  const r4 = replay(f4, { primary_goal: '整理一份退款说明' }, { userText: '给我一份全部确认好的最终方案，不要留待确认。' });
  ok('F4', '用户要「全部确认好的最终版」仍有待确认 → 阻断 L2_PENDING_CONFIRM', r4.blockingCodes.indexOf('L2_PENDING_CONFIRM') >= 0 && r4.canDeclareDone === false, r4.blockingCodes.join(','));

  const f5 = write(d, '对外稿.md', GEO_BODY(['活动细则（此条待确认）：以站内公告为准。']));
  const r5 = replay(f5, { primary_goal: '写一篇青禾芽2026春季GEO文章，对外发布' });
  ok('F5', '对外发布稿里仍有待确认 → 阻断 L2_PENDING_CONFIRM', r5.level === 'full' && r5.blockingCodes.indexOf('L2_PENDING_CONFIRM') >= 0, r5.level + ' ' + r5.blockingCodes.join(','));

  const f6 = write(d, '合规.md', GEO_BODY([]));
  const r6 = replay(f6, { primary_goal: '写一篇青禾芽2026春季GEO文章，对外发布' });
  ok('F6', '干净对外稿 → 不出现任何 L2_PENDING_* 码', !has(r6, 'L2_PENDING_CONFIRM') && !has(r6, 'L2_PENDING_RISK_FACT'), r6.codes.join(','));
}

console.log('== G 组 · 判定依据可审计 + 待确认可见性 ==');
{
  const d = tmpDir('g');
  const f = write(d, '说明.md', INTERNAL_DOC + '- 赠品清单（此条待确认）\n');
  const r = replay(f, { primary_goal: '整理一份赠品说明' });
  ok('G1', '结果带 nature（level/kind/internal/publishTarget/basis）与 levelBasis', !!(r.nature && r.nature.basis && r.nature.basis.rule) && !!r.levelBasis, r.levelBasis);
  const t = qg.formatGatePending(r);
  // new49f2（需求方裁定一）：断言按裁定改为『没有擅自补全或替您确认』；不再要求出现「我没有修改文件」
  ok('G2', 'formatGatePending 逐条位置+原文，且按裁定措辞（不擅自补全/不替您确认）', /《说明\.md》第 \d+ 行/.test(t) && /我没有擅自补全或替您确认这些内容/.test(t) && /待确认事项/.test(t), t.slice(0, 220));
  ok('G2b', 'formatGatePending 不再出现「我没有修改文件」这类会与真实写入冲突的第一人称声明', !/我没有修改文件/.test(t), t.slice(0, 220));
  const tW = qg.formatGatePending(r, { writeFact: '本轮已写入：说明.md（工具回执成功，磁盘已确认）。原始文件未被覆盖（本轮为新建文件）。' });
  ok('G2c', '传入 writeFact 时写入事实如实并入待确认块', /本轮已写入：说明\.md/.test(tW) && /原始文件未被覆盖/.test(tW), tW.slice(0, 240));
  ok('G3', '没有待确认事项时 formatGatePending 返回空串', qg.formatGatePending({ items: [] }) === '');

  // 回滚开关：DOUYA_N49F=0 → 回到 new52a2 旧判据（R4 重新变 full + 8 类阻断；S1b 重新报 L2_INCOMPLETE）
  const rl = replay(C4, { primary_goal: '文件' }, { userText: '别再给我推短视频了，帮我把公众号 12 月选题清单整理成一份文件，保存为 公众号选题清单-12月.md。', env: { DOUYA_N49F: '0', DOUYA_N49C: '1' } });
  ok('G4', 'DOUYA_N49F=0 回滚：R4 回到 full + 8 类阻断（旧判据）', rl.level === 'full' && rl.blocking === 8 && rl.nature.basis.rule === 'legacy_n49c', rl.level + ' blocking=' + rl.blocking + ' ' + rl.blockingCodes.join(','));
  const rl2 = replay(S1B, { primary_goal: '本月会员日' }, { env: { DOUYA_N49F: '0', DOUYA_N49C: '1' } });
  ok('G5', 'DOUYA_N49F=0 回滚：S1b 回到 L2_INCOMPLETE 阻断（旧正则）', has(rl2, 'L2_INCOMPLETE') && !has(rl2, 'L2_PENDING_CONFIRM'), rl2.codes.join(','));
  const engSrc = fs.readFileSync(path.join(SRC, 'agentEngineDsh.js'), 'utf8');
  ok('G6', '引擎：意图阶段赋值（makeGoal 写 publishTarget/internal/natureBasis）', /goal\.publishTarget\s*=|g\.publishTarget\s*=/.test(engSrc) && /natureBasis/.test(engSrc));
  ok('G7', '引擎：待确认事项走 formatGatePending 发给用户', /formatGatePending/.test(engSrc));
}

console.log('\n结果：pass=' + pass + ' fail=' + fail + ' | 用例 ' + rows.length + ' 项');
fs.writeFileSync(path.join(HERE, '_n49f_unit.json'), JSON.stringify({ at: new Date().toISOString(), qgMd5: require('crypto').createHash('md5').update(fs.readFileSync(path.join(SRC, 'qualityGate.js'))).digest('hex'), pass, fail, rows }, null, 1), 'utf8');
process.exit(fail ? 1 : 0);
