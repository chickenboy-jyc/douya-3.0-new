// _n57_citation_footnote.test.js —— new57 · 正文引用（关键词挂链接 + 文末「参考来源」）
// 用法：node tests/n57_citation_footnote.test.js
// 纪律：判据先冻结；不改旧断言。行为断言用假 DOM（不启动浏览器、不碰真实 workspace / APPDATA）。
// 12-29 11:5x 老板改选型：原「句尾 [1] 上标 + 脚注」→「关键词挂链接 + 文末参考来源」；S1/S2a-c/S3 断言同步随规格改（原文见报告 §二）。
// 脚注 CSS 保留未删（模型真写了 [^1] 也能好好显示），但不再是 9b 的主格式。
const fs = require('fs');
const path = require('path');
const Module = require('module');

let pass = 0, fail = 0;
function ok(id, name, cond, extra) {
  if (cond) { pass++; console.log('PASS ' + id + ' ' + name); }
  else { fail++; console.log('FAIL ' + id + ' ' + name + (extra !== undefined ? ' | ' + String(extra).slice(0, 300) : '')); }
}

const ADIR = path.join(__dirname, '..', 'dist', 'renderer', 'assets');
const SRCDIR = path.join(__dirname, '..', 'src', 'main');

/* ===== ① 静态：提示词 9b 条目（顺序 / 内容 / 反造假约束） ===== */
{
  const enSrc = fs.readFileSync(path.join(SRCDIR, 'agentEngineDsh.js'), 'utf8');
  const i9 = enSrc.indexOf("'9. 【查资料");
  const i9b = enSrc.indexOf("'9b. 【引用链接");
  const i10 = enSrc.indexOf("'10. 【文档");
  ok('S1', '提示词：9b 条目在 9 之后、10 之前', i9 >= 0 && i9b > i9 && i10 > i9b, 'i9=' + i9 + ' i9b=' + i9b + ' i10=' + i10);

  const seg = i9b >= 0 ? enSrc.slice(i9b, i10) : '';
  ok('S2a', '9b 要求关键词挂 markdown 链接（[文字](https://…)）+ 文末「参考来源」清单（1. 标题 · 域名 · 日期 URL）',
    seg.indexOf('[《2026 口腔行业报告》](https://…') >= 0 && seg.indexOf('「参考来源」清单') >= 0 && seg.indexOf('1. 标题 · 域名 · 2026-12-20 https://原文链接') >= 0);
  ok('S2b', '9b 含反造假硬约束（禁止凭记忆补链接 / 宁可没来源，不许造假来源）',
    seg.indexOf('禁止凭记忆补链接') >= 0 && seg.indexOf('宁可没来源，不许造假来源') >= 0);
  ok('S2c', '9b 含「不许有链无源 + 3~8 处上限」', seg.indexOf('不许有链无源') >= 0 && seg.indexOf('3~8 处为宜') >= 0);

  // 注入路径跑得通：withProtocol 出来的协议文本里有 9b（默认口吻 on）
  let E = null;
  try {
    const orig = Module._load;
    Module._load = function (req) {
      if (req === 'electron') return { app: { getPath: () => 'C:/tmp', getVersion: () => '31' }, ipcMain: { handle() {}, on() {} }, BrowserWindow: function () {}, dialog: {}, shell: {}, safeStorage: { isEncryptionAvailable: () => false } };
      return orig.apply(this, arguments);
    };
    E = require(path.join(SRCDIR, 'agentEngineDsh.js'));
    Module._load = orig;
  } catch (e) { console.log('engine require failed: ' + (e && e.message)); }
  const p = E && typeof E.withProtocol === 'function' ? E.withProtocol('测试') : '';
  ok('S3', 'withProtocol 注入的协议里带 9b（用户请求前）',
    p.indexOf('9b. 【引用链接') >= 0 && p.indexOf('9b. 【引用链接') < p.indexOf('【用户请求】'), 'len=' + p.length);
}

/* ===== ② 静态：dsb-patch.js 外链点击委托 + dsb-patch.css 脚注样式 ===== */
let patchSeg = '';
{
  const js = fs.readFileSync(path.join(ADIR, 'dsb-patch.js'), 'utf8');
  ok('S4a', 'dsb-patch.js 有 new57 段（幂等标记 __DSB_FOOTNOTE_CLICK__）', js.indexOf('__DSB_FOOTNOTE_CLICK__') >= 0);
  ok('S4b', 'dsb-patch.js: 仅 http(s) 锚点走 openExternal', /\/\^https\?:\\\/\\\/\/i/.test(js) && js.indexOf('window.api.openExternal(href)') >= 0);
  const k = js.indexOf('new57 · 正文引用角标：外链点击');
  const begin = k >= 0 ? js.lastIndexOf('/*', k) : -1;
  patchSeg = begin >= 0 ? js.slice(begin) : '';

  const css = fs.readFileSync(path.join(ADIR, 'dsb-patch.css'), 'utf8');
  ok('S5a', 'dsb-patch.css 有角标样式（a[data-footnote-ref]）', css.indexOf('a[data-footnote-ref]') >= 0);
  ok('S5b', 'dsb-patch.css 有文末来源区样式（section[data-footnotes] + 中文标题「资料来源」）',
    css.indexOf('section[data-footnotes]') >= 0 && css.indexOf('content: "资料来源"') >= 0);
}

/* ===== ③ 行为：切出 new57 段在假 DOM 里跑（不启动浏览器） ===== */
{
  let handlers = [];
  let opened = [];
  const win = { api: { openExternal: (u) => opened.push(u) } };
  const doc = { addEventListener: (type, fn, cap) => { if (type === 'click') handlers.push({ fn, cap }); } };
  let loaded = false;
  try { new Function('window', 'document', patchSeg)(win, doc); loaded = true; } catch (e) { console.log('patchSeg eval failed: ' + (e && e.message)); }
  ok('K0', 'new57 段可独立求值并在 capture 阶段注册 click 委托', loaded && handlers.length === 1 && handlers[0].cap === true, 'handlers=' + handlers.length);

  function runClick(href) {
    let prevented = 0;
    const a = href === null ? null : { getAttribute: (n) => (n === 'href' ? href : null) };
    const target = { closest: (sel) => (sel === 'a[href]' ? a : null) };
    handlers[0].fn({ target, preventDefault: () => { prevented++; } });
    return prevented;
  }

  const n0 = opened.length;
  const p1 = runClick('https://mp.weixin.qq.com/s/abc');
  ok('K1', '点 http(s) 链接 → openExternal 打开系统浏览器 + preventDefault', opened.length === n0 + 1 && opened[n0] === 'https://mp.weixin.qq.com/s/abc' && p1 === 1, JSON.stringify({ opened: opened.length, p1 }));

  const n1 = opened.length;
  const p2 = runClick('#user-content-fn-1');
  ok('K2', '点页内锚点（脚注上下跳）→ 不拦截、不开外链', opened.length === n1 && p2 === 0, JSON.stringify({ opened: opened.length, p2 }));

  const n2 = opened.length;
  const p3 = runClick('mailto:a@b.com');
  ok('K3', '非 http(s)（mailto / javascript:）→ 不拦截、不开外链', opened.length === n2 && p3 === 0, JSON.stringify({ opened: opened.length, p3 }));

  let preventedNoAnchor = 0;
  if (handlers[0]) handlers[0].fn({ target: { closest: () => null }, preventDefault: () => { preventedNoAnchor++; } });
  ok('K4', '点普通文字（不在 a 里）→ 什么都不做', preventedNoAnchor === 0 && opened.length === n2);

  // 幂等：同一个 window 再加载一次 → 不重复注册
  const hBefore = handlers.length;
  try { new Function('window', 'document', patchSeg)(win, doc); } catch (e) { /* ignore */ }
  ok('K5', '重复加载（同一 window）→ 不重复注册监听', handlers.length === hBefore);

  // 无 window.api 时的兜底：window.open
  let handlers2 = [];
  let opened2 = [];
  const win2 = { open: (u) => opened2.push(u) };
  const doc2 = { addEventListener: (type, fn, cap) => { if (type === 'click') handlers2.push({ fn, cap }); } };
  try { new Function('window', 'document', patchSeg)(win2, doc2); } catch (e) { /* ignore */ }
  let p4 = 0;
  if (handlers2[0]) {
    handlers2[0].fn({
      target: { closest: (sel) => (sel === 'a[href]' ? { getAttribute: () => 'https://example.com/a' } : null) },
      preventDefault: () => { p4++; },
    });
  }
  ok('K6', '无 window.api 时兜底 window.open(_blank)', opened2.length === 1 && opened2[0] === 'https://example.com/a' && p4 === 1, JSON.stringify({ opened2, p4 }));
}

console.log('RESULT pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);
