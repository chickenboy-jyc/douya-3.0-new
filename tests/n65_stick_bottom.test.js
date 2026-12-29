// n65_stick_bottom.test.js —— new65 · 正文自动贴底（老板 12-29：「每次说完 他不会拉到正文最下面 需要手动去拉」）
// 用法：node tests/n65_stick_bottom.test.js
// 纪律：判据先冻结（本文件先写、先跑红，再改代码）；不改旧断言。
//
// 取证（宿主 index-bd6KbIaL.js 的 WI 组件，不是本仓库代码，只说明为什么要在 DOM 层补）：
//   ① WI 的自动贴底 effect 只认 revision = o.length + String(最后一条.content).length + (N?1:0)。
//      本轮里只要引擎把 tool_call 追加在 assistant 之后（renderer 把 tool_call 也当一条消息挂在末尾），
//      o[o.length-1] 就是 tool_call（content 恒为空）⇒ 助手正文再长 revision 也不变 ⇒ 不触发贴底。
//   ② 收尾 finally 里 C(!1)（N 1→0）只让 revision 变一次：effect 只做 0ms / rAF / 90ms 三次贴底；
//      而 qPump 还在补帧把剩余正文滴完、dsb 的复制按钮/折叠块也要百毫秒后才挂上 ⇒ 内容继续长高却没人再滚。
//   ③ WI 的 scroll 监听 `y.current = atBottom`：程序刚写到底、scroll 事件晚到而内容已又长高 >24px，
//      会把贴底标志误清成 false，这一轮后面都不再跟。
//
// new65 判据：在 dsb-patch.js 里补一个「贴底跟随」（只写 scrollTop，不碰 React / 引擎）：
//   · 内容变（流式逐字 / 折叠块 / 复制按钮晚挂）就 rAF 顶到底，只要贴底标志立着；
//   · 离底 ≤24px = 贴底（与宿主同阈值）；程序自己写入的那次不算用户上滚；
//   · 用户自己往上滚（离底 >24px 且不在上次写入位置附近）→ 停跟；
//   · 滚回底部 / 挂上新 .msg.user / 换会话 → 恢复跟随；
//   · 只盯主对话容器 .chat（排除微信开发者工具那页 .chat.dw-chat）；
//   · 段必须排在 new57 段之前（n57 测试从 new57 切到文件尾断言 click handler 只有 1 个）。
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let pass = 0, fail = 0;
function ok(id, name, cond, extra) {
  if (cond) { pass++; console.log('PASS ' + id + ' ' + name); }
  else { fail++; console.log('FAIL ' + id + ' ' + name + (extra !== undefined ? ' | ' + String(extra).slice(0, 300) : '')); }
}

const ADIR = path.join(__dirname, '..', 'dist', 'renderer', 'assets');
const patchSrc = fs.readFileSync(path.join(ADIR, 'dsb-patch.js'), 'utf8');

/* ===== S · 静态 ===== */
const i65 = patchSrc.indexOf('/* ════ new65');
const i57 = patchSrc.indexOf('/* ════ new57');
{
  ok('S1', 'dsb-patch.js 有 new65 段（幂等标记 __DSB_STICK_BOTTOM__ + 测试出口 __DSB_STICK_BOTTOM_API__）',
    i65 >= 0 && patchSrc.indexOf('__DSB_STICK_BOTTOM__') >= 0 && patchSrc.indexOf('__DSB_STICK_BOTTOM_API__') >= 0);
  ok('S2', 'new65 段排在 new57 段之前（n57 尾部切片不受影响）', i65 >= 0 && i57 > i65);
  const tail = i57 >= 0 ? patchSrc.slice(i57) : '';
  const clicks = (tail.match(/document\.addEventListener\("click"/g) || []).length;
  ok('S3', '回归护栏：new57→文件尾 仍只有 1 个 click 监听（n57 原断言）', clicks === 1, clicks);
  const seg = (i65 >= 0 && i57 > i65) ? patchSrc.slice(i65, i57) : '';
  ok('S4', '只盯主对话 .chat，排除微信开发者工具那页 .chat.dw-chat', seg.indexOf(':not(.dw-chat)') >= 0 && seg.indexOf('"scroll"') >= 0);
  ok('S5', '新段不抢点击（段内没有 addEventListener("click"）', seg.indexOf('addEventListener("click"') < 0);
  ok('S6', '阈值与宿主一致：24px + 只写 scrollTop', /var\s+TOL\s*=\s*24\b/.test(seg) && seg.indexOf('scroller.scrollTop =') >= 0);
}

/* ===== B · 行为：把 new65 段放进 vm（假 window/document/MutationObserver/rAF） ===== */
const env = (function () {
  const rafQ = [];
  let now = 0;
  const observers = [];
  function FakeMO(cb) { this._cb = cb; this.target = null; this.observe = function (t) { this.target = t; }; this.disconnect = function () {}; observers.push(this); }
  const win = {};
  const doc = { body: {}, addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; } };
  const sandbox = {
    window: win, document: doc, MutationObserver: FakeMO,
    requestAnimationFrame(fn) { rafQ.push(fn); return rafQ.length; },
    cancelAnimationFrame() {},
    setTimeout() { return 0; }, clearTimeout() {},
    Date: { now() { return now; } },
    console,
  };
  return {
    win, doc, observers, rafQ, sandbox,
    setNow(t) { now = t; },
    frame() { const q = rafQ.splice(0, rafQ.length); for (const fn of q) { try { fn(); } catch (e) {} } },
    mutate(target, added) {
      for (const o of observers) if (o.target === target) { try { o._cb([{ type: 'childList', addedNodes: added || [] }], o); } catch (e) {} }
    },
  };
})();

function makeScroller(init) {
  const listeners = {};
  let _sh = init.scrollHeight, _ch = init.clientHeight, _top = init.scrollTop || 0;
  const el = {
    isConnected: true, nodeType: 1, className: 'chat', attrs: {},
    get scrollHeight() { return _sh; }, set scrollHeight(v) { _sh = v; },
    get clientHeight() { return _ch; },
    get scrollTop() { return _top; },
    set scrollTop(v) { _top = Math.max(0, Math.min(Number(v) || 0, Math.max(0, _sh - _ch))); },
    setAttribute(k, v) { this.attrs[k] = v; },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    querySelector() { return null; },
    // 用户手动滚（绕过 clamp 写入 + 触发 scroll 事件，跟浏览器一样）
    userScroll(top) { _top = top; (listeners.scroll || []).forEach((fn) => fn()); },
    grow(sh) { _sh = sh; },
  };
  return el;
}

let API = null;
try {
  const code = (i65 >= 0 && i57 > i65) ? patchSrc.slice(i65, i57) : '';
  vm.runInNewContext(code, env.sandbox);
  API = env.win.__DSB_STICK_BOTTOM_API__ || null;
} catch (e) { console.log('vm run failed: ' + (e && e.message)); }

if (API && typeof API.keepStick === 'function' && typeof API.attach === 'function') {
  /* ---- keepStick 纯判定 ---- */
  ok('B1', '离底 20px（≤24）→ 贴底', API.keepStick(980, 1000, 300, -1) === true);
  ok('B2', '离底 300px 但就在我们上次写入位置（内容又长高）→ 仍算贴底', API.keepStick(700, 1300, 300, 700) === true);
  ok('B3', '离底 300px 且 scrollTop 掉到上次写入位置以下 → 用户自己上滚 = 停跟', API.keepStick(200, 1300, 300, 700) === false);
  ok('B4', '容器不可见（clientHeight=0）→ 不算离底', API.keepStick(0, 500, 0, -1) === true);
  ok('B5', '没写过（lastAuto=-1）且不在底部 → 停跟', API.keepStick(0, 1300, 300, -1) === false);

  /* ---- isUserMsg ---- */
  ok('B6', 'isUserMsg：className="msg user" 认；"msg assistant" / 文本节点不认',
    API.isUserMsg({ nodeType: 1, className: 'msg user', querySelector() { return null; } }) === true
    && API.isUserMsg({ nodeType: 1, className: 'msg assistant', querySelector() { return null; } }) === false
    && API.isUserMsg({ nodeType: 3 }) === false);

  /* ---- attach 行为 ---- */
  const sc = makeScroller({ scrollHeight: 1000, clientHeight: 300, scrollTop: 700 });
  API.attach(sc);
  env.frame(); // 首帧：已在底部，不动
  ok('B7', 'attach 后已在底部：不乱写（scrollTop 仍 700）', sc.scrollTop === 700, sc.scrollTop);

  // 内容变高（流式正文增长）→ mutation → 下一帧顶到底
  sc.grow(1300);
  env.mutate(sc, []);
  env.frame();
  ok('B8', '内容长高 → 自动顶到底（scrollTop = 1000 = 最大滚动位）', sc.scrollTop === 1000, sc.scrollTop);

  // 再长一截（收尾补帧 / 折叠块 / 复制按钮晚挂）
  sc.grow(1600);
  env.mutate(sc, []);
  env.frame();
  ok('B9', '收尾晚到的增高也跟上（1600-300=1300）', sc.scrollTop === 1300, sc.scrollTop);

  // 用户自己上滚
  sc.userScroll(200);
  sc.grow(1900);
  env.mutate(sc, []);
  env.frame();
  ok('B10', '用户自己上滚 → 停跟（新内容来了也不把人拽回底）', sc.scrollTop === 200, sc.scrollTop);

  // 用户自己滚回底部 → 恢复跟随
  sc.userScroll(1600); // 1900-300=1600 最大
  env.frame();
  sc.grow(2200);
  env.mutate(sc, []);
  env.frame();
  ok('B11', '用户滚回底部 → 恢复跟随（2200-300=1900）', sc.scrollTop === 1900, sc.scrollTop);

  // 上滚后发新消息（新 .msg.user 挂上）→ 恢复跟随
  sc.userScroll(100);
  env.mutate(sc, [{ nodeType: 1, className: 'msg user', querySelector() { return null; } }]);
  env.frame();
  ok('B12', '发新消息（新 .msg.user 挂上）→ 恢复跟随并顶到底', sc.scrollTop === 1900, sc.scrollTop);

  // 容器不可见时不写、不空转（IDLE 后 rAF 队列自己停）
  const sc2 = makeScroller({ scrollHeight: 800, clientHeight: 0, scrollTop: 0 });
  API.attach(sc2);
  env.setNow(5000);
  env.mutate(sc2, []);
  env.frame();
  env.setNow(20000);
  env.frame();
  const left = env.rafQ.length;
  ok('B13', '容器不可见（clientHeight=0）：不写 scrollTop，rAF 循环在 IDLE 后自己停',
    sc2.scrollTop === 0 && left === 0, JSON.stringify({ top: sc2.scrollTop, left }));
} else {
  ['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8', 'B9', 'B10', 'B11', 'B12', 'B13'].forEach((id) => ok(id, 'new65 段未加载出 __DSB_STICK_BOTTOM_API__', false));
}

console.log('RESULT pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);
