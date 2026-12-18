'use strict';
/**
 * _n51e_stage_unit.js —— new51e 四阶段预算单元测试（纯函数 + 引擎接线静态断言）
 * 判据先冻结：改代码前写好（本文件即判据）；运行：node _n51e_stage_unit.js
 */
const path = require('path');
const fs = require('fs');
const MAIN = path.join(__dirname, '..', 'src', 'main');
const SB = require(path.join(MAIN, 'stageBudget.js'));
const DSG = require(path.join(MAIN, 'deliveryStateGate.js'));
const ENGINE = fs.readFileSync(path.join(MAIN, 'agentEngineDsh.js'), 'utf8');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name + (extra ? ' :: ' + extra : '')); }
}
function eq(name, a, b) { ok(name, JSON.stringify(a) === JSON.stringify(b), 'got=' + JSON.stringify(a) + ' want=' + JSON.stringify(b)); }

const RD = (n) => ({ name: n || 'file_read', args: '{}' });
const WR = (n) => ({ name: n || 'file_write', args: '{"path":"a.md"}' });
const CK = (n) => ({ name: n || 'browser_verify', args: '{"url":"http://x"}' });

console.log('== A 分类 ==');
eq('A1 file_read → read', SB.classifyCall('file_read', '{}'), 'read');
eq('A2 web-fetch → read', SB.classifyCall('web-fetch', '{"query":"x"}'), 'read');
eq('A3 file_write → active', SB.classifyCall('file_write', '{}'), 'active');
eq('A4 pwsh (无测试词) → active', SB.classifyCall('pwsh', '{"command":"ls"}'), 'active');
eq('A5 pwsh (npm test) → check', SB.classifyCall('pwsh', '{"command":"npm test"}'), 'check');
eq('A6 browser_verify → check', SB.classifyCall('browser_verify', '{}'), 'check');
eq('A7 mcp__douya-skills__browser_verify → check', SB.classifyCall('mcp__douya-skills__browser_verify', '{}'), 'check');
eq('A8 read_image → check', SB.classifyCall('read_image', '{}'), 'check');
eq('A9 image_generate → active', SB.classifyCall('image_generate', '{}'), 'active');
eq('A10 apply_patch → active', SB.classifyCall('apply_patch', '{}'), 'active');
eq('A11 未知工具 → read（判不准留原阶段）', SB.classifyCall('whatever_tool', '{}'), 'read');

console.log('== B 数值契约（toolPause=100） ==');
{
  const sb = SB.createStageBudget({ execLimits: { toolPause: 100, minPause: 15 } });
  eq('B1 caps', sb.caps, { S1: 12, S2: 55, S3: 25, S4: 15 });
  eq('B2 netCap = 85', sb.netCap, 85);
  eq('B3 reserveCalls = 15', sb.reserveCalls, 15);
  eq('B4 初始 stage S1', sb.snapshot().stage, 'S1');
  eq('B5 label S1', sb.snapshot().label, '阶段 1/4 · 需求理解');
  ok('B6 label S2', SB.STAGE_LABELS.S2 === '阶段 2/4 · 方案与执行');
  ok('B7 label S3', SB.STAGE_LABELS.S3 === '阶段 3/4 · 检查与修改');
  ok('B8 label S4', SB.STAGE_LABELS.S4 === '阶段 4/4 · 最终交付');
}

console.log('== C 迁移规则 ==');
{
  const sb = SB.createStageBudget({ execLimits: { toolPause: 100 } });
  sb.onToolCall(RD()); eq('C1 只读留在 S1', sb.snapshot().stage, 'S1');
  let r = sb.onToolCall(WR()); eq('C2 首个写入 → S2', sb.snapshot().stage, 'S2'); eq('C2b stageChanged', r.stageChanged, 'S2');
  r = sb.onToolCall(CK()); eq('C3 S2 里首个检查 → S3', sb.snapshot().stage, 'S3'); eq('C3b changed', r.stageChanged, 'S3');
  r = sb.onToolCall(RD()); eq('C4 S3 里普通读取不迁移', sb.snapshot().stage, 'S3');
  sb.markWriteOk();
  r = sb.onToolCall(CK()); eq('C5 写成功后先做检查 → 仍 S3（修改轮）', sb.snapshot().stage, 'S3');
  sb.markWriteOk();
  r = sb.onToolCall(RD()); eq('C6 写成功后的下一次非检查调用 → S4', sb.snapshot().stage, 'S4');
  eq('C6b changed', r.stageChanged, 'S4');
  const sb2 = SB.createStageBudget({ execLimits: { toolPause: 100 } });
  sb2.onToolCall(CK()); eq('C7 S1 直接检查 → S3', sb2.snapshot().stage, 'S3');
  const sb3 = SB.createStageBudget({ execLimits: { toolPause: 100 } });
  sb3.markWriteOk(); sb3.onToolCall(RD()); eq('C8 非 S3 时写成功不迁移', sb3.snapshot().stage, 'S1');
}

console.log('== D S1 软上限（只提醒不停） ==');
{
  const sb = SB.createStageBudget({ execLimits: { toolPause: 100 } });
  let notices = [];
  for (let i = 0; i < 12; i++) { const r = sb.onToolCall(RD('file_read')); notices = notices.concat(r.notices || []); ok('D-loop no stop @' + (i + 1), !r.stop); if (r.stop) break; }
  eq('D1 S1 用 12 次', sb.snapshot().used.S1, 12);
  ok('D2 S1 到软上限出提醒', notices.length === 1 && /需求理解/.test(notices[0]), JSON.stringify(notices));
  ok('D2b 提醒含「阶段」', notices.length === 1 && /进入方案/.test(notices[0]));
  ok('D3 提醒只有一次', sb.onToolCall(RD()).notices.length === 0);
  eq('D4 S1 超额被记录', sb.snapshot().over.S1, true);
  eq('D5 仍不停止', sb.snapshot().stopped, null);
}

console.log('== E S2 过度研究受约束（软上限 55，借调至净额 85） ==');
{
  const sb = SB.createStageBudget({ execLimits: { toolPause: 100 } });
  sb.onToolCall(WR()); // → S2
  let notices = [], stop = null;
  for (let i = 0; i < 200 && !stop; i++) {
    const r = sb.onToolCall(WR('file_write'));
    notices = notices.concat(r.notices || []);
    if (r.stop) { stop = r.stop; break; }
  }
  eq('E1 S2 净额用尽 → stop', stop && stop.reason, 'stage_budget');
  eq('E2 停在 S2', stop && stop.stage, 'S2');
  eq('E3 已用 85（= netCap）', sb.snapshot().used.S2 + sb.snapshot().used.S1, 85);
  eq('E4 预留区 0 次被动用', sb.snapshot().used.S4, 0);
  eq('E5 stop 带预留区证据', stop && stop.reserveCalls, 15);
  ok('E6 S2 软上限提醒出现过', notices.some((x) => /方案与执行/.test(x)), JSON.stringify(notices));
  ok('E7 notice 说清「预留区未动」', /预留/.test(stop.notice), stop.notice);
  ok('E8 label 说清阶段与次数', /S2/.test(stop.label) && /85/.test(stop.label), stop.label);
  ok('E9 stop.stageInfo 有 S1/S2/S3 明细', /S1 需求理解/.test(stop.stageInfo) && /S3 检查与修改/.test(stop.stageInfo), stop.stageInfo);
  const r2 = sb.onToolCall(WR()); ok('E10 停止后不再放行', !!r2.stop);
  eq('E11 停止后计数冻结', sb.snapshot().used.S2, 85);
}

console.log('== F S3 用满净额 → 滚进 S4 预留区 ==');
{
  const sb = SB.createStageBudget({ execLimits: { toolPause: 100 } });
  sb.onToolCall(WR());
  sb.onToolCall(CK());
  let stop = null, notices = [], changed4 = false;
  for (let i = 0; i < 200; i++) {
    const r = sb.onToolCall(CK('browser_verify'));
    notices = notices.concat(r.notices || []);
    if (r.stageChanged === 'S4') changed4 = true;
    if (r.stop) { stop = r.stop; break; }
    if (sb.snapshot().stage === 'S4' && sb.snapshot().used.S4 >= 15) break;
  }
  ok('F1 S3 打满净额后进入 S4', changed4 && sb.snapshot().stage === 'S4', 'stage=' + sb.snapshot().stage);
  eq('F2 没有 stage_budget 停止（交给全局闸）', stop, null);
  eq('F3 S4 用量可到 15', sb.snapshot().used.S4, 15);
  ok('F4 S3 软上限提醒出现', notices.some((x) => /检查与修改/.test(x)), JSON.stringify(notices.slice(0, 2)));
  eq('F5 S3 借调后到净额（84）且标超额', [sb.snapshot().used.S3, sb.snapshot().over.S3], [84, true]);
}

console.log('== G 小闸门（toolPause=20）与配置 ==');
{
  const sb = SB.createStageBudget({ execLimits: { toolPause: 20 } });
  eq('G1 caps pause=20', sb.caps, { S1: 12, S2: 11, S3: 5, S4: 3 });
  eq('G2 netCap', sb.netCap, 17);
  const sb2 = SB.createStageBudget({ execLimits: { toolPause: 3 } });
  eq('G3 pause=3 → reserve 至少 1', sb2.reserveCalls, 1);
  eq('G4 pause=3 → netCap 2', sb2.netCap, 2);
  const sb3 = SB.createStageBudget({ limits: { exec: 40, reserve: 20 }, execLimits: { toolPause: 100 } });
  eq('G5 自定义阈值生效', [sb3.caps.S2, sb3.caps.S4, sb3.netCap], [40, 20, 80]);
  process.env.DOUYA_STAGE_LIMITS = '{"check":10,"reserve":10}';
  const sb4 = SB.createStageBudget({ execLimits: { toolPause: 100 } });
  eq('G6 env 覆盖（check 10 / reserve 10）', [sb4.caps.S3, sb4.caps.S4, sb4.netCap], [10, 10, 90]);
  delete process.env.DOUYA_STAGE_LIMITS;
  const sb5 = SB.createStageBudget({ limits: { enabled: false }, execLimits: { toolPause: 100 } });
  let st5 = null;
  for (let i = 0; i < 200 && !st5; i++) { const r = sb5.onToolCall(WR()); if (r.stop) st5 = r.stop; }
  eq('G7 enabled:false 零影响（不产生 stop）', st5, null);
}

console.log('== H 时间维度预留 ==');
{
  const sb = SB.createStageBudget({ execLimits: { toolPause: 100, minPause: 15 } });
  sb.onToolCall(WR()); sb.onToolCall(CK()); // S3
  sb.tick(Date.now());
  const t = sb.tick(Date.now() - 60000); // 无关，不触发
  ok('H1 早于净时长不停止', !(t && t.stop));
  // 模拟起步 15 分钟前
  const sb2 = SB.createStageBudget({ execLimits: { toolPause: 100, minPause: 15 } });
  sb2.onToolCall(WR()); sb2.onToolCall(CK());
  sb2.state.startedAt = Date.now() - 14 * 60000;
  const r2 = sb2.tick(Date.now());
  eq('H2 S3 净时长用尽 → 进 S4 不停止', [sb2.snapshot().stage, !!(r2 && r2.stop)], ['S4', false]);
  const sb3 = SB.createStageBudget({ execLimits: { toolPause: 100, minPause: 15 } });
  sb3.onToolCall(WR());
  sb3.state.startedAt = Date.now() - 14 * 60000;
  const r3 = sb3.tick(Date.now());
  ok('H3 S2 净时长用尽 → stage_budget', !!r3.stop && r3.stop.reason === 'stage_budget' && r3.stop.via === 'time', JSON.stringify(r3.stop && r3.stop.via));
}

console.log('== I 终态与门禁（测试 5 / 6） ==');
{
  const g = DSG.createTextGate();
  g.onText('前半句'); g.onToolCall();
  g.onText('任务已经全部完成，成品在 index.html。');
  const r = g.take('paused_stage');
  eq('I1 paused_stage 扣留草稿', r.delivered, '');
  ok('I2 扣留内容在 withheld', /全部完成/.test(r.withheld));
  const g2 = DSG.createTextGate(); g2.onText('x'); g2.onToolCall(); g2.onText('y');
  eq('I3 delivered 照常放行', g2.take('delivered').delivered, 'y');
  ok('I4 isPausedState(paused_stage)', DSG.isPausedState('paused_stage') === true);
  ok('I5 isPausedState(delivered) false', DSG.isPausedState('delivered') === false);
  const stmt = DSG.buildPausedStatement({ label: '执行暂停：S2 方案与执行 阶段预算到线', reason: 'stage_budget', receipts: [], tools: 85, overrun: 0, withheldChars: 12, diskScanned: true, diskFiles: [], stageInfo: 'S1 需求理解 5 次 / S2 方案与执行 80 次 / S3 检查与修改 0 次；S1–S3 净额上限 85 次已用尽，最终交付预留区 15 次未被动用（阶段预算到线）' });
  ok('I6 说明含阶段预算行', /- 阶段预算：/.test(stmt) && /预留区 15 次未被动用/.test(stmt), stmt.slice(0, 400));
  ok('I7 说明仍是「已暂停（未完成）」', /⏸ 本轮已暂停（未完成）/.test(stmt));
  ok('I8 说明说清扣留字数', /12 字/.test(stmt));
  const noStage = DSG.buildPausedStatement({ label: 'x', reason: 'tool_budget', receipts: [], tools: 3 });
  ok('I9 无 stageInfo 时不出现阶段预算行', !/阶段预算：/.test(noStage));
}

console.log('== J 引擎接线静态断言 ==');
ok('J1 require stageBudget', /require\('\.\/stageBudget'\)\.createStageBudget/.test(ENGINE));
ok('J2 paused_stage 终态存在', /pausedState = stageStop \? 'paused_stage' : 'paused_budget'/.test(ENGINE));
ok('J3 take(pausedState) 走扣留', /textGate\.take\(pausedState\)/.test(ENGINE));
ok('J4 stageFeed 发 running 阶段帧', /type: 'phase', phase: 'running', label: stageB\.snapshot\(\)\.label/.test(ENGINE));
ok('J5 writeOk 触发 markWriteOk', /stageB\.markWriteOk\(\)/.test(ENGINE));
ok('J6 delivered 调 finishDelivered（非 chat）', /if \(stageB && !isChatTurn\) stageB\.finishDelivered\(\)/.test(ENGINE));
ok('J7 execution 带 stage_at_stop', /stage_at_stop: stageSnap\.stage/.test(ENGINE));
ok('J8 execution 带 stage_usage', /stage_usage: \{ S1: stageSnap\.used\.S1/.test(ENGINE));
ok('J9 goal.stageUsage 记录', /goal\.stageUsage = \{ stage: stageSnap\.stage, used: stageSnap\.used/.test(ENGINE));
ok('J10 门禁 stageInfo 入参', /stageInfo: \(stageStop && budgetStop\.stageInfo\)/.test(ENGINE));
ok('J11 chat 轮 stage=null', /if \(!stageB \|\| isChatTurn\) return null/.test(ENGINE));
ok('J12 定时器也喂 stage.tick', /stageFeed\(stageB\.tick\(Date\.now\(\)\)\)/.test(ENGINE));
ok('J13 未改 drain 行为（仍原样 drain）', /textGate\.drain\(\)/.test(ENGINE) && !/take\('paused_budget'\)/.test(ENGINE));

console.log('\n[RESULT] pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);
