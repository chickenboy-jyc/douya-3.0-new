// new51c · browser-verify 技能修复的功能验证（F08 相关 + 回归）
const http = require('http');
const path = require('path');
const SK = path.join(__dirname, '..', 'skills', 'browser-verify');
const { run } = require(SK + '/run.js');
const cdp = require(SK + '/lib/cdp.js');
const { normalizeActions } = require(SK + '/lib/params.js');
const browsers = require(SK + '/lib/browsers.js');

const HTML = '<!doctype html><html><head><meta charset="utf-8"><title>bv-test</title></head><body style="margin:0">' +
  '<h1 id="t">豆芽 browser-verify 探针</h1><p id="keep">常驻文字OK</p>' +
  '<div id="b" style="height:4000px;background:#eee">spacer</div>' +
  '<button id="go" onclick="document.getElementById(\'t\').textContent=\'clicked-ok\'">go</button>' +
  '</body></html>';

function startServer() {
  return new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(HTML);
    });
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
}

function originOf(wsUrl) {
  return String(wsUrl).replace(/^ws/, 'http').replace(/\/devtools\/.*$/, '');
}
async function listPages(origin) {
  const r = await fetch(origin + '/json/list');
  const j = await r.json();
  return j.filter((x) => x.type === 'page');
}

(async () => {
  const srv = await startServer();
  const url = 'http://127.0.0.1:' + srv.address().port + '/page.html';
  let pass = 0, fail = 0;
  const chk = (name, cond, extra) => { if (cond) { pass++; console.log('PASS', name, extra || ''); } else { fail++; console.log('FAIL', name, extra || ''); } };

  // ── 单测：normalizeActions 支持 scroll ──
  const na = normalizeActions(JSON.stringify([{ type: 'scroll', y: 800 }, { type: 'scroll', selector: '#b' }]));
  chk('A1 scroll 可解析', na.ok && na.actions[0].type === 'scroll' && na.actions[0].y === 800 && na.actions[0].selector === '', JSON.stringify(na).slice(0, 160));
  chk('A2 scroll+selector', na.ok && na.actions[1].selector === '#b');
  const nb = normalizeActions(JSON.stringify([{ type: 'hover', selector: '#x' }]));
  chk('A3 非法 type 报错含 scroll', !nb.ok && /scroll/.test(nb.reason), nb.reason || '');
  chk('A4 buildScrollExpr 是函数', typeof cdp.buildScrollExpr === 'function' && /scrollTo/.test(cdp.buildScrollExpr(10, '')));

  // ── 单测：connectCdp 假端口行为 ──
  const fake = http.createServer((req, res) => {
    if (req.url.startsWith('/json/new')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 'TNEW', type: 'page', webSocketDebuggerUrl: 'ws://127.0.0.1:1/devtools/page/TNEW' }));
    } else if (req.url === '/json/list') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([{ id: 'TUSER', type: 'page', url: 'http://user-page', webSocketDebuggerUrl: 'ws://127.0.0.1:1/devtools/page/TUSER' }]));
    } else if (req.url.startsWith('/json/close/')) {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('Target is closing');
    } else { res.writeHead(404); res.end(''); }
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const fOrigin = 'http://127.0.0.1:' + fake.address().port;
  const i1 = await cdp.connectCdp(fOrigin, 1500, { preferNew: true });
  chk('B1 preferNew 新建 page', i1.created === true && i1.targetId === 'TNEW', JSON.stringify(i1));
  const ct = await cdp.closeTarget(fOrigin, i1.targetId);
  chk('B2 closeTarget 可调用', ct === true);

  // 只有用户页面 + 不能新建 ⇒ preferNew 必须拒绝（不接管用户页面）
  const fake2 = http.createServer((req, res) => {
    if (req.url === '/json/list') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([{ id: 'TUSER', type: 'page', url: 'http://user-page', webSocketDebuggerUrl: 'ws://127.0.0.1:1/devtools/page/TUSER' }]));
    } else { res.writeHead(500); res.end(''); }
  });
  await new Promise((r) => fake2.listen(0, '127.0.0.1', r));
  const f2 = 'http://127.0.0.1:' + fake2.address().port;
  let refused = '';
  try { await cdp.connectCdp(f2, 600, { preferNew: true }); } catch (e) { refused = e.message; }
  chk('B3 拒绝接管非空白页面', /拒绝复用|只有正在使用的页面/.test(refused), refused);
  // preferNew=false 时行为与旧版一致（取 about:blank 或 pages[0]）
  const i2 = await cdp.connectCdp(f2, 600);
  chk('B4 非 preferNew 兼容旧行为', i2.pageWsUrl && /TUSER/.test(i2.pageWsUrl) && i2.created === false, JSON.stringify(i2));
  fake.close(); fake2.close();

  // ── F08：CDP 连不上/假死端口，限定时间退出 ──
  for (const [mode, target] of [['refused', 'http://127.0.0.1:9']]) {
    const t0 = Date.now();
    const out = await run({ url, cdp_url: target, screenshot: 'false' }, {});
    const ms = Date.now() - t0;
    chk('F08 ' + mode + ' <12s 且明确报错', ms < 12000 && /^错误：/.test(out) && /连接浏览器调试端口失败/.test(out), 'ms=' + ms + ' ' + out.slice(0, 60));
  }
  const hangSrv = require('net').createServer(() => {});
  await new Promise((r) => hangSrv.listen(0, '127.0.0.1', r));
  {
    const t0 = Date.now();
    const out = await run({ url, cdp_url: 'http://127.0.0.1:' + hangSrv.address().port, screenshot: 'false' }, {});
    const ms = Date.now() - t0;
    chk('F08 hang <15s 且明确报错', ms < 15000 && /^错误：/.test(out) && /连接浏览器调试端口失败/.test(out), 'ms=' + ms);
  }
  hangSrv.close();

  // ── 真浏览器：正常路径 + scroll 动作（自带 chromium）──
  let engine = null, launchErr = '';
  try { engine = browsers.findBrowser(); } catch (e) { launchErr = e.message; }
  if (!engine) {
    console.log('SKIP 真浏览器测试（找不到浏览器）', launchErr);
  } else {
    const t0 = Date.now();
    const out = await run({ url, expect_text: '常驻文字OK', screenshot: 'true', actions: JSON.stringify([{ type: 'click', selector: '#go' }, { type: 'scroll', y: 1200 }]) }, {});
    let rep = null;
    try { rep = JSON.parse(out); } catch (e) {}
    const acts = rep && rep.evidence ? rep.evidence.actions : [];
    chk('C1 真浏览器 正常路径', !!rep && rep.verified === true && rep.ok === true, rep ? ('ms=' + (Date.now() - t0) + ' checksRun=' + rep.checksRun + ' blockers=' + rep.blockers.length) : out.slice(0, 200));
    chk('C2 click+scroll 都执行成功', acts.length === 2 && acts[0].ok === true && acts[1].ok === true && acts[1].y >= 1000, JSON.stringify(acts).slice(0, 240));
    chk('C3 交互后的断言通过', !!(rep && rep.evidence && rep.evidence.assertions && rep.evidence.assertions[0] && rep.evidence.assertions[0].status === 'PASS'), rep ? JSON.stringify(rep.evidence.assertions) : '');
    if (rep && rep.screenshot) { try { require('fs').unlinkSync(rep.screenshot); } catch (e) {} }

    // ── 复用外部端口（cdp_url）：新建自己的 page 且用完关掉，不导航用户页面 ──
    let lb = null;
    try {
      lb = await cdp.launchChromium({ exe: engine.path, timeoutMs: 20000 });
    } catch (e) { console.log('SKIP 外部端口测试（起浏览器失败）', e.message); }
    if (lb) {
      const origin = originOf(lb.wsUrl);
      const before = await listPages(origin);
      const out2 = await run({ url, cdp_url: origin, expect_text: '常驻文字OK', screenshot: 'false' }, {});
      let rep2 = null; try { rep2 = JSON.parse(out2); } catch (e) {}
      const after = await listPages(origin);
      chk('D1 cdp_url 复用成功', !!rep2 && rep2.verified === true && rep2.ok === true, rep2 ? ('ms=' + rep2.durationMs) : out2.slice(0, 200));
      chk('D2 用完 page 数量不增长（自建自关）', after.length === before.length, 'before=' + before.length + ' after=' + after.length);
      chk('D3 原有页面没有被导航走（仍是 about:blank）', after.every((p) => p.url === 'about:blank'), JSON.stringify(after.map((p) => p.url)));
      try { cdp.killBrowser(lb.child, lb.profileDir); } catch (e) {}
    }
  }

  srv.close();
  console.log('RESULT pass=' + pass + ' fail=' + fail);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('CRASH', e && e.stack || e); process.exit(2); });
