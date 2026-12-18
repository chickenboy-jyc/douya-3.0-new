// _n51c_budget_unit.js —— new51c-2 执行控制（execBudget）单测：F05 视觉轮数 / F06 无进展熔断 / F07 长任务预算
const path = require('path');
const { createExecBudget, viewportOf, sigOf, DEFAULTS } = require(path.join(__dirname, '..', 'src', 'main', 'execBudget.js'));

let pass = 0, fail = 0;
function T(name, cond, extra) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (extra !== undefined ? ' | ' + JSON.stringify(extra).slice(0, 300) : '')); }
}

// 可视检查调用 = 工具名/参数命中 screenshot 类；写类 = edit/write。
const visualShot = (vp) => ({ name: 'pwsh', args: '{"command":"node shot_cdp.mjs --url http://127.0.0.1:8123/page.html --out shots\\\\' + vp + ' --w ' + (vp === 'desktop' ? 1440 : vp === 'tablet' ? 768 : 375) + '"}' });
const readImg = () => ({ name: 'modlens_read_image', args: '{"path":"shots/desk.png"}' });
const writeCall = (n) => ({ name: 'edit', args: '{"file":"活动页.html","old":"x' + n + '","new":"y' + n + '"}' });
const researchCall = (q) => ({ name: 'web_search', args: '{"query":"' + q + '"}' });

// ───────── F05：视觉检查 3 轮 → 自动停止（第 4 轮一出现就停） ─────────
{
  const b = createExecBudget();
  let stop = null; const notices = [];
  const round = (i) => {
    for (const c of [visualShot('desktop'), visualShot('mobile'), visualShot('tablet'), readImg()]) {
      const r = b.onToolCall(c); notices.push(...(r.notices || [])); if (r.stop) return r.stop;
    }
    const r = b.onToolCall(writeCall(i)); notices.push(...(r.notices || [])); if (r.stop) return r.stop;
    return null;
  };
  stop = stop || round(1);
  stop = stop || round(2);
  T('F05 3 轮内不停', !stop);
  T('F05 两轮之后 inVisualRound 已封轮', b.state.visualRounds === 2 && b.state.inVisualRound === false, b.snapshot());
  stop = stop || round(3);
  T('F05 第 3 轮（含修改）也不停', !stop);
  T('F05 此时已做 3 轮视觉检查', b.state.visualRounds === 3, b.snapshot());
  const r = b.onToolCall(visualShot('desktop')); // 第 4 轮
  T('F05 第 4 轮视觉检查 → 停止', !!(r.stop && r.stop.reason === 'visual_rounds'), r);
  T('F05 停止状态条写明 3 轮上限', /3 轮上限/.test((r.stop && r.stop.label) || ''), r.stop);
  T('F05 notice 说未解决先列出、回继续再改', /未解决|回「继续」/.test((r.stop && r.stop.notice) || ''));
}

// ───────── F05b：同一轮内桌面截图 >1 次 → 提醒（不打断） ─────────
{
  const b = createExecBudget();
  b.onToolCall(visualShot('desktop'));
  const r = b.onToolCall(visualShot('desktop'));
  T('F05b 同桌截图第 2 次 → notice 提醒', (r.notices || []).some((n) => /截图已超过 1 次/.test(n)), r.notices);
  T('F05b 不打断', !r.stop);
  T('F05b viewportOf：1440→desktop / 375→mobile / 768→tablet', viewportOf('--w 1440') === 'desktop' && viewportOf('--w 375') === 'mobile' && viewportOf('--w 768') === 'tablet');
}

// ───────── F06：重复截图/滚动、文件没变化 → 无进展熔断 ─────────
{
  const b = createExecBudget();
  let stop = null; const notices = [];
  for (let i = 0; i < 25 && !stop; i++) {
    const r = b.onToolCall({ name: 'pwsh', args: '{"command":"node shot_cdp.mjs --scroll 900 --w 1440 --out shots/d2"}' }); // 同参重复
    notices.push(...(r.notices || []));
    if (r.stop) stop = r.stop;
  }
  T('F06 重复同参截图 → 熔断', !!(stop && stop.reason === 'no_progress'), stop && stop.reason);
  T('F06 熔断发生在 20 次调用内（2 个 10 次窗口）', b.state.tools <= 20, b.state.tools);
  T('F06 先有一次无进展提醒', notices.some((n) => /无进展提醒/.test(n)), notices.length);
  T('F06 状态条写「连续无进展」', /无进展/.test((stop && stop.label) || ''), stop && stop.label);
}

// ───────── F06b：有真实文件变化 → 不算无进展 ─────────
{
  const b = createExecBudget();
  let stop = null;
  for (let i = 0; i < 40 && !stop; i++) {
    const r = b.onToolCall(writeCall(i));
    if (r.stop) stop = r.stop;
    if (i % 3 === 0) b.writeOk({ path: '/tmp/a.html', mtimeMs: 1000 + i, size: 100 + i });
  }
  T('F06b 持续有写入变化 → 40 次也不熔断（除非到预算）', !stop || stop.reason !== 'no_progress', stop && stop.reason);
  T('F06b strikes 归零', b.state.strikes === 0, b.snapshot());
}

// ───────── F06c：写回执成功但文件没变（同 mtime/size）→ 仍算无进展 ─────────
{
  const b = createExecBudget();
  let stop = null;
  for (let i = 0; i < 35 && !stop; i++) {
    const r = b.onToolCall({ name: 'pwsh', args: '{"command":"node shot_cdp.mjs --out same"}' });
    if (r.stop) stop = r.stop;
    b.writeOk({ path: '/tmp/a.html', mtimeMs: 1000, size: 100 }); // 假写：值没变
  }
  T('F06c 文件没真变 → 仍熔断', !!(stop && stop.reason === 'no_progress'), stop && stop.reason);
}

// ───────── F07：长时间竞品研究（查询各不相同、有进展）→ 允许持续，60 提醒 / 100 暂停 ─────────
{
  const b = createExecBudget();
  let stop = null; const notices = [];
  for (let i = 0; i < 130 && !stop; i++) {
    const r = b.onToolCall(researchCall('q' + i + ' 口腔耗材 平台 对比'));
    notices.push(...(r.notices || []));
    if (r.stop) stop = r.stop;
    if (i % 7 === 0) b.writeOk({ path: '/tmp/report.md', mtimeMs: 5000 + i, size: 2000 + i * 10 });
  }
  T('F07 60 次提醒出现过', notices.some((n) => /执行预算提醒/.test(n)), notices.length);
  T('F07 100 次暂停（tool_budget）', !!(stop && stop.reason === 'tool_budget'), stop && stop.reason);
  T('F07 停在 100 次', b.state.tools === 100, b.state.tools);
  T('F07 暂停不是失败：notice 写明不是失败也不是完成', /不是失败/.test((stop && stop.notice) || ''));
  T('F07 停止前没有无进展误杀', b.state.strikes === 0, b.state.strikes);
}

// ───────── 分钟线：10 分钟提醒、15 分钟暂停 ─────────
{
  const b = createExecBudget();
  const t0 = b.state.startedAt;
  b.onToolCall(researchCall('x'));
  const r1 = b.tick(t0 + 10.2 * 60000);
  T('T1 10 分钟 → 阶段摘要提醒', (r1.notices || []).some((n) => /阶段摘要/.test(n)) && !r1.stop, r1);
  const r2 = b.tick(t0 + 15.1 * 60000);
  T('T2 15 分钟 → 暂停等确认（time_budget）', !!(r2.stop && r2.stop.reason === 'time_budget'), r2.stop);
  T('T2 状态条写「等你确认是否继续」', /等你确认是否继续/.test((r2.stop && r2.stop.label) || ''));
  const r3 = b.tick(t0 + 16 * 60000);
  T('T2 只停一次（同 stop 复用）', r3.stop && r3.stop.reason === 'time_budget');
}

// ───────── 参数可覆盖（试运行校准用）+ 默认值=需求方给的初始参数 ─────────
{
  T('P1 默认参数 = 需求方初始值（60/100/10/15/3 轮/10/2）',
    DEFAULTS.toolNotice === 60 && DEFAULTS.toolPause === 100 && DEFAULTS.minNotice === 10 && DEFAULTS.minPause === 15
    && DEFAULTS.visualRounds === 3 && DEFAULTS.noProgressWindow === 10 && DEFAULTS.noProgressStrikes === 2, DEFAULTS);
  const b = createExecBudget({ limits: { toolPause: 5, visualRounds: 1 } });
  let stop = null;
  for (let i = 0; i < 6 && !stop; i++) { const r = b.onToolCall(researchCall('k' + i)); if (r.stop) stop = r.stop; }
  T('P2 limits 覆盖生效（toolPause=5）', !!(stop && stop.reason === 'tool_budget') && b.state.tools === 5, b.snapshot());
  T('P3 sigOf 同参同签名 / 异参不同签名', sigOf('pwsh', 'a') === sigOf('pwsh', 'a') && sigOf('pwsh', 'a') !== sigOf('pwsh', 'b'));
}

// ───────── F03 实机回归：写文件参数里带「截图/screenshot/read_image」不能被当成视觉检查 ─────────
{
  const b = createExecBudget();
  const r1 = b.onToolCall({ name: 'mcp__douya-skills__browser_verify', args: '{"screenshot":"true","url":"http://x"}' });
  T('R1 browser_verify 开第 1 轮', b.state.visualRounds === 1 && b.state.inVisualRound === true && !r1.stop, b.snapshot());
  // 这一笔 edit 的正文里出现「截图」「screenshot」「browser_verify」「read_image」——旧逻辑会把它当视觉调用、轮永远封不了
  const r2 = b.onToolCall({ name: 'edit', args: '{"file":"活动页.html","new":"<p>截图说明 screenshot read_image browser_verify</p>"}' });
  T('R2 正文含截图词的 edit 不算视觉调用，且封轮', !r2.stop && b.state.visualRounds === 1 && b.state.inVisualRound === false, b.snapshot());
  const r3 = b.onToolCall({ name: 'mcp__douya-skills__browser_verify', args: '{"screenshot":"true","url":"http://x","w":375}' });
  T('R3 再截图 → 开第 2 轮', b.state.visualRounds === 2 && b.state.inVisualRound === true, b.snapshot());
  // 连做 4 轮（每轮 = 1 次 browser_verify + 1 次 edit）→ 第 4 轮必须停
  let stop = null;
  for (let i = 0; i < 6 && !stop; i++) {
    b.onToolCall({ name: 'edit', args: '{"file":"活动页.html","new":"截图 screenshot 改' + i + '"}' });
    const r = b.onToolCall({ name: 'mcp__douya-skills__browser_verify', args: '{"screenshot":"true","url":"http://x?i=' + i + '"}' });
    if (r.stop) stop = r.stop;
  }
  T('R4 写到第 4 轮视觉检查 → 停在 visual_rounds', !!(stop && stop.reason === 'visual_rounds'), stop && stop.reason);
  T('R5 轮数上限文案写 3 轮', /3 轮上限/.test((stop && stop.label) || ''), stop && stop.label);
}

// ───────── new51d · 停止后的 overrun：不再改 tools，只记 overrun；停止读数冻结在 stop 对象里 ─────────
{
  const b = createExecBudget({ limits: { toolPause: 3 } });
  let stop = null;
  for (let i = 0; i < 3 && !stop; i++) {
    const r = b.onToolCall(researchCall('u' + i));
    if (r.stop) stop = r.stop;
  }
  T('N1 第 3 次到线：stop 冻结 tools=3', !!(stop && stop.reason === 'tool_budget') && stop.tools === 3 && b.state.tools === 3, stop);
  // 同一步里并行发出、abort 生效前又到的 11 次
  for (let i = 0; i < 11; i++) b.onToolCall(researchCall('late' + i));
  T('N2 停止后的调用不涨 tools（仍 3），只进 overrun=11', b.state.tools === 3 && b.state.overrun === 11, b.snapshot());
  T('N3 stop 对象里的读数不随后续调用变化（tools=3）', stop.tools === 3, stop);
  T('N4 停止后再喂调用不会产生新通知/新 stop 对象', (() => { const r = b.onToolCall(researchCall('x')); return r.notices.length === 0 && r.stop === stop; })());
  T('N5 snapshot 带 overrun（=state.overrun，含 N4 那一次 → 12）', b.snapshot().overrun === 12 && b.snapshot().overrun === b.state.overrun, b.snapshot());
}

console.log('\nRESULT pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);
