// _n51_ow_unit.js —— new51 同名旧稿覆盖保护 单测（纯函数 + 临时工作区文件操作）
const fs = require('fs');
const path = require('path');
const os = require('os');
const SRC = path.join(__dirname, '..', 'src', 'main');
const ow = require(path.join(SRC, 'overwriteGuard.js'));
let pass = 0, fail = 0;
const ok = (c, n) => { if (c) { pass++; console.log('  ✓ ' + n); } else { fail++; console.log('  ✗ ' + n); } };
const TMP = path.join(os.tmpdir(), 'n51_ow_' + Date.now());
const WS = path.join(TMP, 'ws');
const STORE = path.join(TMP, 'store');
fs.mkdirSync(path.join(WS, '2026-12-17-春季活动方案'), { recursive: true });
fs.mkdirSync(STORE, { recursive: true });

console.log('== 授权判定 ==');
for (const [t, want] of [
  ['把 春季活动方案.md 覆盖掉，重写一版', true],
  ['直接改原文件', true],
  ['覆盖原稿，别的不动', true],
  ['按门禁意见改一下', true],
  ['别覆盖原文件', false],
  ['不要覆盖旧稿，另存一份', false],
  ['写一份春季活动方案.md', false],
  ['帮我想想春季活动怎么做，预算 5 万。', false],
  ['第二套不错，但预算太高了，压到 2 万还能做吗？', false],
  ['', false],
]) ok(ow.isOverwriteAuthorized(t) === want, want + ' ← 「' + t + '」');

console.log('== 版本名顺延 ==');
{
  const dir = path.join(WS, 'ver');
  fs.mkdirSync(dir, { recursive: true });
  const x1 = path.join(dir, '方案.md'); fs.writeFileSync(x1, 'v1');
  ok(ow.nextVersionName(x1, '方案.md') === '方案V2.md', 'X.md → XV2.md');
  fs.writeFileSync(path.join(dir, '方案V2.md'), 'v2');
  ok(ow.nextVersionName(x1, '方案.md') === '方案V3.md', 'V2 已存在 → XV3.md');
  const x2 = path.join(dir, '报告V2b.docx');
  fs.writeFileSync(x2, 'b');
  ok(ow.nextVersionName(x2, '报告V2b.docx') === '报告V2.docx', '带 V2b 尾巴先剥再排（报告V2b → 报告V2）');
}

console.log('== plan：同名旧稿 → 改道 V2 ==');
const OLD = '旧稿：88,400 元满 3000 减 300 总案';
const P = path.join(WS, '2026-12-17-春季活动方案', '春季活动方案.md');
fs.writeFileSync(P, OLD, 'utf8');
{
  const goal = { required_deliverables: ['春季活动方案.md'], produced: [], needs_artifact: true, preTurnPresent: [] };
  const r = ow.plan({ goal, userText: '帮我写一份春季活动方案.md', cwd: WS, storeDir: path.join(STORE, 'a') });
  ok(r.protect.length === 1 && r.protect[0].name === '春季活动方案.md', '必交名命中旧稿 → 进 protect');
  ok(r.protect[0].v2Name === '春季活动方案V2.md', '新稿名 = 春季活动方案V2.md');
  ok(!r.authorized, 'authorized=false');
  ok(!!r.snap.index[P], '开轮前快照已收录旧稿');
  const blk = ow.buildGuardBlock(r, { redirected: true });
  ok(/不许改写、不许覆盖/.test(blk) && /春季活动方案V2\.md/.test(blk) && /改道|登记成这个名字/.test(blk), '硬约束块：禁覆盖 + 写 V2 + 已登记');
  ok(/备份/.test(blk), '硬约束块：说明已备份');

  // 场景 A：模型听了话 → 只写 V2，旧稿未动
  fs.writeFileSync(path.join(WS, '2026-12-17-春季活动方案', '春季活动方案V2.md'), '新稿A', 'utf8');
  let e = ow.enforce({ goal, userText: '帮我写一份春季活动方案.md', cwd: WS, snap: r.snap, protect: r.protect });
  ok(e.restored.length === 0 && fs.readFileSync(P, 'utf8') === OLD, '听话：无恢复、旧稿原样');
  ok(fs.readFileSync(path.join(WS, '2026-12-17-春季活动方案', '春季活动方案V2.md'), 'utf8') === '新稿A', '听话：V2 是新内容');

  // 场景 B：模型硬覆盖旧稿（新内容写进原名）
  fs.writeFileSync(P, '新稿B-被硬覆盖', 'utf8');
  e = ow.enforce({ goal, userText: '帮我写一份春季活动方案.md', cwd: WS, snap: r.snap, protect: r.protect });
  ok(e.restored.length === 1 && e.restored[0].name === '春季活动方案.md', '硬覆盖：检出 1 个未授权覆盖');
  ok(fs.readFileSync(P, 'utf8') === OLD, '硬覆盖：旧稿已恢复原样');
  ok(e.restored[0].v2Name === '春季活动方案V3.md' && fs.readFileSync(e.restored[0].v2Path, 'utf8') === '新稿B-被硬覆盖', '硬覆盖：新内容另存（V2 已占用 → 顺延 V3，没丢）');
  ok(/被改写，已按覆盖保护恢复原稿/.test(ow.describeEnforce(e)) && /V3/.test(ow.describeEnforce(e)), 'notice 文案点明恢复 + 另存名');
}

console.log('== 场景 C：旧稿是本任务自己上一轮的产出（继续改）→ 授权覆盖，只留备份 ==');
{
  const r = ow.plan({ goal: { required_deliverables: ['春季活动方案.md'], produced: [P], needs_artifact: true }, userText: '把预算改成 3 万，重写', cwd: WS, storeDir: path.join(STORE, 'c') });
  ok(r.protect.length === 0, 'own produced 文件不进 protect（允许继续改）');
  fs.writeFileSync(P, '第三版', 'utf8');
  const e = ow.enforce({ goal: { produced: [P] }, userText: '把预算改成 3 万，重写', cwd: WS, snap: r.snap, protect: r.protect });
  ok(e.restored.length === 0 && e.authorized.length === 1, '授权覆盖：不恢复，记 authorized');
  ok(fs.existsSync(e.authorized[0].backup), '授权覆盖：备份 blob 存在（可恢复）');
  fs.writeFileSync(P, OLD, 'utf8');
}

console.log('== 场景 D：用户明确说「覆盖原文件」→ 授权 ==');
{
  const r = ow.plan({ goal: { required_deliverables: ['春季活动方案.md'], produced: [], needs_artifact: true }, userText: '覆盖原文件 春季活动方案.md，重写一版', cwd: WS, storeDir: path.join(STORE, 'd') });
  ok(r.protect.length === 0 && r.authorized === true, '明确授权 → 不改道');
  fs.writeFileSync(P, '授权覆盖后的新内容', 'utf8');
  const e = ow.enforce({ goal: {}, userText: '覆盖原文件 春季活动方案.md，重写一版', cwd: WS, snap: r.snap, protect: r.protect });
  ok(e.restored.length === 0 && e.authorized.length === 1 && fs.readFileSync(P, 'utf8') === '授权覆盖后的新内容', '授权覆盖：保留新内容 + 备份');
  fs.writeFileSync(P, OLD, 'utf8');
}

console.log('== 场景 E：必交清单为空、用户也没点名（D3-1 那种）→ 快照仍生效，硬覆盖也能救回 ==');
{
  const goal = { required_deliverables: [], produced: [], needs_artifact: true };
  const r = ow.plan({ goal, userText: '帮我想想春季活动怎么做，预算 5 万。', cwd: WS, storeDir: path.join(STORE, 'e') });
  ok(r.protect.length === 0, '没点名 → 不改道');
  fs.writeFileSync(P, '擅自覆盖', 'utf8');
  const e = ow.enforce({ goal, userText: '帮我想想春季活动怎么做，预算 5 万。', cwd: WS, snap: r.snap, protect: r.protect });
  ok(e.restored.length === 1 && fs.readFileSync(P, 'utf8') === OLD, '未授权硬覆盖：快照兜底恢复');
  const v2s = fs.readdirSync(path.dirname(P)).filter((n) => /V\d/.test(n));
  ok(v2s.length >= 1, '新内容另存成 V2（' + v2s.join(',') + '）');
  fs.writeFileSync(P, OLD, 'utf8');
}

console.log('== 场景 F：同名新稿落在别的目录（遮蔽）→ 提示、不算覆盖 ==');
{
  const r = ow.plan({ goal: { required_deliverables: ['春季活动方案.md'], produced: [] }, userText: '写 春季活动方案.md', cwd: WS, storeDir: path.join(STORE, 'f') });
  fs.mkdirSync(path.join(WS, '2026-12-18-春季活动方案2'), { recursive: true });
  fs.writeFileSync(path.join(WS, '2026-12-18-春季活动方案2', '春季活动方案.md'), 'x', 'utf8');
  const e = ow.enforce({ goal: {}, userText: '写 春季活动方案.md', cwd: WS, snap: r.snap, protect: r.protect });
  ok(e.restored.length === 0 && e.shadow.length === 1, '别处同名新稿 → shadow 1 条、不动旧稿');
}

console.log('== 快照边界：大文件/非文档不收录 ==');
{
  const big = path.join(WS, 'huge.md'); fs.writeFileSync(big, Buffer.alloc(4 * 1024 * 1024));
  const img = path.join(WS, 'a.png'); fs.writeFileSync(img, 'x');
  fs.mkdirSync(path.join(WS, 'node_modules'), { recursive: true });
  fs.writeFileSync(path.join(WS, 'node_modules', 'x.md'), 'x');
  const snap = ow.snapshotWorkspace(WS, path.join(STORE, 'g'));
  ok(!snap.index[big], '>3MB 不入快照');
  ok(!snap.index[img], '非文档不入快照');
  ok(!Object.keys(snap.index).some((k) => k.includes('node_modules')), 'node_modules 跳过');
  ok(snap.count > 0, '文档在快照里（' + snap.count + ' 个）');
}

console.log('== 场景 G：保管目录清理（new51d 修：旧实现按 ^\\d{4}-… 过滤 ⇒ 永远匹配不上 ⇒ 从不清理）==');
{
  const root = path.join(TMP, 'guardroot');
  fs.mkdirSync(root, { recursive: true });
  const mk = (n) => { const d = path.join(root, n); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'x'), 'x'); return d; };
  // 调用处真实命名：<sanitizedKey>-<ISO>
  for (let i = 0; i < 10; i += 1) mk('chat_n52_w1-2026-12-17T05-12-' + String(i).padStart(2, '0') + '-000Z');
  mk('chat_n52_w1-2026-12-17T05-13-00-000Z'); // 当前这一轮（最新）
  for (let i = 0; i < 3; i += 1) mk('chat_other_s2-2026-12-17T05-00-0' + i + '-000Z');
  const cur = path.join(root, 'chat_n52_w1-2026-12-17T05-13-00-000Z');
  const rmN = ow.pruneOld(cur, 4);
  const left = fs.readdirSync(root).filter((n) => n.startsWith('chat_n52_w1-')).sort();
  ok(rmN === 7, '同 key 旧目录删 7 个（11 → 4），实际 rm=' + rmN);
  ok(left.length === 4 && left.includes(path.basename(cur)), '当前目录保留、只留最近 4 个：' + left.map((x) => x.slice(-20)).join(' '));
  ok(fs.readdirSync(root).filter((n) => n.startsWith('chat_other_s2-')).length === 3, '别的会话目录一个不动（不共用配额）');
  ok(ow.pruneOld(path.join(root, '不是本模块建的'), 1) === 0, '非 <key>-<ISO> 目录名不清理');
  // 全局上限：每个会话都新 key（sid 带时间戳）⇒ 每 key 只留 8 个也管不住总量（实测 100MB）
  const g2 = path.join(TMP, 'guardroot2');
  fs.mkdirSync(g2, { recursive: true });
  for (let i = 0; i < 30; i += 1) {
    const nm = 'chat_s' + i + '-2026-12-17T05-' + String(i).padStart(2, '0') + '-00-000Z';
    fs.mkdirSync(path.join(g2, nm), { recursive: true });
  }
  const cur2 = path.join(g2, 'chat_cur-2026-12-17T06-00-00-000Z');
  fs.mkdirSync(cur2, { recursive: true });
  const rm2 = ow.pruneOld(cur2, 8, 10);
  const left2 = fs.readdirSync(g2);
  ok(rm2 === 21 && left2.length === 10 && left2.includes('chat_cur-2026-12-17T06-00-00-000Z'), '全局上限 10：31 → 10，当前目录保留（rm=' + rm2 + '）');
}

console.log('== 场景 H：goal 标题清洗（OW-A 实机暴露的「，加一节…」）==');
{
  const E = require(path.join(SRC, 'agentEngineDsh.js'));
  ok(E.extractGoalFromText('把 OW测试方案.md 重写一份，加一节「预算明细」（预算 2 万，包含券和物料两行）。').title === '预算明细', '祈使句从句尾巴 → 预算明细');
  ok(E.extractGoalFromText('把 春季活动方案.md 覆盖掉，重写一版').title === '春季活动方案', '「重写一版」无信息量 → 退用文件名主体');
  ok(E.extractGoalFromText('帮我分析最近一个月的客服问题记录，输出一份给需求方看的报告。').title === '客服问题记录分析报告', 'P1-3 口径不回退（客服问题记录分析报告）');
}

console.log('TOTAL pass=' + pass + ' fail=' + fail);
try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
process.exit(fail ? 1 : 0);
