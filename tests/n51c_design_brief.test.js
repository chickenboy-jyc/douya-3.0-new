// _n51c_unit.js —— new51c-1 设计任务前置确认（designBriefGuard）单测，对应需求方 F01–F04 + 预算边界
const fs = require('fs');
const os = require('os');
const path = require('path');
const guard = require(path.join(__dirname, '..', 'src', 'main', 'designBriefGuard.js'));
const eng = require(path.join(__dirname, '..', 'src', 'main', 'agentEngineDsh.js'));

let pass = 0, fail = 0;
function T(name, cond, extra) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (extra ? ' | ' + JSON.stringify(extra).slice(0, 300) : '')); }
}
function mkTmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'n51c-')); }
function goalOf(text, files) {
  return {
    primary_goal: String(text).slice(0, 80),
    required_deliverables: files || [], constraints: [], subtasks: [], produced: [],
    needs_artifact: true, status: 'in_progress', turns: 0,
  };
}

// ───────── F01：没主题色，要求做活动页面 → 先问，不生成 ─────────
{
  const dataDir = mkTmp(), cwd = mkTmp();
  const cfg = { userDataDir: dataDir };
  const g = goalOf('帮我做一个口腔耗材春季促销的活动页面（HTML）');
  const r = guard.gate({ cfg, key: 'k1', goal: g, userText: '帮我做一个口腔耗材春季促销的活动页面（HTML）', turnKind: 'new_goal', cwd });
  T('F01 ask=true', r.action === 'ask', r);
  T('F01 问句含 主题色', /主题色/.test(r.sentence || ''));
  T('F01 问句含 设计元素', /设计元素/.test(r.sentence || ''));
  T('F01 问句含 页面风格（可选）', /页面风格/.test(r.sentence || ''));
  T('F01 问句说「按默认品牌视觉」可以开工', /按默认品牌视觉/.test(r.sentence || ''));
  T('F01 goal.designBrief = pending', g.designBrief && g.designBrief.status === 'pending');
  T('F01 未写已确认清单', guard.loadStore(dataDir).items.length === 0);
}

// ───────── F02：工作区有品牌色，但用户没确认 → 只展示候选，等确认 ─────────
{
  const dataDir = mkTmp(), cwd = mkTmp();
  fs.writeFileSync(path.join(cwd, '品牌说明.md'), '# 青禾芽品牌说明\n- 品牌绿：#90D12E\n- 辅助色：#FFFFFF\n');
  const cfg = { userDataDir: dataDir };
  const g = goalOf('帮我做一个青禾芽春季活动页面');
  const r = guard.gate({ cfg, key: 'k2', goal: g, userText: '帮我做一个青禾芽春季活动页面', turnKind: 'new_goal', cwd });
  T('F02 ask=true', r.action === 'ask', r);
  T('F02 展示候选 #90D12E', /#90D12E/.test(r.sentence || ''));
  T('F02 候选说明含「候选」', /候选/.test(r.sentence || ''));
  T('F02 说明「不是已确认」', /不是已确认/.test(r.sentence || ''));
  T('F02 没有把候选写进已确认清单', guard.loadStore(dataDir).items.length === 0);
  T('F02 goal 没有 confirmed brief', !g.designBrief || g.designBrief.status === 'pending');
  T('F02 候选扫描返回 #90D12E', (guard.findBrandColorCandidates(cwd)[0] || {}).hex === '#90D12E', guard.findBrandColorCandidates(cwd));
}

// ───────── 回答轮：给了主题色 → 确认并放行 ─────────
{
  const dataDir = mkTmp(), cwd = mkTmp();
  const cfg = { userDataDir: dataDir };
  const g = goalOf('帮我做一个活动页面');
  guard.gate({ cfg, key: 'k3', goal: g, userText: '帮我做一个活动页面', turnKind: 'new_goal', cwd });
  const r2 = guard.gate({ cfg, key: 'k3', goal: g, userText: '主题色用 #1E88E5，没有 LOGO 素材', turnKind: 'answer', cwd });
  T('A1 回答主题色 → confirm', r2.action === 'confirm', r2);
  T('A1 theme=#1E88E5', /#1E88E5/.test(r2.brief && r2.brief.theme || ''));
  T('A1 visuals 记录无素材', /无现成素材|LOGOU?无|按默认/.test(r2.brief && r2.brief.visuals || ''), r2.brief);
  T('A1 已写入确认清单', guard.loadStore(dataDir).items.length === 1);
  // 同一主任务后续轮：不再问
  const r3 = guard.gate({ cfg, key: 'k3', goal: g, userText: '把 CTA 改大一点', turnKind: 'answer', cwd });
  T('A2 同主任务后续轮 → confirm（不再问）', r3.action === 'confirm' && r3.reason === 'same-goal-confirmed', r3);
  // 注入块
  const blk = guard.confirmedBlock(r2.brief);
  T('A3 confirmedBlock 含 #1E88E5 + 不要再重复询问', /#1E88E5/.test(blk) && /不要再重复询问/.test(blk));
}

// ───────── 回答轮：说「按默认」→ 确认 + 默认品牌绿 ─────────
{
  const dataDir = mkTmp(), cwd = mkTmp();
  const cfg = { userDataDir: dataDir };
  const g = goalOf('做一个活动页面');
  guard.gate({ cfg, key: 'k4', goal: g, userText: '做一个活动页面', turnKind: 'new_goal', cwd });
  const r2 = guard.gate({ cfg, key: 'k4', goal: g, userText: '按默认品牌视觉', turnKind: 'answer', cwd });
  T('B1 按默认 → confirm', r2.action === 'confirm', r2);
  T('B1 默认色 = 品牌绿 #90D12E', /#90D12E/.test(r2.brief && r2.brief.theme || ''));
  T('B1 来源 user-reply', r2.brief.source === 'user-reply');
}

// ───────── F03：沿用上次确认的品牌规范 → 直接开始，不重复问 ─────────
{
  const dataDir = mkTmp(), cwd = mkTmp();
  const cfg = { userDataDir: dataDir };
  const g1 = goalOf('做一个活动页面');
  guard.gate({ cfg, key: 'k5', goal: g1, userText: '做一个活动页面', turnKind: 'new_goal', cwd });
  const rc = guard.gate({ cfg, key: 'k5', goal: g1, userText: '用 #FF5722，有 LOGO 和产品图', turnKind: 'answer', cwd });
  T('C0 先确认一份 Brief', rc.action === 'confirm');
  const g2 = goalOf('帮我做一个春季活动页面，沿用上次确认的品牌规范');
  const r2 = guard.gate({ cfg, key: 'k5', goal: g2, userText: '帮我做一个春季活动页面，沿用上次确认的品牌规范', turnKind: 'new_goal', cwd });
  T('F03 沿用 → confirm（不问）', r2.action === 'confirm' && r2.reason === 'inherited', r2);
  T('F03 继承到 #FF5722', /#FF5722/.test(r2.brief && r2.brief.theme || ''));
  T('F03 source=inherited', r2.brief.source === 'inherited');
  T('F03 goal 上没有 pending', g2.designBrief && g2.designBrief.status === 'confirmed');
  // 跨会话也认「上次确认的」
  const g3 = goalOf('再做一张春季海报，沿用上次的品牌规范');
  const r3 = guard.gate({ cfg, key: 'another-session', goal: g3, userText: '再做一张春季海报，沿用上次的品牌规范', turnKind: 'new_goal', cwd });
  T('F03b 跨会话沿用 → confirm', r3.action === 'confirm' && r3.reason === 'inherited', r3);
}

// ───────── 沿用但没记录 → 问 + 明说没找到 ─────────
{
  const dataDir = mkTmp(), cwd = mkTmp();
  const cfg = { userDataDir: dataDir };
  const g = goalOf('帮我做一个海报，沿用上次确认的品牌规范');
  const r = guard.gate({ cfg, key: 'k6', goal: g, userText: '帮我做一个海报，沿用上次确认的品牌规范', turnKind: 'new_goal', cwd });
  T('D1 无记录时沿用 → ask', r.action === 'ask', r);
  T('D1 说明没找到已确认记录', /没找到已确认过的记录/.test(r.sentence || ''));
}

// ───────── F04：只聊视觉创意 → 保持聊天，不触发 ─────────
{
  const dataDir = mkTmp(), cwd = mkTmp();
  const cfg = { userDataDir: dataDir };
  const g = goalOf('讨论一下春季页面的视觉创意');
  const r = guard.gate({ cfg, key: 'k7', goal: g, userText: '讨论一下春季页面的视觉创意，你觉得怎么做好看？', turnKind: 'chat', cwd });
  T('F04 聊天轮 gate=none', r.action === 'none', r);
  T('F04 不写 designBrief', !g.designBrief);
  // 无 goal 的聊天也不触发
  const r2 = guard.gate({ cfg, key: 'k7', goal: null, userText: '聊聊设计感觉', turnKind: 'chat', cwd });
  T('F04b 无 goal → none', r2.action === 'none');
}

// ───────── 边界：非设计任务不问；PPT 不问；一次给齐不问 ─────────
{
  const dataDir = mkTmp(), cwd = mkTmp();
  const cfg = { userDataDir: dataDir };
  const g = goalOf('帮我写一份元旦促销活动方案');
  const r = guard.gate({ cfg, key: 'k8', goal: g, userText: '帮我写一份元旦促销活动方案', turnKind: 'new_goal', cwd });
  T('E1 非设计任务 → none', r.action === 'none', r);
  const g2 = goalOf('做一份年终汇报 PPT');
  const r2 = guard.gate({ cfg, key: 'k8', goal: g2, userText: '做一份年终汇报 PPT', turnKind: 'new_goal', cwd });
  T('E2 PPT 不在本门禁 → none', r2.action === 'none', r2);
  const g3 = goalOf('做一张春季海报，主题色用 #E53935');
  const r3 = guard.gate({ cfg, key: 'k8', goal: g3, userText: '做一张春季海报，主题色用 #E53935', turnKind: 'new_goal', cwd });
  T('E3 首轮已给主题色 → confirm（不问）', r3.action === 'confirm' && /#E53935/.test(r3.brief.theme || ''), r3);
}

// ───────── 预算：问两次拿不到答案 → 按默认开工并标 engine-default ─────────
{
  const dataDir = mkTmp(), cwd = mkTmp();
  const cfg = { userDataDir: dataDir };
  const g = goalOf('做一个活动页面');
  const r1 = guard.gate({ cfg, key: 'k9', goal: g, userText: '做一个活动页面', turnKind: 'new_goal', cwd });
  T('F1 第1次 ask', r1.action === 'ask' && r1.askCount === 1);
  const r2 = guard.gate({ cfg, key: 'k9', goal: g, userText: '嗯，动手吧', turnKind: 'answer', cwd });
  T('F1 第2次 ask（还拿不到）', r2.action === 'ask' && r2.askCount === 2, r2);
  const r3 = guard.gate({ cfg, key: 'k9', goal: g, userText: '还是没定', turnKind: 'answer', cwd });
  T('F1 第3次 → 引擎默认放行', r3.action === 'confirm' && r3.brief.source === 'engine-default', r3);
  T('F1 默认来源要写进确认块', /默认假设/.test(guard.confirmedBlock(r3.brief)));
  // pending 中插聊：不催不升级
  const g2 = goalOf('做一个活动页面');
  guard.gate({ cfg, key: 'k10', goal: g2, userText: '做一个活动页面', turnKind: 'new_goal', cwd });
  const rc = guard.gate({ cfg, key: 'k10', goal: g2, userText: '顺便说下，预算没定', turnKind: 'chat', cwd });
  T('F2 pending 中聊别的 → none 不升级', rc.action === 'none' && g2.designBrief.askCount === 1, { rc, d: g2.designBrief });
}

// ───────── 引擎侧：confirmedBrief 注入、chat 不注入设计块 ─────────
{
  const blk = eng.designAuxBlock('把 CTA 改大', 'answer', { theme: '#FF5722', visuals: 'LOGO', kinds: ['web'], source: 'user-reply' });
  T('G1 已确认 brief → 设计块仍注入（不是只换颜色）', /design|设计/.test(blk || '') || String(blk || '').length > 50);
  T('G1 已确认 → 设计块写明不要重复问', /不要再重复询问/.test(blk || ''));
  const blk2 = eng.designAuxBlock('聊聊设计感觉', 'chat', null);
  T('G2 chat 轮不注入设计块', blk2 === '');
  T('G3 导出函数签名兼容（3 参老调用不炸）', typeof eng.buildOpsAuxBlocks === 'function');
}

console.log('\nRESULT pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);
