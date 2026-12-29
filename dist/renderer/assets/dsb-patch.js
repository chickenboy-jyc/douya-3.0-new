/* dsb-patch.js v5 —— DOUYA 3.0 UI 补丁（2026-12-15 · 第十六批）
   对比 v4：
     - 品牌：豆芽 CLAW → DOUYA 3.0；新增 3D 小宠物「豆芽」（内联 SVG，眼睛跟鼠标 / 眨眼 / 点击跳一下 + 说话），
       出现在登录卡、左侧栏品牌位、右侧头像位。
     - 登录页：去掉整屏深色底（dsb-theme.css 第 6 节），只留中间小卡；原 logo 图换小宠物。
     - IM机器人：照 DSH-IM 设置页 —— 左 14 渠道列表，右详情（状态 / 接入方式 / 步骤 / 打开 DeepSeek Harness 接入）。
     - 上下文洞察：照 dsh-context 的仪表盘 —— KPI 卡 + 近 7/30 天柱状图 + Token 构成 + 耗时统计 + 工具/命令 Top + 会话表。
       数据来自 dsh-context 插件的 overview-cache.v3 分片（主进程 dsh:ctxOverview 聚合）。
     - 自动化任务：独立页面（不再跳回工作台）—— 定时任务 / 运行记录 两个 tab、全部/进行中/已暂停 过滤、
       任务卡片（立即执行 / 暂停启用 / 删除）、新建弹窗（名称 / 提示词 / 重复 / 时间 / 每周几 / 每月几日）。
     - 插件市场：分类芯片（目录官方中文分类）+ 发现/已安装 tab + 卡片网格（作者 / 版本 / 收录时间 / 已安装标）。
   保留 v4：左侧栏 / 插件 / 企业大脑（设置入口）/ 右侧会话面板 + 胶囊 / 长条选项卡片。 */
(function () {
  "use strict";
  if (window.__DSB_PATCH_V5__) return;
  window.__DSB_PATCH_V5__ = true;

  var BOT_ID = "dsb-bot";
  var PANEL_ID = "dsb-stats";
  var PILL_ID = "dsb-stats-pill";
  var SIDE_ID = "dsb-side";
  var PAGE_ID = "dsb-page";
  var SIDE_W = 264;

  var botEl = null, statusTextEl = null;
  var panelEl = null, pillEl = null, bodyEl = null;
  var sideEl = null, sessListEl = null, searchInput = null, wsCurEl = null;
  var pageEl = null, pageTitleEl = null, pageBodyEl = null, pageKey = "";
  var toastEl = null, toastTimer = null;
  var openState = true;
  try { openState = localStorage.getItem("dsb-stats-open") !== "0"; } catch (e) { openState = true; }
  var lastStats = null;
  var lastSig = "";
  var sessSig = "";
  var lastNav = "";
  var lastWsName = "";
  var wkEl = null, wkProsEl = null, wkSessEl = null, wkSig = "", workOn = false;
  var sideOpen = true;
  // [new28] 工作区默认常驻展开：历史上存过 "0"（被误折叠成只剩一个 🪐）一律重置为展开
  try { if (localStorage.getItem("dsb-side-ws") === "0") localStorage.setItem("dsb-side-ws", "1"); sideOpen = true; } catch (e) { sideOpen = true; }

  function q(sel, root) { return (root || document).querySelector(sel); }
  function qa(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function txt(el) { return (el && el.textContent || "").replace(/\s+/g, " ").trim(); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
    });
  }
  function getLS(k, d) { try { var v = localStorage.getItem(k); return v == null ? d : v; } catch (e) { return d; } }
  function setLS(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function pad2(n) { n = Number(n) || 0; return (n < 10 ? "0" : "") + n; }

  function fmtTok(n) {
    n = Number(n) || 0;
    if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
    if (n >= 1000) return (n / 1000).toFixed(1) + "K";
    return String(Math.round(n));
  }
  function fmtBig(n) {
    n = Number(n) || 0;
    if (n >= 1e9) return (n / 1e9).toFixed(2) + "B";
    if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
    if (n >= 1e3) return (n / 1e3).toFixed(1) + "k";
    return String(Math.round(n));
  }
  function fmtDur(ms) {
    ms = Number(ms) || 0;
    if (!ms) return "—";
    if (ms < 1000) return Math.round(ms) + "毫秒";
    if (ms < 60000) return (ms / 1000).toFixed(1) + "秒";
    var m = Math.floor(ms / 60000);
    var s = Math.round((ms % 60000) / 1000);
    return m + "分" + s + "秒";
  }
  function fmtHMS(ms) {
    ms = Number(ms) || 0;
    if (!ms) return "—";
    var s = Math.round(ms / 1000);
    var h = Math.floor(s / 3600);
    var m = Math.floor((s % 3600) / 60);
    var sec = s % 60;
    if (h > 0) return h + "h" + pad2(m) + "m";
    if (m > 0) return m + "m" + pad2(sec) + "s";
    return sec + "s";
  }
  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n >= 1048576) return (n / 1048576).toFixed(1) + " MB";
    if (n >= 1024) return Math.round(n / 1024) + " KB";
    return n + " B";
  }
  function fmtTime(ms) {
    var d = new Date(Number(ms) || 0);
    if (!d.getTime()) return "";
    return pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
  }
  function fmtDay(ms) {
    var d = new Date(Number(ms) || 0);
    if (!d.getTime()) return "";
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }
  function ago(ms) {
    var t = Number(ms) || 0;
    if (!t) return "—";
    var diff = Date.now() - t;
    if (diff < 0) return "即将";
    if (diff < 60000) return "刚刚";
    if (diff < 3600000) return Math.round(diff / 60000) + " 分钟前";
    if (diff < 86400000) return Math.round(diff / 3600000) + " 小时前";
    if (diff < 86400000 * 7) return Math.round(diff / 86400000) + " 天前";
    return fmtDay(t);
  }
  function pctStr(tok, size) {
    if (!size) return "";
    var p = (tok / size) * 100;
    if (p >= 10) return p.toFixed(0) + "%";
    if (p >= 1) return p.toFixed(1) + "%";
    return p.toFixed(2) + "%";
  }

  /* ── 线性图标（16px stroke） ───────────────────────────── */
  function svg(inner) {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" width="16" height="16" aria-hidden="true">' + inner + "</svg>";
  }
  var IC = {
    plus: svg('<path d="M12 5v14M5 12h14"/>'),
    search: svg('<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.6-3.6"/>'),
    grid: svg('<rect x="4" y="4" width="7" height="7" rx="1.6"/><rect x="13" y="4" width="7" height="7" rx="1.6"/><rect x="4" y="13" width="7" height="7" rx="1.6"/><rect x="13" y="13" width="7" height="7" rx="1.6"/>'),
    bag: svg('<path d="M6 8h12l1 12H5L6 8z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/>'),
    clock: svg('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>'),
    bot: svg('<rect x="4" y="8" width="16" height="11" rx="3"/><path d="M12 4v4"/><circle cx="9" cy="13.5" r="1" fill="currentColor" stroke="none"/><circle cx="15" cy="13.5" r="1" fill="currentColor" stroke="none"/>'),
    chart: svg('<path d="M4 4v16h16"/><path d="M8 16v-4M12 16V9M16 16v-7"/>'),
    map: svg('<circle cx="6" cy="6" r="2.3"/><circle cx="18" cy="12" r="2.3"/><circle cx="6" cy="18" r="2.3"/><path d="M8.1 7.2l7.8 3.6M8.1 16.8l7.8-3.6"/>'),
    media: svg('<path d="M4 10v4h3l7 4V6l-7 4H4z"/><path d="M18 9.2a4 4 0 0 1 0 5.6"/>'),
    gear: svg('<circle cx="12" cy="12" r="3"/><path d="M12 3.5v2M12 18.5v2M3.5 12h2M18.5 12h2M6.2 6.2l1.4 1.4M16.4 16.4l1.4 1.4M17.8 6.2l-1.4 1.4M7.6 16.4l-1.4 1.4"/>'),
    chev: svg('<path d="M6 9l6 6 6-6"/>'),
    brain: svg('<path d="M12 5a3 3 0 0 0-3 3 2.5 2.5 0 0 0 0 5 3 3 0 0 0 3 3 3 3 0 0 0 3-3 2.5 2.5 0 0 0 0-5 3 3 0 0 0-3-3z"/><path d="M12 5v13"/>'),
    close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
    ext: svg('<path d="M14 5h5v5"/><path d="M19 5l-8 8"/><path d="M19 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h4"/>'),
    play: svg('<path d="M8 5.5v13l11-6.5-11-6.5z"/>'),
    pause: svg('<path d="M8 5v14M16 5v14"/>'),
    trash: svg('<path d="M4 7h16M9 7V5h6v2M6.5 7l1 12h9l1-12"/>'),
    refresh: svg('<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>'),
    rocket: svg('<path d="M12 2.6c2.5 1.9 4.1 4.9 4.1 8.4v3.3l2 2.6-2.6-.6-1.1 2.1c-.6 1.1-2.2 1.1-2.8 0l-1.1-2.1-2.6.6 2-2.6V11c0-3.5 1.6-6.5 4.1-8.4z"/><circle cx="12" cy="10.2" r="1.4"/>'),
  };

  var NAV = [
    { k: "search", label: "搜索", ic: "search" },
    { k: "plugins", label: "插件", ic: "grid" },
    { k: "market", label: "插件市场", ic: "bag" },
    { k: "auto", label: "自动化任务", ic: "clock" },
    { k: "im", label: "IM机器人", ic: "bot" },
    { k: "ctx", label: "上下文洞察", ic: "chart" },
    { k: "mindmap", label: "思维导图", ic: "map" },
    { k: "media", label: "媒体报价", ic: "media" },
  ];

  function isBusy() {
    var bar = q(".inputbar");
    if (bar) {
      var btns = qa("button", bar);
      for (var i = 0; i < btns.length; i++) if (txt(btns[i]) === "停止") return true;
      var ta = q("textarea", bar);
      if (ta && String(ta.getAttribute("placeholder") || "").indexOf("生成中") >= 0) return true;
    }
    var dw = q(".dw-composer");
    if (dw) {
      if (q(".ant-btn-loading", dw)) return true;
      if (q(".dw-loading")) return true;
    }
    return false;
  }

  /* ══════════════════════════════════════════════════════════
     吉祥物「DOUYA 星球」（第十七批改版）：
     - 一颗带光环的 3D 星球（径向渐变球体 + 陨石坑 + 大气高光），眼睛是一对会眨的大眼
     - 瞳孔跟鼠标（mousemove → .dsb-pet-pupil translate）
     - 眨眼 / 光环呼吸 / 浮空：CSS 动画；点一下：跳一下 + 说法（.dsb-pet-say）
     ========================================================== */
  /* new26：吉祥物换成「霓虹轨道上的火星萌眼守护者」位图（原 SVG 星球下架）
     - 位图 + CSS 浮空；鼠标靠近时随光标轻微视差（--p-tx/--p-ty）；点击跳一下 + 说话（.dsb-pet-say）
     - 图标族：dist/renderer/assets/dsb-guardian-{512,256,128}.png  */
  var PET_IMG = '<img class="dsb-pet-img" src="./assets/dsb-guardian-512.png" alt="" draggable="false">';
  var PET_DEFS = "";

  var PET_LINES = [
    "在呢，DOUYA 星球已上线。",
    "别戳我，光环要歪了。",
    "今天要把活干完哦。",
    "要点一下新会话吗？",
    "企业大脑我记着呢。",
    "累了就歇会儿，我盯着星图。",
  ];

  function petHtml(size, extraClass) {
    return '<div class="dsb-pet ' + (extraClass || "") + '" data-pet="1" style="width:' + size + "px;height:" + size + 'px">' +
      PET_IMG + '<span class="dsb-pet-say"></span></div>';
  }

  function ensurePetDefs() {
    if (q("#dsb-pet-defs")) return;
    var wrap = document.createElement("div");
    wrap.innerHTML = PET_DEFS;
    if (wrap.firstChild) document.body.appendChild(wrap.firstChild);
  }

  var petRaf = 0, petPos = null;
  function onPetMove(ev) {
    if (petRaf) return;
    var mx = ev.clientX, my = ev.clientY;
    petRaf = setTimeout(function () {
      petRaf = 0;
      var pets = qa(".dsb-pet:not(.dsb-pet-static) .dsb-pet-img");
      if (!pets.length) return;
      if (!petPos || petPos.length !== pets.length) {
        petPos = pets.map(function (s) { var r = s.getBoundingClientRect(); return { w: r.width || 1, x: r.left + r.width / 2, y: r.top + r.height * 0.52, f: r.width / 120 }; });
      }
      for (var i = 0; i < pets.length; i++) {
        var p = petPos[i];
        var dx = (mx - p.x) / 26, dy = (my - p.y) / 26;
        var lim = 2.6;
        dx = Math.max(-lim, Math.min(lim, dx));
        dy = Math.max(-lim, Math.min(lim, dy));
        pets[i].style.setProperty("--p-tx", dx.toFixed(1));
        pets[i].style.setProperty("--p-ty", dy.toFixed(1));
      }
    }, 40);
  }
  function petHop(pet) {
    var say = pet.querySelector(".dsb-pet-say");
    if (say) say.textContent = PET_LINES[Math.floor(Math.random() * PET_LINES.length)];
    pet.classList.remove("is-hop");
    void pet.offsetWidth;
    pet.classList.add("is-hop", "is-say");
    if (pet._t1) clearTimeout(pet._t1);
    if (pet._t2) clearTimeout(pet._t2);
    pet._t1 = setTimeout(function () { pet.classList.remove("is-hop"); }, 700);
    pet._t2 = setTimeout(function () { pet.classList.remove("is-say"); }, 2400);
  }
  function initPet() {
    ensurePetDefs();
    document.addEventListener("mousemove", onPetMove, { passive: true });
    window.addEventListener("resize", function () { petPos = null; });
    document.addEventListener("click", function (ev) {
      var t = ev.target;
      if (!t || !t.closest) return;
      // 反馈直达网页版（保留原按钮，点了就外开，不再弹内置客服面板）
      var fb = t.closest('[data-topbar="feedback"], .support-fab');
      if (fb) {
        ev.preventDefault();
        ev.stopPropagation();
        try { if (window.api && window.api.openExternal) window.api.openExternal("https://workbench.example.com/fankui"); else location.href = "https://workbench.example.com/fankui"; } catch (e) {}
        toast("已打开 workbench.example.com/fankui");
        return;
      }
      var pet = t.closest(".dsb-pet");
      if (!pet || pet.classList.contains("dsb-pet-static")) return;
      petHop(pet);
    }, true);
  }

  /* ── 权限按钮（从输入栏搬到左上状态条） ─────────────────── */
  function updatePerm() {
    var b = q("#dsb-perm");
    if (!b) return;
    var on = !!q('.chat-permission-bar[data-chat-full-access="1"]');
    if (on !== b._on) {
      b._on = on;
      b.classList.toggle("is-on", on);
      b.textContent = on ? "完全访问" : "沙箱";
    }
  }

  /* ── 登录页收成一张卡：窗口跟着缩 / 放（主进程 dsb:winMode） ── */
  var winModeLast = "";
  function syncWinMode() {
    var hasCard = !!q(".login-card") && !q(".app-body");
    var mode = hasCard ? "login" : (q(".app-body") ? "app" : "");
    if (!mode || mode === winModeLast) return;
    winModeLast = mode;
    // 启动时 login → app 的竞态会让窗口卡在 460×640：把每次结果记下来（探针读），并自愈重试
    invokeDsh("dsb:winMode", mode).then(function (r) {
      try { (window.__dsbWinLog = window.__dsbWinLog || []).push({ mode: mode, ok: r && r.ok, err: r && r.error, b: r && r.bounds, dbg: r && r.dbg, iw: window.innerWidth, ih: window.innerHeight }); } catch (e) {}
    });
    if (mode === "app" && window.innerWidth < 900) {
      setTimeout(function () {
        if (q(".app-body") && window.innerWidth < 900) { winModeLast = ""; syncWinMode(); }
      }, 1000);
    }
  }

  /* ── 思维导图：按住空格 = 平移（默认拖空白 = 框选） ───────── */
  function initKeys() {
    window.__dsbPanHold = false;
    function isTyping(t) {
      if (!t || !t.tagName) return false;
      var tag = t.tagName.toUpperCase();
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || t.isContentEditable;
    }
    document.addEventListener("keydown", function (ev) {
      if (ev.code === "Space" && !isTyping(ev.target)) {
        window.__dsbPanHold = true;
        if (document.body.classList.contains("dsb-mod-mindmap") && ev.target && ev.target.closest && ev.target.closest(".mm-canvas")) {
          try { ev.preventDefault(); } catch (e) {}
        }
      }
    }, true);
    document.addEventListener("keyup", function (ev) { if (ev.code === "Space") window.__dsbPanHold = false; }, true);
    window.addEventListener("blur", function () { window.__dsbPanHold = false; });
  }

  /* ── 背景 canvas（固定最底层）：深色 = 星空（星点/星云/流星/火箭）；浅色 = 火星（沙丘 + 探测车） ── */
  var skyInited = false;
  var skyHooks = null;
  function initSky() {
    if (skyInited) return;
    skyInited = true;
    var cv = document.createElement("canvas");
    cv.id = "dsb-sky";
    cv.setAttribute("aria-hidden", "true");
    document.body.insertBefore(cv, document.body.firstChild);
    var ctx = cv.getContext("2d");
    var W = 0, H = 0, DPR = Math.min(2, window.devicePixelRatio || 1);
    var stars = [], nebulas = [], meteor = null, rocket = null, nextMeteor = 0, nextRocket = 0;
    var dust = [], roverP = 0.14, roverDir = 1;
    var mx = 0, my = 0, last = 0, mode = themeNow();
    function resize() {
      W = window.innerWidth; H = window.innerHeight;
      cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR);
      cv.style.width = W + "px"; cv.style.height = H + "px";
      ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      var n = Math.round((W * H) / 5200);
      stars = [];
      for (var i = 0; i < n; i++) {
        var big = Math.random() < 0.07;
        stars.push({ x: Math.random() * W, y: Math.random() * H, r: big ? 1.5 + Math.random() * 1.3 : 0.4 + Math.random() * 0.9, ph: Math.random() * 6.283, sp: 0.6 + Math.random() * 1.6, z: 0.4 + Math.random() * 0.9, hue: Math.random() < 0.22 ? 280 + Math.random() * 40 : 195 + Math.random() * 30 });
      }
      nebulas = [
        { x: W * 0.2, y: H * 0.18, r: Math.max(W, H) * 0.55, c: "96,76,255" },
        { x: W * 0.86, y: H * 0.3, r: Math.max(W, H) * 0.45, c: "32,164,255" },
        { x: W * 0.55, y: H * 1.02, r: Math.max(W, H) * 0.5, c: "150,54,214" },
      ];
      dust = [];
      var dn = Math.round((W * H) / 30000);
      for (var d = 0; d < dn; d++) dust.push({ x: Math.random() * W, y: Math.random() * H * 0.86, r: 0.5 + Math.random() * 1.8, sp: 7 + Math.random() * 26, ph: Math.random() * 6.283, a: 0.10 + Math.random() * 0.22 });
    }
    function drawRocket(cx, cy, ang, sc) {
      ctx.save(); ctx.translate(cx, cy); ctx.rotate(ang); ctx.scale(sc, sc);
      var g = ctx.createLinearGradient(-16, 0, -40, 0);
      g.addColorStop(0, "rgba(160,240,255,.95)"); g.addColorStop(0.5, "rgba(110,140,255,.55)"); g.addColorStop(1, "rgba(110,140,255,0)");
      ctx.fillStyle = g; ctx.beginPath(); ctx.moveTo(-14, -4); ctx.lineTo(-46 - Math.random() * 10, 0); ctx.lineTo(-14, 4); ctx.closePath(); ctx.fill();
      ctx.fillStyle = "rgba(226,240,255,.92)"; ctx.beginPath(); ctx.moveTo(20, 0); ctx.quadraticCurveTo(4, -8, -14, -6); ctx.lineTo(-14, 6); ctx.quadraticCurveTo(4, 8, 20, 0); ctx.fill();
      ctx.fillStyle = "rgba(120,170,255,.9)"; ctx.beginPath(); ctx.moveTo(-8, -6); ctx.lineTo(-18, -14); ctx.lineTo(-17, -5); ctx.closePath(); ctx.fill();
      ctx.beginPath(); ctx.moveTo(-8, 6); ctx.lineTo(-18, 14); ctx.lineTo(-17, 5); ctx.closePath(); ctx.fill();
      ctx.fillStyle = "rgba(80,220,255,.95)"; ctx.beginPath(); ctx.arc(4, 0, 3.2, 0, 6.283); ctx.fill();
      ctx.restore();
    }
    /* 深色：深空 */
    function drawSpace(t, dt) {
      var bg = ctx.createLinearGradient(0, 0, 0, H);
      bg.addColorStop(0, "#050816"); bg.addColorStop(0.55, "#070b1c"); bg.addColorStop(1, "#04060f");
      ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
      for (var i = 0; i < nebulas.length; i++) {
        var nb = nebulas[i];
        var rg = ctx.createRadialGradient(nb.x, nb.y, 0, nb.x, nb.y, nb.r);
        rg.addColorStop(0, "rgba(" + nb.c + ",.16)"); rg.addColorStop(0.5, "rgba(" + nb.c + ",.05)"); rg.addColorStop(1, "rgba(" + nb.c + ",0)");
        ctx.fillStyle = rg; ctx.fillRect(0, 0, W, H);
      }
      for (var k = 0; k < stars.length; k++) {
        var s = stars[k];
        var tw = 0.45 + 0.55 * Math.abs(Math.sin(t * s.sp + s.ph));
        var px = s.x + mx * s.z * 8, py = s.y + my * s.z * 8;
        ctx.globalAlpha = tw;
        ctx.fillStyle = "hsl(" + s.hue.toFixed(0) + ",100%,86%)";
        ctx.beginPath(); ctx.arc(px, py, s.r, 0, 6.283); ctx.fill();
        if (s.r > 1.6) { ctx.globalAlpha = tw * 0.25; ctx.beginPath(); ctx.arc(px, py, s.r * 3.2, 0, 6.283); ctx.fill(); }
      }
      ctx.globalAlpha = 1;
      if (!meteor && t > nextMeteor) {
        nextMeteor = t + 7 + Math.random() * 9;
        meteor = { x: Math.random() * W * 0.8 + W * 0.1, y: Math.random() * H * 0.35, vx: 380 + Math.random() * 220, vy: 170 + Math.random() * 120, life: 0 };
      }
      if (meteor) {
        meteor.life += dt / 1000; meteor.x += meteor.vx * dt / 1000; meteor.y += meteor.vy * dt / 1000;
        var mt = Math.max(0, 1 - meteor.life / 1.1);
        var mg = ctx.createLinearGradient(meteor.x, meteor.y, meteor.x - meteor.vx * 0.28, meteor.y - meteor.vy * 0.28);
        mg.addColorStop(0, "rgba(210,245,255," + (0.9 * mt).toFixed(2) + ")"); mg.addColorStop(1, "rgba(160,200,255,0)");
        ctx.strokeStyle = mg; ctx.lineWidth = 1.8; ctx.beginPath(); ctx.moveTo(meteor.x, meteor.y); ctx.lineTo(meteor.x - meteor.vx * 0.28, meteor.y - meteor.vy * 0.28); ctx.stroke();
        if (meteor.life > 1.2 || meteor.x > W + 120 || meteor.y > H + 120) meteor = null;
      }
      if (!rocket && W > 480 && t > nextRocket) {
        nextRocket = t + 26 + Math.random() * 30;
        rocket = { p: 0, dur: 18 + Math.random() * 6, y0: H * (0.55 + Math.random() * 0.3), y1: H * 0.12, from: -90, to: W + 120 };
      }
      if (rocket && W > 480) {
        rocket.p += dt / 1000 / rocket.dur;
        var p = rocket.p;
        var rx = rocket.from + (rocket.to - rocket.from) * p;
        var ry = rocket.y0 + (rocket.y1 - rocket.y0) * p + Math.sin(p * 6.283) * 22;
        var ang = Math.atan2((rocket.y1 - rocket.y0) / rocket.dur, (rocket.to - rocket.from) / rocket.dur);
        ctx.globalAlpha = 0.7;
        drawRocket(rx, ry, ang, 1.05);
        ctx.globalAlpha = 1;
        if (p >= 1) rocket = null;
      }
    }
    /* 火星：一条沙丘轮廓（yBase 起，幅值 amp，相位 ph）并填到底 */
    function hill(yBase, amp, ph, color, step) {
      ctx.beginPath();
      ctx.moveTo(0, H);
      for (var x = 0; x <= W; x += step) {
        ctx.lineTo(x, yBase + Math.sin(x * 0.0016 + ph) * amp + Math.sin(x * 0.0041 + ph * 2.3) * amp * 0.36);
      }
      ctx.lineTo(W, H); ctx.closePath();
      ctx.fillStyle = color; ctx.fill();
    }
    function hillY(x, yBase, amp, ph) {
      return yBase + Math.sin(x * 0.0016 + ph) * amp + Math.sin(x * 0.0041 + ph * 2.3) * amp * 0.36;
    }
    /* 探测车 · 剪影（new26 深色夜面：墨色剪影 + 冷色轮廓光 + 红色信标；new29 昼面 lt=true：深墨紫剪影 + 白色轮廓光 + 珊瑚信标） */
    function drawRover(cx, gy, sc, t, lt) {
      ctx.save();
      ctx.translate(cx, gy);
      var sgn = sc < 0 ? -1 : 1, sca = Math.abs(sc);
      ctx.scale(sca * sgn, sca);
      var ink = lt ? "rgba(40, 38, 78, .86)" : "#05061C", rim = lt ? "rgba(255, 255, 255, .70)" : "rgba(150, 158, 255, .5)"
      var eye = lt ? "rgba(67, 56, 202, .92)" : "rgba(130, 196, 255, .9)", beacon = lt ? "217, 79, 88" : "255, 104, 100";
      ctx.fillStyle = lt ? "rgba(28, 27, 51, .10)" : "rgba(3, 4, 18, .55)";
      ctx.beginPath(); ctx.ellipse(0, 2, 72, 7, 0, 0, 6.283); ctx.fill();
      var wheels = [-52, -30, 0, 30, 52];
      for (var i = 0; i < 5; i++) {
        var wx = wheels[i], wr = (i === 2 ? 12 : 9);
        ctx.fillStyle = ink; ctx.beginPath(); ctx.arc(wx, -wr * 0.5, wr, 0, 6.283); ctx.fill();
        ctx.strokeStyle = rim; ctx.lineWidth = 1.3;
        ctx.beginPath(); ctx.arc(wx, -wr * 0.5, wr - 0.8, -2.55, -0.55); ctx.stroke();
      }
      ctx.strokeStyle = ink; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(-52, -9); ctx.lineTo(-18, -21); ctx.lineTo(18, -21); ctx.lineTo(52, -9); ctx.stroke();
      ctx.fillStyle = ink;
      ctx.beginPath(); ctx.moveTo(-40, -17); ctx.lineTo(-34, -39); ctx.lineTo(20, -43); ctx.lineTo(40, -29); ctx.lineTo(40, -17); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = rim; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(-34, -39); ctx.lineTo(20, -43); ctx.lineTo(40, -29); ctx.stroke();
      ctx.strokeStyle = ink; ctx.lineWidth = 3.2;
      ctx.beginPath(); ctx.moveTo(8, -43); ctx.lineTo(8, -66); ctx.stroke();
      ctx.fillStyle = ink; ctx.fillRect(-4, -74, 24, 9);
      ctx.strokeStyle = rim; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(-4, -74); ctx.lineTo(20, -74); ctx.stroke();
      ctx.fillStyle = eye; ctx.beginPath(); ctx.arc(13, -69.5, 1.6, 0, 6.283); ctx.fill();
      ctx.strokeStyle = ink; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(-24, -39); ctx.lineTo(-30, -58); ctx.stroke();
      ctx.fillStyle = ink; ctx.beginPath(); ctx.ellipse(-30.5, -60, 7.5, 3, -0.5, 0, 6.283); ctx.fill();
      var bl = 0.5 + 0.5 * Math.sin(t * 2.2);
      ctx.fillStyle = "rgba(" + beacon + ", " + (0.3 + 0.6 * bl).toFixed(2) + ")";
      ctx.beginPath(); ctx.arc(33, -24, 1.8, 0, 6.283); ctx.fill();
      ctx.globalAlpha = 0.14 * bl;
      ctx.beginPath(); ctx.arc(33, -24, 7, 0, 6.283); ctx.fill();
      ctx.globalAlpha = 1;
      ctx.restore();
    }
    /* 浅色：火星昼面 · 雾紫星轨（new29：极浅雾紫天空 + 淡靛蓝星轨 + 远山薄雾 + 剪影探测车，全部低对比，保证白卡墨字可读） */
    function drawMars(t, dt) {
      var sky = ctx.createLinearGradient(0, 0, 0, H);
      sky.addColorStop(0, "#FAFAFE");
      sky.addColorStop(0.40, "#F3F4FC");
      sky.addColorStop(0.72, "#EDEDFA");
      sky.addColorStop(1, "#E8E7F6");
      ctx.fillStyle = sky; ctx.fillRect(0, 0, W, H);
      /* 淡雾紫 / 淡珊瑚光晕（左上、右上两层，极低透明度） */
      var g1 = ctx.createRadialGradient(W * 0.14, H * 0.10, 0, W * 0.14, H * 0.10, Math.max(W, H) * 0.55);
      g1.addColorStop(0, "rgba(108, 102, 240, .10)");
      g1.addColorStop(0.55, "rgba(108, 102, 240, .04)");
      g1.addColorStop(1, "rgba(108, 102, 240, 0)");
      ctx.fillStyle = g1; ctx.fillRect(0, 0, W, H);
      var g2 = ctx.createRadialGradient(W * 0.88, H * 0.24, 0, W * 0.88, H * 0.24, Math.max(W, H) * 0.42);
      g2.addColorStop(0, "rgba(217, 79, 88, .07)");
      g2.addColorStop(1, "rgba(217, 79, 88, 0)");
      ctx.fillStyle = g2; ctx.fillRect(0, 0, W, H);
      /* 日间星点：极稀、淡靛蓝，只留一点空气感 */
      for (var k = 0; k < stars.length; k += 3) {
        var s = stars[k];
        var tw = 0.35 + 0.35 * Math.abs(Math.sin(t * s.sp * 0.5 + s.ph));
        ctx.globalAlpha = tw * 0.55;
        ctx.fillStyle = "rgba(67, 56, 202, " + (0.22 + 0.16 * s.z).toFixed(2) + ")";
        ctx.beginPath(); ctx.arc(s.x + mx * s.z * 4, s.y + my * s.z * 4, s.r * 0.7, 0, 6.283); ctx.fill();
      }
      ctx.globalAlpha = 1;
      /* 火星昼面：右下角一颗褪色的大星球（干尘暖调，低透明度压在雾紫里） */
      var px0 = W * 0.82, py0 = H * 0.90, pr = Math.max(W, H) * 0.40;
      var pg = ctx.createRadialGradient(px0 - pr * 0.42, py0 - pr * 0.55, pr * 0.06, px0, py0, pr);
      pg.addColorStop(0, "rgba(250, 206, 184, .48)");
      pg.addColorStop(0.30, "rgba(243, 178, 152, .34)");
      pg.addColorStop(0.66, "rgba(226, 150, 136, .16)");
      pg.addColorStop(1, "rgba(226, 150, 136, 0)");
      ctx.fillStyle = pg; ctx.beginPath(); ctx.arc(px0, py0, pr, 0, 6.283); ctx.fill();
      ctx.strokeStyle = "rgba(217, 79, 88, .16)"; ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.arc(px0, py0, pr - 1.5, Math.PI * 0.86, Math.PI * 1.36); ctx.stroke();
      /* 星轨：三道极细靛蓝虚线椭圆 + 沿轨滑行的光点 */
      function orbit(cx, cy, rx, ry, rot, alpha, ph) {
        ctx.save(); ctx.translate(cx, cy); ctx.rotate(rot);
        ctx.strokeStyle = "rgba(67, 56, 202, " + alpha + ")"; ctx.lineWidth = 1;
        ctx.setLineDash([2, 8]); ctx.lineDashOffset = -t * 5;
        ctx.beginPath(); ctx.ellipse(0, 0, rx, ry, 0, 0, 6.283); ctx.stroke();
        ctx.setLineDash([]);
        var a = t * 0.05 + ph;
        var dx = Math.cos(a) * rx, dy = Math.sin(a) * ry;
        var gr = ctx.createRadialGradient(dx, dy, 0, dx, dy, 9);
        gr.addColorStop(0, "rgba(79, 70, 229, .34)"); gr.addColorStop(0.45, "rgba(79, 70, 229, .14)"); gr.addColorStop(1, "rgba(79, 70, 229, 0)");
        ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(dx, dy, 9, 0, 6.283); ctx.fill();
        ctx.fillStyle = "rgba(55, 48, 163, .78)"; ctx.beginPath(); ctx.arc(dx, dy, 1.6, 0, 6.283); ctx.fill();
        ctx.restore();
      }
      orbit(W * 0.5, H * 1.42, W * 0.80, H * 1.24, 0, 0.14, 0.4);
      orbit(W * 0.46, H * 1.30, W * 0.66, H * 0.96, -0.10, 0.10, 2.6);
      orbit(W * 0.62, H * 1.08, W * 0.52, H * 0.62, 0.16, 0.07, 4.6);
      /* 远山：三层淡雾紫剪影，上层山脊镶一条极细珊瑚线 */
      hill(H * 0.750, H * 0.015, 0.4, "#E5E5F6", 26);
      ctx.strokeStyle = "rgba(217, 79, 88, .22)"; ctx.lineWidth = 1.1;
      ctx.beginPath();
      for (var x = 0; x <= W; x += 26) {
        var hx = hillY(x, H * 0.750, H * 0.015, 0.4);
        if (x === 0) ctx.moveTo(x, hx); else ctx.lineTo(x, hx);
      }
      ctx.stroke();
      hill(H * 0.812, H * 0.019, 2.0, "#DCDDF2", 22);
      hill(H * 0.878, H * 0.022, 4.2, "#D1D3EC", 18);
      /* 地平线薄雾（白，把山压淡） */
      var hg = ctx.createLinearGradient(0, H * 0.62, 0, H * 0.94);
      hg.addColorStop(0, "rgba(250, 250, 255, 0)");
      hg.addColorStop(0.58, "rgba(250, 250, 255, .42)");
      hg.addColorStop(1, "rgba(250, 250, 255, 0)");
      ctx.fillStyle = hg; ctx.fillRect(0, H * 0.62, W, H * 0.32);
      /* 尘埃：淡靛蓝 / 淡珊瑚细点缓缓上飘 */
      for (var i = 0; i < dust.length; i += 2) {
        var p = dust[i];
        p.x += p.sp * 0.32 * dt / 1000; p.y -= 2.0 * dt / 1000;
        if (p.x > W + 8) p.x = -8;
        if (p.y < H * 0.34) p.y = H * 0.92;
        ctx.globalAlpha = p.a * 0.9 * (0.6 + 0.4 * Math.sin(t * 1.1 + p.ph));
        ctx.fillStyle = i % 4 === 0 ? "#E3A6AE" : "#A9A6E4";
        ctx.beginPath(); ctx.arc(p.x, p.y, p.r * 0.75, 0, 6.283); ctx.fill();
      }
      ctx.globalAlpha = 1;
      /* 探测车：深墨紫剪影沿地平线缓行 */
      var rx = W * roverP;
      var gy = hillY(rx, H * 0.878, H * 0.022, 4.2) + Math.sin(t * 2.0) * 0.7;
      var sc = Math.min(1.0, Math.max(0.62, W / 1700)) * roverDir;
      drawRover(rx, gy, sc, t, true);
      roverP += roverDir * 0.000045 * dt;
      if (roverP > 0.84) roverDir = -1;
      if (roverP < 0.10) roverDir = 1;
    }
    function frame(ts) {
      var t = ts / 1000;
      var dt = Math.min(64, ts - last || 16); last = ts;
      ctx.clearRect(0, 0, W, H);
      var m = themeNow();
      if (m !== mode) mode = m;
      if (mode === "light") drawMars(t, dt); else drawSpace(t, dt);
      requestAnimationFrame(frame);
    }
    window.addEventListener("resize", resize);
    document.addEventListener("mousemove", function (ev) {
      mx = (ev.clientX / Math.max(1, window.innerWidth) - 0.5) * 2;
      my = (ev.clientY / Math.max(1, window.innerHeight) - 0.5) * 2;
    }, { passive: true });
    skyHooks = { onChange: function (m) { mode = m; } };
    resize();
    requestAnimationFrame(frame);
  }

  /* ── 星空主题固定深色（外观切换不再影响观感） ─────────────── */
  /* ── 主题（new24）：深色 = 星空 / 浅色 = 火星；不再锁死 dark，跟随 html[data-theme] ── */
  var lastTheme = "";
  function themeNow() {
    try { return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark"; } catch (e) { return "dark"; }
  }
  function watchTheme() {
    lastTheme = themeNow();
    try {
      new MutationObserver(function () {
        var t = themeNow();
        if (t === lastTheme) return;
        lastTheme = t;
        if (skyHooks && skyHooks.onChange) { try { skyHooks.onChange(t); } catch (e) {} }
        try { schedule(); } catch (e) {}
      }).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    } catch (e) {}
  }
  function injectLoginPet() {
    var card = q(".login-card");
    if (!card) return;
    if (card.getAttribute("data-dsb-pet") === "1") return;
    card.setAttribute("data-dsb-pet", "1");
    var img = q(".login-logo-img", card);
    if (img) img.style.display = "none";
    var t = q(".login-title", card);
    if (t) t.textContent = "DOUYA 3.0";
    var host = document.createElement("div");
    host.className = "dsb-login-pet";
    host.innerHTML = petHtml(84, "");
    card.insertBefore(host, card.firstChild);
    injectLoginRemember();
    injectLoginLegal();
    fillLoginRemember();
  }


  /* ── 登录页：用户协议 / 隐私协议（标准版，弹窗查看） ── */
  var legalEl = null;
  var LEGAL_DOC = {
    user: {
      title: "豆芽（DOUYA）用户协议",
      body: [
        "生效日期：2026 年 12 月 16 日",
        "",
        "欢迎使用豆芽（DOUYA，以下简称「本软件」）。本软件由潘一琪（以下简称「开发者」）开发并运营。请你在使用前仔细阅读本协议的全部内容。你点击「登录」或实际使用本软件，即表示你已充分理解并同意本协议的全部条款。",
        "",
        "一、服务内容",
        "1.1 本软件是一款面向企业与团队日常工作的桌面端 AI Agent（企业版），为你提供对话问答、资料检索、文档写作、表格处理、演示文稿制作、自动化任务等能力。",
        "1.2 本软件以 DeepSeek Harness（DSH）为底层架构开发。部分功能需联网调用第三方模型服务，具体以软件实际提供为准。",
        "1.3 开发者可能根据业务需要不时增加、变更或停止部分功能，并会以站内提示等合理方式通知你。",
        "",
        "二、账号注册与使用",
        "2.1 你应使用真实、合法的方式注册并登录本软件，并妥善保管账号与密码。",
        "2.2 账号仅限你本人或你所在团队（企业）授权范围内的人员使用，不得出租、出借、转让或售卖。",
        "2.3 因你保管不善导致账号被他人使用的，相关后果由你自行承担；你发现账号异常应及时联系开发者。",
        "",
        "三、用户行为规范",
        "3.1 你应当遵守中华人民共和国法律法规，不得利用本软件从事任何违法违规活动，包括但不限于：制作、上传、传播法律禁止的信息；侵犯他人知识产权、商业秘密或个人隐私；实施诈骗、洗钱、赌博等行为。",
        "3.2 不得对本软件进行反向工程、反向编译、篡改、破解、植入恶意代码，或以非正常方式批量调用接口。",
        "3.3 你利用本软件生成、处理、保存的内容由你负责；你应确保对相关素材享有合法权利，不侵害任何第三方权益。",
        "",
        "四、AI 生成内容说明",
        "4.1 本软件的人工智能生成内容（包括文本、方案、图表、代码等）仅供参考，可能存在不准确、不完整或过时的情形，不构成专业意见或承诺。",
        "4.2 你应对 AI 生成内容自行核实后再使用，尤其是涉及数据、财务、法律、医疗等专业领域的内容。",
        "4.3 本软件会尽力减少错误，但不对生成内容的准确性、适用性、及时性作任何保证。",
        "",
        "五、知识产权",
        "5.1 本软件的著作权、商标权及相关知识产权归开发者所有，法律另有规定或双方另有约定的除外。",
        "5.2 你通过本软件生成的内容，其权利归属依照法律规定及你与相关方的约定处理；开发者不对其主张权利，但你应确保使用行为合法。",
        "5.3 未经许可，你不得复制、传播、改编、商业性利用本软件本身或其界面、素材。",
        "",
        "六、个人信息保护",
        "6.1 开发者重视你的个人信息和隐私保护，具体规则见《隐私协议》。",
        "6.2 你使用本软件即表示同意开发者按照《隐私协议》处理你的相关信息。",
        "",
        "七、服务变更、中断与中止",
        "7.1 为保障安全或系统维护，开发者可能暂停部分功能并在合理时间内恢复。",
        "7.2 因不可抗力、网络故障、第三方服务异常等非归因于开发者的原因导致服务中断的，开发者不承担责任，但会尽力协助处理。",
        "7.3 你违反本协议的，开发者有权在不另行通知的情况下限制、中止或终止向你提供部分或全部服务。",
        "",
        "八、责任限制",
        "8.1 在法律允许的最大范围内，开发者对因使用或无法使用本软件产生的间接损失、数据丢失、业务中断等不承担责任。",
        "8.2 你应自行做好重要数据的备份。",
        "",
        "九、协议变更",
        "9.1 开发者可根据法律法规及业务变化修订本协议，修订后的协议将在软件内公布。",
        "9.2 你在协议修订后继续使用本软件的，视为接受修订后的协议。",
        "",
        "十、法律适用与争议解决",
        "10.1 本协议的订立、执行和解释适用中华人民共和国法律。",
        "10.2 因本协议产生的争议，双方应友好协商解决；协商不成的，任何一方可向开发者所在地有管辖权的人民法院提起诉讼。",
        "",
        "十一、联系我们",
        "如对本协议有任何疑问，可通过官网 workbench.example.com 与我们联系。"
      ].join("\n")
    },
    privacy: {
      title: "豆芽（DOUYA）隐私协议",
      body: [
        "生效日期：2026 年 12 月 16 日",
        "",
        "潘一琪（以下简称「我们」）深知个人信息对你的重要性，并会尽力保护你的个人信息安全。本协议说明豆芽（DOUYA，以下简称「本软件」）如何收集、使用、存储、共享和保护你的个人信息，以及你享有的相关权利。请你在使用本软件前仔细阅读并理解本协议。",
        "",
        "一、我们收集的信息",
        "1.1 账号信息：你登录时提供的用户名、密码（加密存储）、手机号或邮箱（如有）。密码仅用于登录校验，我们不会以明文形式保存。",
        "1.2 设备信息：为保障软件正常运行与安全，我们可能收集设备型号、操作系统版本、机器识别码、日志信息等。",
        "1.3 使用信息：你在软件内的对话内容、任务记录、生成的文件及操作日志，用于向你提供服务和改进产品。",
        "1.4 本软件的部分功能在本地运行；你主动接入的第三方服务（如模型服务、插件）所涉信息，还受相应第三方规则约束。",
        "",
        "二、我们如何使用信息",
        "2.1 用于完成账号注册、登录与身份校验；",
        "2.2 用于提供、维护和优化软件的各项功能与服务；",
        "2.3 用于安全风控、故障排查与产品改进；",
        "2.4 用于依法履行法律义务；",
        "2.5 未经你的同意，我们不会将你的个人信息用于与上述目的无关的其他用途。",
        "",
        "三、信息的存储",
        "3.1 我们在中华人民共和国境内收集和产生的个人信息，存储于境内。",
        "3.2 你的会话与部分文件默认保存在你的本地设备上；只有在你使用云同步或云端能力时，相关数据才会传输至服务器。",
        "3.3 我们仅在实现本协议所述目的所必需的期限内保存你的个人信息，法律法规另有规定的除外。",
        "",
        "四、信息的共享、转让与公开披露",
        "4.1 我们不会向任何第三方出售你的个人信息。",
        "4.2 仅在以下情形中，我们可能共享必要的信息：① 获得你的明确同意；② 为提供功能而必需的第三方服务商（如模型服务、短信服务），我们会要求其按约定处理；③ 法律法规要求或有权机关依法要求。",
        "4.3 除法律法规另有规定外，我们不会公开披露你的个人信息。",
        "",
        "五、你的权利",
        "5.1 你有权查询、更正、补充你的个人信息；",
        "5.2 你有权删除你的个人信息、撤回授权同意或注销账号，但法律法规另有规定的除外；",
        "5.3 你有权获取个人信息副本或要求导出相关数据；",
        "5.4 如需行使上述权利，可通过官网 workbench.example.com 联系我们，我们将在 15 个工作日内答复。",
        "",
        "六、信息安全",
        "6.1 我们采用加密、访问控制等合理的技术和管理措施保护你的个人信息，防止泄露、毁损或丢失。",
        "6.2 如发生个人信息安全事件，我们将依法及时告知你，并向有关主管机关报告。",
        "",
        "七、未成年人保护",
        "7.1 本软件面向企业与团队用户。若你为不满 14 周岁的未成年人，应在监护人同意并陪同下使用；我们不会主动收集未成年人的个人信息。",
        "",
        "八、第三方服务",
        "8.1 本软件可能调用第三方模型、插件或接口为你提供服务。第三方对相关信息的处理适用其自己的隐私规则，建议你查阅其条款。",
        "",
        "九、本协议的更新",
        "9.1 我们可能适时修订本协议，修订后的版本会在软件内公布并标注更新日期。",
        "9.2 你若继续使用本软件，即视为接受更新后的隐私协议。",
        "",
        "十、联系我们",
        "如你对本协议或个人信息保护有任何疑问、意见或投诉，可通过官网 workbench.example.com 与我们联系。"
      ].join("\n")
    }
  };
  function openLegal(kind) {
    var doc = LEGAL_DOC[kind] || LEGAL_DOC.user;
    if (!legalEl) {
      legalEl = document.createElement("div");
      legalEl.className = "dsb-legal-modal";
      legalEl.innerHTML = '<div class="dsb-legal-box" role="dialog" aria-modal="true">' +
        '<div class="dsb-legal-hd"><b class="dsb-legal-tt"></b><button class="dsb-legal-x" type="button" aria-label="关闭">×</button></div>' +
        '<div class="dsb-legal-bd"></div></div>';
      legalEl.addEventListener("click", function (ev) {
        var t = ev.target;
        if (t === legalEl || (t.classList && t.classList.contains("dsb-legal-x"))) legalEl.style.display = "none";
      });
      document.addEventListener("keydown", function (ev) {
        if (ev.key === "Escape" && legalEl && legalEl.style.display === "flex") legalEl.style.display = "none";
      });
      document.body.appendChild(legalEl);
    }
    legalEl.querySelector(".dsb-legal-tt").textContent = doc.title;
    legalEl.querySelector(".dsb-legal-bd").textContent = doc.body;
    legalEl.style.display = "flex";
  }
  /* ── new26 登录页：协议必须打钩（两行：① [✓] 我已阅读并同意 ② 《用户协议》和《隐私协议》）── */
  function injectLoginLegal() {
    var card = q(".login-card");
    if (!card || q(".dsb-legal", card)) return;
    var div = document.createElement("div");
    div.className = "dsb-legal";
    div.innerHTML =
      '<label class="dsb-ck-wrap"><input type="checkbox" class="dsb-ck-in dsb-legal-ck"><i class="dsb-ck-box"></i><span class="dsb-ck-tx">我已阅读并同意</span></label>' +
      '<div class="dsb-legal-links"><a data-legal="user">《用户协议》</a><em>和</em><a data-legal="privacy">《隐私协议》</a></div>' +
      '<div class="dsb-legal-warn" role="alert"></div>';
    var btn = q(".login-btn", card);
    if (btn && btn.parentNode) btn.parentNode.insertBefore(div, btn.nextSibling);
    else card.appendChild(div);
    var ck = q(".dsb-legal-ck", div);
    function sync() {
      var on = !!(ck && ck.checked);
      card.classList.toggle("dsb-legal-off", !on);
      if (on) { div.classList.remove("is-warn"); var w = q(".dsb-legal-warn", div); if (w) w.textContent = ""; }
    }
    if (ck) ck.addEventListener("change", sync);
    sync();
    div.addEventListener("click", function (ev) {
      var t = ev.target && ev.target.getAttribute && ev.target.getAttribute("data-legal");
      if (!t) return;
      ev.preventDefault();
      openLegal(t);
    });
  }

  /* ── new26 登录页：记住账号（长期）/ 密码（7 天）── */
  var REMEMBER_KEY = "dsb-login-remember";
  var PWD_TTL = 7 * 24 * 3600 * 1000;
  function readRemember() {
    try { var o = JSON.parse(localStorage.getItem(REMEMBER_KEY) || "null"); return o && typeof o === "object" ? o : {}; } catch (e) { return {}; }
  }
  function writeRemember(o) {
    try { if (o && (o.u || o.p)) localStorage.setItem(REMEMBER_KEY, JSON.stringify(o)); else localStorage.removeItem(REMEMBER_KEY); } catch (e) {}
  }
  function setValEl(el, v) {
    try {
      var d = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value");
      if (d && d.set) d.set.call(el, v); else el.value = v;
      el.dispatchEvent(new Event("input", { bubbles: true }));
    } catch (e) { try { el.value = v; } catch (e2) {} }
  }
  function injectLoginRemember() {
    var card = q(".login-card");
    if (!card || q(".dsb-rm", card)) return;
    var div = document.createElement("div");
    div.className = "dsb-rm";
    div.innerHTML = '<label class="dsb-ck-wrap"><input type="checkbox" class="dsb-ck-in dsb-rm-ck"><i class="dsb-ck-box"></i><span class="dsb-ck-tx">记住账号密码</span></label>' +
      '<span class="dsb-rm-tip">密码保留 7 天 · 账号长期记住</span>';
    var btn = q(".login-btn", card);
    if (btn && btn.parentNode) btn.parentNode.insertBefore(div, btn);
    else card.appendChild(div);
  }
  function fillLoginRemember() {
    var card = q(".login-card");
    if (!card || card.getAttribute("data-dsb-fill") === "1") return;
    card.setAttribute("data-dsb-fill", "1");
    var mem = readRemember();
    var ins = qa(".login-input", card);
    if (!mem.u || ins.length < 2) return;
    if (!ins[0].value) setValEl(ins[0], mem.u);
    if (mem.p && mem.pexp && Date.now() < mem.pexp) {
      setValEl(ins[1], mem.p);
      var ck = q(".dsb-rm-ck", card);
      if (ck) ck.checked = true;
    } else if (mem.p) {
      writeRemember({ u: mem.u, t: mem.t }); /* 密码过期：清掉密码，账号仍留 */
    }
  }
  var loginWatch = 0;
  function watchLoginOutcome(card, pend) {
    if (loginWatch) clearInterval(loginWatch);
    var t0 = Date.now();
    loginWatch = setInterval(function () {
      if (!document.contains(card)) {
        clearInterval(loginWatch); loginWatch = 0;
        var o = { u: pend.u, t: Date.now() };
        if (pend.keep && pend.p) { o.p = pend.p; o.pexp = Date.now() + PWD_TTL; }
        writeRemember(o); /* 登录成功：账号永久记，勾了「记住账号密码」才存密码（7 天） */
        return;
      }
      var er = q(".login-err", card);
      if (er && txt(er)) {
        clearInterval(loginWatch); loginWatch = 0;
        if (pend.u) writeRemember({ u: pend.u, t: Date.now() }); /* 失败：只记账号，不存密码 */
        return;
      }
      if (Date.now() - t0 > 20000) { clearInterval(loginWatch); loginWatch = 0; }
    }, 240);
  }
  function loginWarn(card) {
    var lg = q(".dsb-legal", card);
    if (!lg) return;
    lg.classList.add("is-warn");
    var w = q(".dsb-legal-warn", lg);
    if (w) w.textContent = "请先勾选同意《用户协议》和《隐私协议》";
    void lg.offsetWidth;
  }
  function loginCardOf(node) {
    if (!node || !node.closest) return null;
    var card = node.closest(".login-card");
    return card || null;
  }
  /* 捕获阶段拦登录：① 未勾协议 → 拦住并提示；② 已勾 → 记下输入，等登录结果落盘 */
  document.addEventListener("click", function (ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest(".login-btn") : null;
    var card = btn ? loginCardOf(btn) : null;
    if (!card) return;
    var ck = q(".dsb-legal-ck", card);
    if (ck && !ck.checked) {
      ev.preventDefault(); ev.stopPropagation();
      if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
      loginWarn(card);
      return;
    }
    var ins = qa(".login-input", card);
    var rm = q(".dsb-rm-ck", card);
    watchLoginOutcome(card, {
      u: ins[0] ? String(ins[0].value || "").trim() : "",
      p: ins[1] ? String(ins[1].value || "") : "",
      keep: !!(rm && rm.checked)
    });
  }, true);
  /* 回车提交同样要过勾 */
  document.addEventListener("keydown", function (ev) {
    if (ev.key !== "Enter" || !ev.target || !ev.target.closest) return;
    if (!ev.target.closest(".login-input")) return;
    var card = loginCardOf(ev.target);
    if (!card) return;
    var ck = q(".dsb-legal-ck", card);
    if (ck && !ck.checked) {
      ev.preventDefault(); ev.stopPropagation();
      if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
      loginWarn(card);
    }
  }, true);

  /* ── 任务完成右下角小弹窗（busy → idle 时触发） ── */
  var doneEl = null, doneTimer = 0, lastBusySeen = false, doneArmed = false;
  function lastAssistantBrief() {
    var list = qa(".chat .msg.assistant .msg-bubble");
    if (!list.length) return "";
    var t = txt(list[list.length - 1]);
    if (!t) return "";
    return t.length > 62 ? t.slice(0, 62) + "…" : t;
  }
  function showDone(brief) {
    if (!doneEl) {
      doneEl = document.createElement("div");
      doneEl.id = "dsb-done";
      doneEl.setAttribute("role", "status");
      doneEl.innerHTML = '<span class="dsb-done-ic">✓</span><span class="dsb-done-tx"><b>任务完成</b><span></span></span>';
      doneEl.addEventListener("click", function () { try { doneEl.classList.remove("is-on"); } catch (e) {} });
      document.body.appendChild(doneEl);
    }
    var sub = doneEl.querySelector(".dsb-done-tx span");
    if (sub) sub.textContent = brief || "豆芽已完成本轮任务";
    doneEl.classList.add("is-on");
    if (doneTimer) clearTimeout(doneTimer);
    doneTimer = setTimeout(function () { try { doneEl.classList.remove("is-on"); } catch (e) {} }, 4600);
  }
  function watchTaskDone(busy) {
    if (busy) { lastBusySeen = true; doneArmed = true; return; }
    if (lastBusySeen && doneArmed) {
      lastBusySeen = false; doneArmed = false;
      var brief = lastAssistantBrief();
      if (brief) showDone(brief);
      return;
    }
    lastBusySeen = false;
  }

  /* ── toast ─────────────────────────────────────────────── */
  function toast(msg) {
    if (!toastEl) {
      toastEl = document.createElement("div");
      toastEl.id = "dsb-toast";
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.classList.add("is-on");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { try { toastEl.classList.remove("is-on"); } catch (e) {} }, 2600);
  }

  /* ── 右侧会话面板 ─────────────────────────────────────── */
  function bodyHtml(d) {
    if (!d) return '<div class="dsb-st-empty">发一条消息后，这里会出现本会话的上下文占用、时间线与 Token 用量。</div>';
    var env = d.env || {};
    var ctx = d.ctx || {};
    var tl = d.timeline || {};
    var st = d.stats || {};
    var us = d.usage || {};
    var size = ctx.size || 0;
    var html = "";
    html += '<div class="dsb-st-sec">环境</div>';
    html += '<div class="dsb-st-row"><span class="dsb-st-k">本机</span><span class="dsb-st-v"></span></div>';
    html += '<div class="dsb-st-row"><span class="dsb-st-k">workspace</span><span class="dsb-st-v dsb-st-path" title="' + esc(env.workspace || "") + '">' + esc(env.workspace || "—") + "</span></div>";
    html += row("模式", (env.mode || "标准模式") + (env.model ? " · " + env.model : ""));

    html += '<div class="dsb-st-sec">上下文<span class="dsb-st-sec-r">' + esc(pctStr(ctx.used, size)) + "</span></div>";
    html += '<div class="dsb-st-ctx">' + esc(fmtTok(ctx.used || 0)) + " / " + esc(fmtTok(size || 0)) + " tokens</div>";
    html += '<div class="dsb-st-bar"><span style="width:' + Math.max(0, Math.min(100, Number(ctx.pct) || 0)) + '%"></span></div>';
    if (ctx.estimated) html += '<div class="dsb-st-note">未拿到 usage，分项为按内容估算</div>';
    var items = Array.isArray(ctx.items) ? ctx.items : [];
    for (var i = 0; i < items.length; i++) html += row(items[i].label, fmtTok(items[i].tokens), pctStr(items[i].tokens, size));
    html += row("剩余空间", fmtTok(ctx.free || 0), pctStr(ctx.free || 0, size));

    html += '<div class="dsb-st-sec">时间线</div>';
    html += '<div class="dsb-st-line"><b>' + (Number(tl.tools) || 0) + "</b> 工具 · <b>" + (Number(tl.commands) || 0) + "</b> 命令 · <b>" + (Number(tl.skills) || 0) + "</b> 技能 · <b>" + (Number(tl.agents) || 0) + "</b> 子 Agent</div>";

    html += '<div class="dsb-st-sec">会话统计</div>';
    html += '<div class="dsb-st-grid">' +
      '<div class="dsb-st-cell"><i>回合</i><b>' + (Number(st.turns) || 0) + "</b></div>" +
      '<div class="dsb-st-cell"><i>步骤</i><b>' + (Number(st.steps) || 0) + "</b></div>" +
      '<div class="dsb-st-cell"><i>输出速度</i><b>' + (st.outputSpeed ? st.outputSpeed + " tok/s" : "—") + "</b></div>" +
      '<div class="dsb-st-cell"><i>首 token 平均</i><b>' + fmtDur(st.firstTokenMs) + "</b></div>" +
      '<div class="dsb-st-cell"><i>模型用时</i><b>' + fmtDur(st.llmMs) + "</b></div>" +
      '<div class="dsb-st-cell"><i>工具调用用时</i><b>' + fmtDur(st.toolMs) + "</b></div>" +
      "</div>";

    html += '<div class="dsb-st-sec">Token 用量</div>';
    html += '<div class="dsb-st-cost">' +
      "<div><i>费用</i><b>" + (us.priced === false ? "未定价" : esc(us.currency || "¥") + (Number(us.cost) || 0).toFixed(4)) + "</b></div>" +
      "<div><i>缓存命中</i><b>" + (Number(us.cacheHitPct) || 0) + "%</b></div>" +
      "</div>";
    html += row("未缓存输入", fmtTok(us.uncachedInput) + " tok");
    html += row("缓存读取", fmtTok(us.cacheRead) + " tok");
    html += row("缓存写入", (Number(us.cacheWrite) || 0) + " tok");
    html += row("输出", fmtTok(us.output) + " tok");
    return html;
  }
  function row(label, value, tail) {
    return '<div class="dsb-st-row"><span class="dsb-st-k">' + esc(label) + '</span><span class="dsb-st-v">' + esc(value) + (tail ? "<i>" + esc(tail) + "</i>" : "") + "</span></div>";
  }
  function renderBody(d) {
    if (!bodyEl) return;
    bodyEl.innerHTML = bodyHtml(d);
  }

  function build() {
    if (botEl) return;
    botEl = document.createElement("div");
    botEl.id = BOT_ID;
    botEl.innerHTML =
      '<div class="dsb-avatar" title="DOUYA 星球 · 点我一下">' + petHtml(38, "") + '<span class="dsb-avatar-dot"></span></div>' +
      '<div class="dsb-status"><span class="dsb-status-dot"></span><span class="dsb-status-text">待命</span></div>' +
      '<button type="button" id="dsb-perm" class="dsb-perm" title="点击切换：默认沙箱 / 完全访问">沙箱</button>';
    document.body.appendChild(botEl);
    statusTextEl = botEl.querySelector(".dsb-status-text");
    var permBtn = botEl.querySelector("#dsb-perm");
    if (permBtn) permBtn.addEventListener("click", function (ev) {
      ev.preventDefault();
      var ob = q("[data-chat-permission-toggle]");
      if (ob) ob.click();
      else toast("当前页面没有权限开关");
      setTimeout(function () { lastSig = ""; render(); }, 60);
    });

    pillEl = document.createElement("button");
    pillEl.id = PILL_ID;
    pillEl.type = "button";
    pillEl.textContent = "◧ 用量";
    pillEl.title = "会话面板：上下文 / 时间线 / 会话统计 / Token 用量";
    pillEl.addEventListener("click", function () {
      openState = true;
      setLS("dsb-stats-open", "1");
      lastSig = "";
      render();
    });
    document.body.appendChild(pillEl);

    panelEl = document.createElement("div");
    panelEl.id = PANEL_ID;
    panelEl.innerHTML =
      '<div class="dsb-st-head"><span class="dsb-st-title">会话面板</span><button class="dsb-st-x" type="button" title="收起">×</button></div>' +
      '<div class="dsb-st-body"></div>';
    document.body.appendChild(panelEl);
    bodyEl = panelEl.querySelector(".dsb-st-body");
    panelEl.querySelector(".dsb-st-x").addEventListener("click", function () {
      openState = false;
      setLS("dsb-stats-open", "0");
      lastSig = "";
      render();
    });
  }

  /* ── 左侧栏 ───────────────────────────────────────────── */
  function buildSide() {
    if (sideEl) return;
    sideEl = document.createElement("aside");
    sideEl.id = SIDE_ID;
    var navHtml = NAV.map(function (n) {
      return '<button type="button" class="dsb-nav" data-nav="' + n.k + '">' + IC[n.ic] + "<span>" + esc(n.label) + "</span></button>";
    }).join("");
    sideEl.innerHTML =
      '<div class="dsb-side-brand" data-act="home" title="回到对话">' +
        '<span class="dsb-side-logo dsb-side-pet">' + petHtml(26, "dsb-pet-static") + "</span>" +
        '<span class="dsb-side-name">DOUYA<i>3.0</i></span>' +
        '<button type="button" class="dsb-side-tool" data-act="settings" title="设置">' + IC.gear + "</button>" +
      "</div>" +
      '<button type="button" class="dsb-side-new" data-act="new">' + IC.rocket + "<span>新会话</span></button>" +
      '<nav class="dsb-side-nav">' + navHtml + "</nav>" +
      // 工作模式（开发项目 / 开发会话）：原 .dw-side 整块隐藏，列表镜像到这里，按钮代理点击隐藏块里的真按钮
      '<div class="dsb-side-wk" id="dsb-side-wk">' +
        '<div class="dsb-ws-head"><span class="dsb-ws-title">开发项目</span><button type="button" class="dsb-wk-add" data-wk-add="proj" title="添加项目">+</button></div>' +
        '<div class="dsb-wk-list" id="dsb-wk-projs"></div>' +
        '<div class="dsb-ws-head dsb-wk-sesshead"><span class="dsb-ws-title">开发会话</span><button type="button" class="dsb-wk-add" data-wk-add="sess" title="新建开发会话">+</button></div>' +
        '<div class="dsb-wk-list" id="dsb-wk-sess"></div>' +
      "</div>" +
      '<div class="dsb-side-ws">' +
        '<div class="dsb-ws-head"><span class="dsb-ws-title">工作区</span><button type="button" class="dsb-ws-toggle" data-act="ws-toggle" title="收起 / 展开历史记录">' + IC.chev + "</button></div>" +
        // [new32] 工作区类型：企业（需填企业名称检索建档）/ 个人（不需要档案）
        '<div class="dsb-ws-kind" id="dsb-ws-kind"><button type="button" class="dsb-ws-kind-b is-on" data-wsk="company">🏢 企业</button><button type="button" class="dsb-ws-kind-b" data-wsk="personal">👤 个人</button></div>' +
        '<div class="dsb-ws-search"><span class="dsb-ws-search-ic">' + IC.search + '</span><input id="dsb-ws-input" type="text" placeholder="搜索会话" autocomplete="off" spellcheck="false"/></div>' +
        '<button type="button" class="dsb-ws-cur" data-act="ws-info" title="查看企业信息（企业档案 / 企业方向 / 目标KPI）"><span class="dsb-ws-cur-ic">🪐</span><span class="dsb-ws-cur-name"></span><span class="dsb-ws-count"></span><span class="dsb-ws-caret">' + IC.chev + "</span></button>" +
        '<div class="dsb-sess-list" id="dsb-sess-list"></div>' +
      "</div>";
    document.body.appendChild(sideEl);
    sessListEl = q("#dsb-sess-list", sideEl);
    searchInput = q("#dsb-ws-input", sideEl);
    wsCurEl = q(".dsb-ws-cur-name", sideEl);
    wkEl = q("#dsb-side-wk", sideEl);
    wkProsEl = q("#dsb-wk-projs", sideEl);
    wkSessEl = q("#dsb-wk-sess", sideEl);

    sideEl.addEventListener("click", function (ev) {
      var t = ev.target && ev.target.closest ? ev.target.closest("[data-act],[data-nav],[data-sess-op],[data-sess],[data-wsk],[data-wk-proj],[data-wk-proj-del],[data-wk-sess],[data-wk-sess-del],[data-wk-add]") : null;
      if (!t) return;
      if (t.hasAttribute("data-wsk")) { setWsKind(t.getAttribute("data-wsk")); return; }
      if (t.hasAttribute("data-sess-op")) { sessOp(t.getAttribute("data-sess-op"), t.getAttribute("data-key") || "", t); return; }
      if (t.hasAttribute("data-wk-add")) { wkAdd(t.getAttribute("data-wk-add")); return; }
      if (t.hasAttribute("data-wk-proj-del")) { wkHit("proj", t.getAttribute("data-wk-proj-del"), true); return; }
      if (t.hasAttribute("data-wk-sess-del")) { wkHit("sess", t.getAttribute("data-wk-sess-del"), true); return; }
      if (t.hasAttribute("data-wk-proj")) { wkHit("proj", t.getAttribute("data-wk-proj"), false); return; }
      if (t.hasAttribute("data-wk-sess")) { wkHit("sess", t.getAttribute("data-wk-sess"), false); return; }
      if (t.hasAttribute("data-act")) { doAct(t.getAttribute("data-act")); return; }
      if (t.hasAttribute("data-nav")) { doNav(t.getAttribute("data-nav")); return; }
      if (t.hasAttribute("data-sess")) {
        var key = t.getAttribute("data-key") || "";
        var hit = function () {
          var list = hiddenSess();
          var real = list.filter(function (el) { return (el.getAttribute("data-task-key") || "") === key; })[0] || list[Number(t.getAttribute("data-sess"))];
          if (real) real.click();
        };
        // [new28] 先关掉盖在上面的页面（插件/媒体报价/思维导图…）再点，否则 React 在背后换了会话用户看不见
        closePage();
        if (q(".task-center")) hit();
        else goWorkbench(hit);
      }
    });
    searchInput.addEventListener("input", applyFilter);
    searchInput.addEventListener("keydown", function (ev) { if (ev.key === "Escape") setSearchOpen(false); });
  }

  function setSearchOpen(on) {
    if (!sideEl) return;
    sideEl.classList.toggle("is-search", !!on);
    if (on && searchInput) { try { searchInput.focus(); searchInput.select(); } catch (e) {} }
    if (!on && searchInput) { searchInput.value = ""; applyFilter(); }
    setNavActive(on ? "search" : "");
  }
  function applyFilter() {
    if (!sessListEl) return;
    var kw = String((searchInput && searchInput.value) || "").trim().toLowerCase();
    qa(".dsb-sess", sessListEl).forEach(function (el) {
      var name = String(el.getAttribute("title") || "").toLowerCase();
      var row = el.closest(".dsb-sess-row") || el;
      row.classList.toggle("is-hide", !!kw && name.indexOf(kw) < 0);
    });
  }

  function hiddenDrawer() { return q(".sidebar-drawer"); }
  function hiddenSess() {
    var list = hiddenDrawer();
    if (!list) return [];
    return qa(".tc-item", list).filter(function (el) { return el.getAttribute("data-task-kind") !== "auto"; });
  }
  var lastSessHtml = "";
  function syncSessions() {
    if (!sessListEl) return;
    var items = hiddenSess();
    // [new28] 媒体报价/思维导图等模块页整个没有 .sidebar-drawer 抽屉：别把工作区清成「还没有会话」，保留最后一次真实列表
    if (!items.length && lastSessHtml && !hiddenDrawer()) {
      if (sessListEl.innerHTML !== lastSessHtml) sessListEl.innerHTML = lastSessHtml;
      applyFilter();
      return;
    }
    // [new32] 归档 = 本地把会话 key 收进 douya-chat-archived（隐藏抽屉里的会话本身不动，随时可恢复）
    var archived = archGet();
    var alive = {};
    items.forEach(function (el) { var k = el.getAttribute("data-task-key") || ""; if (k) alive[k] = 1; });
    var archAlive = archived.filter(function (k) { return !!alive[k]; });
    if (archAlive.length !== archived.length) { archived = archAlive; archSet(archived); }
    var sig = "A:" + archived.join(",") + "\n" + items.map(function (el) {
      return (el.getAttribute("data-task-key") || "") + "|" + (el.classList.contains("active") ? "1" : "0") + "|" + txt(q(".tc-name", el)) + "|" + txt(q(".tc-time", el));
    }).join("\n");
    if (sig === sessSig) return;
    sessSig = sig;
    var shown = [];
    items.forEach(function (el, i) {
      var k = el.getAttribute("data-task-key") || "";
      if (archived.indexOf(k) >= 0) return;
      var kind0 = el.getAttribute("data-task-kind") || "chat";
      var nm0 = txt(q(".tc-name", el));
      if (kind0 === "chat" && (!nm0 || nm0 === "新对话")) return; // new39 · 空草稿不进侧栏
      shown.push({ el: el, i: i, key: k });
    });
    var wsCount = q(".dsb-ws-count", sideEl);
    if (wsCount) wsCount.textContent = shown.length ? String(shown.length) : "";
    var html = "";
    shown.forEach(function (it) {
      var el = it.el;
      var kind = el.getAttribute("data-task-kind") || "chat";
      var name = txt(q(".tc-name", el)) || "未命名";
      var time = txt(q(".tc-time", el));
      var active = el.classList.contains("active");
      html += '<div class="dsb-sess-row">' +
        '<button type="button" class="dsb-sess' + (active ? " is-on" : "") + '" data-sess="' + it.i + '" data-key="' + esc(it.key) + '" title="' + esc(name) + '">' +
        '<span class="dsb-sess-dot dsb-sess-' + esc(kind) + '"></span>' +
        '<span class="dsb-sess-name">' + esc(name) + "</span>" +
        '<span class="dsb-sess-time">' + esc(time) + "</span></button>" +
        '<span class="dsb-sess-ops">' +
        '<button type="button" class="dsb-sess-op" data-sess-op="arch" data-key="' + esc(it.key) + '" title="归档这条对话（从列表收起，可恢复）">归档</button>' +
        '<button type="button" class="dsb-sess-op is-del" data-sess-op="del" data-key="' + esc(it.key) + '" title="删除这条对话">删除</button>' +
        "</span></div>";
    });
    if (!html) html = '<div class="dsb-sess-empty">还没有会话，点上面「新会话」开始</div>';
    if (archived.length) html += '<button type="button" class="dsb-sess-archbar" data-sess-op="arch-open">已归档 ' + archived.length + " 条 · 查看 / 恢复</button>";
    if (items.length) lastSessHtml = html;
    sessListEl.innerHTML = html;
    applyFilter();
  }
  function currentCompany() {
    try {
      var cur = JSON.parse(getLS("douya-current-company", "null"));
      var list = JSON.parse(getLS("douya-companies", "[]")) || [];
      if (cur && typeof cur === "object" && cur.id) return { id: cur.id, name: cur.name || "" };
      var cid = typeof cur === "string" ? cur : "";
      var f = list.filter(function (c) { return c && c.id === cid; })[0];
      if (f) return { id: f.id, name: f.name || "" };
      if (list[0]) return { id: list[0].id, name: list[0].name || "" };
      var ws = JSON.parse(getLS("douya-workspaces", "[]")) || [];
      return { id: "", name: (ws[0] && ws[0].name) || "我的工作区" };
    } catch (e) {
      return { id: "", name: "" };
    }
  }
  function wsKind() { return getLS("douya-ws-kind", "company") === "personal" ? "personal" : "company"; }
  function setWsKind(k) {
    setLS("douya-ws-kind", k === "personal" ? "personal" : "company");
    lastWsName = "";
    syncCompany();
    if (pageKey === "brain") pageBrain();
  }
  function syncCompany() {
    if (sideEl) qa(".dsb-ws-kind-b", sideEl).forEach(function (b) { b.classList.toggle("is-on", b.getAttribute("data-wsk") === wsKind()); });
    if (!wsCurEl) return;
    var kind = wsKind();
    var c = currentCompany();
    var name = kind === "personal" ? "个人工作区" : (c.name || "未命名企业");
    var ic = sideEl && q(".dsb-ws-cur-ic", sideEl);
    if (ic) { var wantIc = kind === "personal" ? "👤" : "🪐"; if (ic.textContent !== wantIc) ic.textContent = wantIc; }
    if (name !== lastWsName) { lastWsName = name; wsCurEl.textContent = name; wsCurEl.title = kind === "personal" ? "个人工作区（不需要企业档案）" : name + " · 点击查看企业信息"; }
  }

  function setNavActive(k) {
    if (!sideEl || k === lastNav) return;
    lastNav = k;
    qa(".dsb-nav", sideEl).forEach(function (b) { b.classList.toggle("is-on", b.getAttribute("data-nav") === k); });
  }
  function reflectModuleNav() {
    var mc0 = q(".module-card.active");
    var mod0 = mc0 ? mc0.getAttribute("data-module") : "";
    try {
      document.body.classList.toggle("dsb-mod-media", mod0 === "newmedia");
      document.body.classList.toggle("dsb-mod-mindmap", mod0 === "mindmap");
    } catch (e) {}
    if (pageKey) return;
    var mc = mc0;
    var mod = mod0;
    if (mod === "mindmap") setNavActive("mindmap");
    else if (mod === "newmedia") setNavActive("media");
    else if (!sideEl.classList.contains("is-search")) setNavActive("");
  }

  /* 模块页（思维导图 / 媒体报价）没有 .task-center 抽屉：先回 workbench 再动作 */
  function goWorkbench(cb) {
    // [new28] 回工作台 = 先关掉页面盖层（之前页面开着时直接 cb，盖层没关）
    closePage();
    if (q(".task-center")) { if (cb) cb(); return; }
    var w = q('.module-card[data-module="workbench"]');
    if (!w) { toast("回不到对话页（找不到入口）"); return; }
    w.click();
    setTimeout(function () {
      if (!q(".task-center")) {
        var d = qa(".scope-switch-btn").filter(function (x) { return txt(x) === "对话"; })[0];
        if (d) d.click();
      }
      if (cb) setTimeout(cb, 500);
    }, 380);
  }

  /* ── 工作模式（「工作」tab）───────────────────────────────
     原布局是 .dw-side(250px) + .dw-main 左右两栏。这里把 .dw-side 整块藏掉（CSS），
     把「开发项目 / 开发会话」镜像到 #dsb-side 底部；点击时去点隐藏块里的真按钮，
     React 状态照旧由它自己管，不搬 DOM 节点（搬了 React 卸载时会 removeChild 报错）。 */
  function syncWorkSide() {
    var ds = q(".dw-side");
    var on = !!ds;
    if (on !== workOn) {
      workOn = on;
      try { document.body.classList.toggle("dsb-mode-work", on); } catch (e) {}
      wkSig = "";
    }
    if (!wkEl) return;
    if (!on) return;
    var projs = qa(".dw-proj", ds), sess = qa(".session-item", ds);
    var sig = "P" + projs.map(function (el) {
      return (el.classList.contains("active") ? "1" : "0") + "|" + txt(q(".dw-proj-name", el)) + "|" + txt(q(".dw-proj-meta", el)) + "|" + (el.getAttribute("title") || "");
    }).join("\u0001") + "S" + sess.map(function (el) {
      return (el.classList.contains("active") ? "1" : "0") + "|" + txt(q(".session-name", el));
    }).join("\u0001");
    if (sig === wkSig) return;
    wkSig = sig;
    var ph = "";
    if (!projs.length) ph = '<div class="dsb-sess-empty">还没有项目，点右上「+」选一个小程序 / 网页目录</div>';
    else projs.forEach(function (el, i) {
      ph += '<div class="dsb-wk-item dsb-wk-projitem' + (el.classList.contains("active") ? " is-on" : "") + '" data-wk-proj="' + i + '" title="' + esc(el.getAttribute("title") || "") + '">' +
        '<span class="dsb-wk-ico">' + esc(txt(q(".dw-proj-icon", el)) || "📁") + "</span>" +
        '<span class="dsb-wk-body"><span class="dsb-wk-name">' + esc(txt(q(".dw-proj-name", el)) || "未命名") + '</span><span class="dsb-wk-meta">' + esc(txt(q(".dw-proj-meta", el))) + "</span></span>" +
        '<button type="button" class="dsb-wk-del" data-wk-proj-del="' + i + '" title="移除项目">×</button></div>';
    });
    wkProsEl.innerHTML = ph;
    var sh = "";
    if (!sess.length) sh = '<div class="dsb-sess-empty">还没有开发会话，点右上「+」新建</div>';
    else sess.forEach(function (el, i) {
      var nm = txt(q(".session-name", el)) || "未命名";
      sh += '<div class="dsb-wk-item' + (el.classList.contains("active") ? " is-on" : "") + '" data-wk-sess="' + i + '" title="' + esc(el.getAttribute("title") || nm) + '">' +
        '<span class="dsb-wk-dot"></span><span class="dsb-wk-name">' + esc(nm) + "</span>" +
        '<button type="button" class="dsb-wk-del" data-wk-sess-del="' + i + '" title="删除会话">×</button></div>';
    });
    wkSessEl.innerHTML = sh;
  }
  function wkHit(kind, idx, del) {
    // [new28] 点开发项目/开发会话前同样先关页面盖层
    closePage();
    var ds = q(".dw-side");
    if (!ds) return;
    var list = qa(kind === "proj" ? ".dw-proj" : ".session-item", ds);
    var el = list[Number(idx)];
    if (!el) return;
    var btn = del ? q(kind === "proj" ? ".dw-proj-del" : ".dw-sess-del", el) : el;
    if (btn) btn.click();
    wkSig = "";
    schedule();
  }
  function wkAdd(what) {
    var ds = q(".dw-side");
    if (!ds) return;
    var b = q(what === "proj" ? ".sidebar-header .ant-btn" : ".dw-sess-head .ant-btn", ds);
    if (b) b.click(); else toast("没找到新建入口（开发页还没加载完）");
  }

  function doAct(act) {
    if (act === "home") { closePage(); goWorkbench(); return; }
    if (act === "new") {
      if (q(".dw-side")) { closePage(); wkAdd("sess"); return; }
      goWorkbench(function () {
        var b = q(".sidebar-drawer .sidebar-header .ant-btn");
        if (b) { b.click(); closePage(); }
        else toast("没找到新建入口（侧栏还没加载完）");
      });
      return;
    }
    if (act === "settings") {
      dropEmptyChat(true);
      var s = q('[data-topbar="settings"]');
      if (s) s.click();
      return;
    }
    // [new32] 点公司名 = 打开企业信息页（企业档案 / 企业方向 / 目标KPI / 检索建档）
    if (act === "ws-info") { openPage("brain"); return; }
    if (act === "ws-toggle") {
      // [new28] 点左下方公司名 / 小箭头 = 展开工作区并跳回「你的任务」，不再「再点一下反而收起」
      sideOpen = true;
      setLS("dsb-side-ws", "1");
      closePage();
      if (sideEl) sideEl.classList.remove("is-collapsed");
      sessSig = "";
      syncSessions();
      var wc = q(".module-card[data-module=\"workbench\"]");
      if (!wc || !wc.classList.contains("active")) goWorkbench();
      return;
    }
  }

  function doNav(k) {
    if (k !== "search") dropEmptyChat(true);
    if (k === "search") { setSearchOpen(!sideEl.classList.contains("is-search")); return; }
    if (k === "plugins" || k === "market" || k === "auto" || k === "im" || k === "ctx" || k === "brain") { openPage(k); return; }
    if (k === "mindmap") {
      var m = q('.module-card[data-module="mindmap"]');
      if (m) { closePage(); m.click(); lastNav = ""; reflectModuleNav(); }
      else toast("思维导图页面没挂上（模块表缺失）");
      return;
    }
    if (k === "media") {
      var n = q('.module-card[data-module="newmedia"]');
      if (n) { closePage(); n.click(); lastNav = ""; reflectModuleNav(); }
      else toast("媒体报价页面没挂上（模块表缺失）");
      return;
    }
  }

  /* ── 页内全屏面板 #dsb-page ───────────────────────────── */
  function buildPage() {
    if (pageEl) return;
    pageEl = document.createElement("div");
    pageEl.id = PAGE_ID;
    pageEl.innerHTML =
      '<div class="dsb-pg-head"><span class="dsb-pg-title"></span><button type="button" class="dsb-pg-x" title="关闭 (Esc)">' + IC.close + "</button></div>" +
      '<div class="dsb-pg-body"></div>';
    document.body.appendChild(pageEl);
    pageTitleEl = q(".dsb-pg-title", pageEl);
    pageBodyEl = q(".dsb-pg-body", pageEl);
    q(".dsb-pg-x", pageEl).addEventListener("click", closePage);
    pageBodyEl.addEventListener("click", function (ev) {
      var t = ev.target;
      if (!t || !t.closest) return;
      // new44：安装按钮必须抢在 data-home（点卡片开外链）前面拦下来，否则点「安装」会去开浏览器
      var instBtn = t.closest("[data-install]");
      if (instBtn) { ev.preventDefault(); ev.stopPropagation(); mktStartInstall(instBtn); return; }
      var row = t.closest("[data-home]");
      if (row) {
        var home = row.getAttribute("data-home");
        if (home && window.api && window.api.openExternal) window.api.openExternal(home);
        return;
      }
      var go = t.closest("[data-go]");
      if (go) {
        var g = go.getAttribute("data-go");
        if (g === "brain-run") brainRun();
        else if (g === "reload") location.reload();
        else if (g === "init-probe") initLoad(true);
        else if (g === "init-install") initInstall();
        else if (g === "init-apply") initApply();
        else if (g === "init-test") initTestRoute();
        else if (g === "init-direct") initTestDirect();
        else if (g === "init-save-wanx") initSaveWanx();
        else if (g === "init-open-wanx") initOpenWanx();
        return;
      }
      var wk = t.closest("[data-wsk]");
      if (wk) { setWsKind(wk.getAttribute("data-wsk")); return; }
      pageClick(t);
    });
    pageBodyEl.addEventListener("input", function (ev) {
      var t = ev.target;
      if (!t) return;
      if (t.id === "dsb-mkt-q") {
        mkState.q = String(t.value || "").trim();
        if (mkState.timer) clearTimeout(mkState.timer);
        mkState.timer = setTimeout(function () { marketLoad(false); }, 260);
      }
    });
    pageBodyEl.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter" && ev.target && ev.target.id === "dsb-br-in") { ev.preventDefault(); brainRun(); }
    });
    document.addEventListener("keydown", function (ev) {
      if (ev.key !== "Escape") return;
      if (autoState.modalEl) { closeAutoModal(); return; }
      if (archState.el) { closeArch(); return; }
      if (pageKey) closePage();
    });
  }

  var PAGE_TITLES = { plugins: "插件", market: "插件市场", auto: "自动化任务", im: "IM机器人", ctx: "上下文洞察", brain: "企业大脑", init: "模型接入" };

  function openPage(key) {
    dropEmptyChat(true);
    buildPage();
    if (pageKey && pageKey !== key) cleanupAutoModal();
    pageKey = key;
    pageTitleEl.textContent = PAGE_TITLES[key] || key;
    pageEl.classList.toggle("dsb-page-wide", key === "ctx" || key === "market");
    pageEl.classList.add("is-on");
    try { document.body.classList.add("dsb-page-on"); } catch (e) {}
    pageBodyEl.innerHTML = "";
    pageBodyEl.scrollTop = 0;
    setNavActive(key === "brain" ? "brain" : key);
    if (key === "plugins") pagePlugins();
    else if (key === "market") pageMarket();
    else if (key === "auto") pageAuto();
    else if (key === "im") pageIm();
    else if (key === "ctx") pageCtx();
    else if (key === "brain") pageBrain();
    else if (key === "init") pageInit();
  }
  function closePage() {
    if (!pageEl || !pageKey) return;
    cleanupAutoModal();
    pageKey = "";
    pageEl.classList.remove("is-on", "dsb-page-wide");
    try { document.body.classList.remove("dsb-page-on"); } catch (e) {}
    pageBodyEl.innerHTML = "";
    lastNav = "";
    reflectModuleNav();
  }

  function invokeDsh(ch, arg) {
    try {
      if (!window.api || typeof window.api.invoke !== "function") return Promise.resolve({ ok: false, error: "window.api.invoke 不可用" });
      return Promise.resolve(window.api.invoke(ch, arg)).catch(function (e) { return { ok: false, error: String((e && e.message) || e) }; });
    } catch (e) {
      return Promise.resolve({ ok: false, error: String((e && e.message) || e) });
    }
  }
  function errText(e) {
    return String((e && e.message) || e || "未知错误").replace(/^Error invoking remote method '[^']+':\s*/, "").replace(/^Error:\s*/, "");
  }

  /* ══════════════ 插件 ══════════════ */
  function pagePlugins() {
    pageBodyEl.innerHTML = '<div class="dsb-pg-load">正在读 dsh 已装插件…</div>';
    invokeDsh("dsh:plugins", null).then(function (r) {
      if (pageKey !== "plugins") return;
      if (!r || !r.ok) { pageBodyEl.innerHTML = '<div class="dsb-pg-err">读取失败：' + esc((r && r.error) || "未知错误") + "</div>"; return; }
      var html = '<div class="dsb-pg-note">已装 <b>' + r.plugins.length + "</b> 个插件</div>";
      html += '<div class="dsb-pg-list">';
      r.plugins.forEach(function (p) {
        html += '<div class="dsb-pl-row"><div class="dsb-pl-top"><span class="dsb-pl-name">' + esc(p.name) + '</span><span class="dsb-pl-ver">v' + esc(p.version || "?") + "</span></div>" +
          (p.desc ? '<div class="dsb-pl-desc">' + esc(p.desc) + "</div>" : "") + "</div>";
      });
      html += "</div>";
      if (r.skills && r.skills.length) {
        html += '<div class="dsb-pg-sec">豆芽自带技能 · ' + r.skills.length + ' 个</div><div class="dsb-chips">';
        r.skills.forEach(function (s) { html += '<span class="dsb-chip">' + esc(s) + "</span>"; });
        html += "</div>";
      }
      pageBodyEl.innerHTML = html;
    });
  }

  /* ══════════════ 插件市场（分类 + 发现/已安装 + 卡片） ══════════════ */
  var mkState = { q: "", cat: "", installed: false, timer: null, last: null };

  function pageMarket() {
    mkState.q = "";
    mkState.cat = "";
    mkState.installed = false;
    mkState.last = null;
    pageBodyEl.innerHTML =
      '<div class="dsb-mkt-tabs"><button type="button" class="dsb-mkt-tab is-on" data-mkt-tab="all">发现</button>' +
      '<button type="button" class="dsb-mkt-tab" data-mkt-tab="installed">已安装 <em id="dsb-mkt-inst-n"></em></button></div>' +
      '<div class="dsb-mkt-bar"><span class="dsb-ws-search-ic">' + IC.search + '</span><input id="dsb-mkt-q" type="text" placeholder="搜索插件，例如：通知、终端、记忆…" autocomplete="off" spellcheck="false"/></div>' +
      '<div class="dsb-mkt-cats" id="dsb-mkt-cats"></div>' +
      '<div id="dsb-mkt-res"><div class="dsb-pg-load">正在拉插件目录…</div></div>';
    marketLoad(true);
    if (mktPollT) clearTimeout(mktPollT);
    mktPollT = setTimeout(mktPoll, 600);
  }

  function marketLoad(first) {
    var res = q("#dsb-mkt-res", pageBodyEl);
    if (!res) return;
    if (first || !mkState.last) res.innerHTML = '<div class="dsb-pg-load">正在拉插件目录…</div>';
    else res.classList.add("is-loading");
    invokeDsh("dsh:market", { q: mkState.q, cat: mkState.cat, installed: mkState.installed, limit: 96 }).then(function (r) {
      if (pageKey !== "market") return;
      if (res) res.classList.remove("is-loading");
      if (!r || !r.ok) { if (res) res.innerHTML = '<div class="dsb-pg-err">插件目录拉取失败：' + esc((r && r.error) || "未知错误") + "</div>"; return; }
      mkState.last = r;
      renderMktCats(r);
      renderMktRes(r);
    });
  }

  function renderMktCats(r) {
    var box = q("#dsb-mkt-cats", pageBodyEl);
    var instN = q("#dsb-mkt-inst-n", pageBodyEl);
    if (instN) instN.textContent = String(r.installedCount || 0);
    if (!box) return;
    var total = r.cats.reduce(function (a, c) { return a + (c.count || 0); }, 0) || r.total || 0;
    var html = '<button type="button" class="dsb-mkt-cat' + (!mkState.cat ? " is-on" : "") + '" data-mkt-cat="">全部<em>' + (total >= 1000 ? (total / 1000).toFixed(1) + "k" : total) + "</em></button>";
    r.cats.forEach(function (c) {
      if (!c.count) return;
      html += '<button type="button" class="dsb-mkt-cat' + (mkState.cat === c.id ? " is-on" : "") + '" data-mkt-cat="' + esc(c.id) + '">' + esc(c.label) + "<em>" + c.count + "</em></button>";
    });
    box.innerHTML = html;
  }

  function renderMktRes(r) {
    var res = q("#dsb-mkt-res", pageBodyEl);
    if (!res) return;
    var html = '<div class="dsb-pg-note">' + (mkState.installed ? "已安装 " + r.shown + " 个" : "共 <b>" + r.total + "</b> 个 · 匹配 <b>" + r.matched + "</b>" + (r.shown < r.matched ? " · 显示 " + r.shown + " 个" : "")) +
      (r.stale ? " · 用的是本地缓存" : "") + "</div>";
    if (!r.items.length) {
      html += '<div class="dsb-pg-empty">' + (mkState.installed ? "当前筛选下没有已安装的插件" : "没有匹配的插件，换个关键词或分类试试") + "</div>";
    }
    html += '<div class="dsb-mkt-grid">';
    r.items.forEach(function (it) {
      html += '<div class="dsb-mkt-card" data-home="' + esc(it.home) + '" title="' + esc(it.home) + '">' +
        '<div class="dsb-mkt-top"><span class="dsb-mkt-name" title="' + esc(it.name) + '">' + esc(it.title || it.name) + "</span>" +
          (it.installed ? '<span class="dsb-mkt-inst">已安装</span>' : "") + "</div>" +
        '<div class="dsb-mkt-author">' + (it.author ? "@" + esc(it.author) + " · " : "") + esc(it.name) + "</div>" +
        '<div class="dsb-mkt-desc">' + esc(it.zh || it.en || "") + "</div>" +
        '<div class="dsb-mkt-foot">' +
          (it.catLabel ? '<span class="dsb-mkt-tag">' + esc(it.catLabel) + "</span>" : "") +
          (it.ver ? "<span>v" + esc(it.ver) + "</span>" : "") +
          (it.ts ? "<span>· " + esc(fmtDay(it.ts)) + "</span>" : "") +
          '<span class="dsb-mkt-ext">' + IC.ext + "</span>" +
          (it.installed ? "" : '<button type="button" class="dsb-mkt-btn" data-install="' + esc(it.name) + '" data-iver="' + esc(it.ver || "") + '">安装</button>') +
        "</div></div>";
    });
    html += "</div>";
    res.innerHTML = html;
  }

  /* ── 插件安装（new44 → new46）：多任务可排队、每个按钮独立状态、显示已装秒数，主进程不阻塞 ── */
  var mktSeen = {};       // jobId -> 已处理过完成/失败
  var mktMine = {};       // jobId -> 是我这次点的（用它来只 toast 自己点的）
  var mktPollT = null;

  function mktFindBtn(name) {
    if (!pageBodyEl) return null;
    var ls = pageBodyEl.querySelectorAll("[data-install]");
    for (var i = 0; i < ls.length; i++) if (ls[i].getAttribute("data-install") === name) return ls[i];
    return null;
  }
  function mktCardErr(name, why) {
    var b = mktFindBtn(name);
    if (!b) return;
    var card = b.closest(".dsb-mkt-card");
    if (!card) return;
    var old = card.querySelector(".dsb-mkt-err");
    if (old) old.remove();
    if (!why) return;
    var d = document.createElement("div");
    d.className = "dsb-mkt-err";
    d.textContent = String(why).slice(0, 200);
    card.appendChild(d);
  }
  function mktMark(name, cls, text, disabled) {
    var b = mktFindBtn(name);
    if (!b) return;
    b.classList.remove("is-busy", "is-wait", "is-err");
    if (cls) b.classList.add(cls);
    b.textContent = text;
    b.disabled = !!disabled;
  }
  function mktStartInstall(btn) {
    var name = btn.getAttribute("data-install") || "";
    var ver = btn.getAttribute("data-iver") || "";
    if (!name || btn.disabled) return;
    if (!window.api || typeof window.api.invoke !== "function") { toast("窗口接口不可用，装不了"); return; }
    btn.disabled = true;
    btn.classList.remove("is-err");
    btn.classList.add("is-wait");
    btn.textContent = "提交中…";
    mktCardErr(name, "");
    invokeDsh("dsh:pluginInstall", { name: name, version: ver }).then(function (r) {
      if (!r || !r.ok) {
        var why0 = (r && r.error) || "安装没起来";
        mktMark(name, "is-err", "安装失败，重试", false);
        var b0 = mktFindBtn(name); if (b0) b0.title = why0;
        mktCardErr(name, why0);
        toast(name + " " + why0);
        return;
      }
      if (r.id) mktMine[r.id] = 1;
      mktMark(name, "is-wait", "排队中…", true);
      if (mktPollT) clearTimeout(mktPollT);
      mktPollT = setTimeout(mktPoll, 700);
    });
  }
  function mktPoll() {
    mktPollT = null;
    if (pageKey !== "market") return;
    invokeDsh("dsh:pluginInstallList", null).then(function (r) {
      if (pageKey !== "market") return;
      var jobs = (r && r.ok && Array.isArray(r.jobs)) ? r.jobs : [];
      var live = 0, fresh = 0;
      jobs.forEach(function (j) {
        if (j.state === "queued") { live++; mktMark(j.name, "is-wait", "排队中…", true); return; }
        if (j.state === "running") { live++; mktMark(j.name, "is-busy", "安装中 " + Math.max(1, Math.round((j.ms || 0) / 1000)) + "s…", true); return; }
        if (mktSeen[j.id]) return;
        mktSeen[j.id] = 1;
        var mine = !!mktMine[j.id];
        if (j.state === "done") {
          mktCardErr(j.name, "");
          if (mine) toast(j.name + " 装好了" + (j.version ? "（v" + j.version + "）" : ""));
          marketLoad(false);
        } else {
          var why = j.error || "安装失败";
          var b = mktFindBtn(j.name);
          if (b) {
            b.disabled = false;
            b.classList.remove("is-busy", "is-wait");
            b.classList.add("is-err");
            b.textContent = "安装失败，重试";
            b.title = why;
          }
          mktCardErr(j.name, why);
          if (mine) toast(j.name + " " + why);
        }
      });
      if (live > 0) { mktPollT = setTimeout(mktPoll, 1200); }
    });
  }

  /* ══════════════ IM机器人（照 DSH-IM 设置页） ══════════════ */
  var IM_META = {
    weixin: { glyph: "微", c1: "#3ecf6e", c2: "#1c9d4d", gist: "扫一次码，就能在微信里使用 Harness", method: "扫码接入",
      tip: "二维码由腾讯微信 iLink 服务签发。用手机微信扫描并确认后，账号凭据会直接写入 Harness Host，浏览器不会收到 bot_token。",
      steps: ["点下面按钮打开 DeepSeek Harness 桌面版", "进入「IM机器人 → 微信 → 生成微信二维码」", "用手机微信扫码并确认绑定", "回到这里点「刷新状态」，状态会变成「已接入」"] },
    feishu: { glyph: "飞", c1: "#3b82f6", c2: "#1d4ed8", gist: "把 DSH 助手放进飞书：一个机器人一个助手，单聊或群里都能直接对话。", method: "填写凭据",
      tip: "在飞书开放平台建一个应用（开启机器人能力），拿到 App ID 与 App Secret 后填进 dsh-im。",
      steps: ["打开 DeepSeek Harness → IM机器人 → 飞书", "填 App ID / App Secret（或按页面提示扫码创建）", "保存并启用机器人", "回到这里点「刷新状态」"] },
    dingtalk: { glyph: "钉", c1: "#3b8ef0", c2: "#1554b3", gist: "钉钉机器人（Stream 模式）：Client ID + Client Secret。", method: "填写凭据",
      tip: "钉钉开放平台建企业内部应用 → 添加机器人 → 拿 Client ID / Client Secret。",
      steps: ["打开 DeepSeek Harness → IM机器人 → 钉钉", "填 Client ID 与 Client Secret", "保存后启用", "回到这里点「刷新状态」"] },
    wecom: { glyph: "企", c1: "#2f8cf0", c2: "#1a62c9", gist: "企业微信客服接入，客户在微信里直接和 Harness 对话。", method: "扫码接入",
      tip: "按 dsh-im 页面提示扫码，凭据由企业微信侧签发后写入 Harness Host。",
      steps: ["打开 DeepSeek Harness → IM机器人 → 企业微信", "按页面提示扫码接入", "确认绑定成功", "回到这里点「刷新状态」"] },
    qq: { glyph: "Q", c1: "#2d7ff9", c2: "#1552c4", gist: "QQ 开放平台机器人：AppID + AppSecret。", method: "填写凭据",
      tip: "QQ 开放平台建机器人应用，拿 AppID / AppSecret。",
      steps: ["打开 DeepSeek Harness → IM机器人 → QQ", "填 AppID 与 AppSecret", "保存并启用", "回到这里点「刷新状态」"] },
    slack: { glyph: "S", c1: "#6b4fbb", c2: "#e01e5a", gist: "Slack App：Bot Token（xoxb-）加 App-Level Token（xapp-）。", method: "填写凭据",
      tip: "在 Slack API 建 App，开启 Socket Mode，拿两个 Token。",
      steps: ["打开 DeepSeek Harness → IM机器人 → Slack", "填 Bot Token 与 App Token", "保存并启用", "回到这里点「刷新状态」"] },
    telegram: { glyph: "T", c1: "#37aee2", c2: "#1e88bd", gist: "Telegram Bot：在 @BotFather 里拿 Bot Token。", method: "填写凭据",
      tip: "找 @BotFather 发 /newbot，拿到形如 123456:AA… 的 Bot Token。",
      steps: ["打开 DeepSeek Harness → IM机器人 → Telegram", "粘贴 Bot Token 并保存", "在 Telegram 里给机器人发条消息试试", "回到这里点「刷新状态」"] },
    discord: { glyph: "D", c1: "#5865f2", c2: "#3b45c4", gist: "Discord Bot：Developer Portal 建 Bot 拿 Token。", method: "填写凭据",
      tip: "Discord Developer Portal 建应用 → Bot → Reset Token，复制 Token。",
      steps: ["打开 DeepSeek Harness → IM机器人 → Discord", "粘贴 Bot Token 并保存", "在服务器里 @机器人 试试", "回到这里点「刷新状态」"] },
    whatsapp: { glyph: "W", c1: "#25d366", c2: "#128c4a", gist: "WhatsApp：扫码登录，或填 Cloud API 凭据。", method: "扫码 / 填写凭据",
      tip: "按 dsh-im 页面提示扫码或填 Meta Cloud API 凭据。",
      steps: ["打开 DeepSeek Harness → IM机器人 → WhatsApp", "按页面提示扫码 / 填凭据", "保存并启用", "回到这里点「刷新状态」"] },
    "wecom-app": { glyph: "应", c1: "#3d8fec", c2: "#1a62c9", gist: "企业微信自建应用机器人（实验功能）：企业 ID + 应用 Secret。", method: "填写凭据", exp: true,
      tip: "企业微信管理后台 → 应用管理 → 自建应用，拿 CorpID / AgentId / Secret。",
      steps: ["打开 DeepSeek Harness → IM机器人 → 企业微信应用", "填企业 ID / AgentId / Secret", "保存后启用", "回到这里点「刷新状态」"] },
    imessage: { glyph: "i", c1: "#34c759", c2: "#14963c", gist: "实验功能：通过本机「信息」收发（仅 macOS）。", method: "本机能力", exp: true,
      tip: "仅 macOS 本机可用；Windows 上大概率会显示不可用。",
      steps: ["打开 DeepSeek Harness → IM机器人 → iMessage", "按页面提示授权", "回到这里点「刷新状态」"] },
    email: { glyph: "@", c1: "#8e8e93", c2: "#5a5a5e", gist: "实验功能：邮箱收发 —— IMAP / SMTP 地址 + 授权码。", method: "填写凭据", exp: true,
      tip: "准备一个专用邮箱的 IMAP / SMTP 地址、端口与授权码。",
      steps: ["打开 DeepSeek Harness → IM机器人 → 邮箱", "填邮箱地址与授权码", "保存并启用", "回到这里点「刷新状态」"] },
    matrix: { glyph: "M", c1: "#0dbd8b", c2: "#0a7a5c", gist: "实验功能：Matrix —— Homeserver URL + Access Token。", method: "填写凭据", exp: true,
      tip: "准备 Matrix Homeserver 地址、用户 ID 与 Access Token。",
      steps: ["打开 DeepSeek Harness → IM机器人 → Matrix", "填 Homeserver 与 Access Token", "保存并启用", "回到这里点「刷新状态」"] },
    office: { glyph: "A", c1: "#f0883e", c2: "#c05a1a", gist: "实验功能：AI Office 机器人接入。", method: "填写凭据", exp: true,
      tip: "按 dsh-im 页面提示填写 AI Office 的接入信息。",
      steps: ["打开 DeepSeek Harness → IM机器人 → AI Office", "按页面提示填写接入信息", "回到这里点「刷新状态」"] },
  };

  /* ══════════════ IM 机器人（第十七批：豆芽自带接入，不依赖 DeepSeek Harness） ══════════════ */
  var imState = { data: null, sel: "weixin", busy: false, qr: null, qrBusy: false, qrTimer: null, qrLast: "" };

  function pageIm() {
    if (!pageBodyEl.querySelector(".dsb-imx")) pageBodyEl.innerHTML = '<div class="dsb-pg-load">正在读 IM 接入状态…</div>';
    invokeDsh("im:status", null).then(function (r) {
      if (pageKey !== "im") return;
      if (!r || !r.ok) { pageBodyEl.innerHTML = '<div class="dsb-pg-err">读取失败：' + esc((r && r.error) || "未知错误") + "</div>"; return; }
      imState.data = r;
      if (!r.channels.some(function (c) { return c.id === imState.sel; })) imState.sel = (r.channels[0] && r.channels[0].id) || "weixin";
      renderIm();
      if (imState.qr && imState.qr.qrcode) wxQrPoll(imState.qr.qrcode, false);
    });
  }

  function imWxQrHtml() {
    var q = imState.qr;
    var h = '<div class="dsb-imx-sub">用手机微信扫一扫，确认后这台电脑上的豆芽就能在微信里收发消息（不用公网服务器，也不用填任何密钥）。二维码由微信 iLink 服务签发，约 2 分钟有效。</div>';
    if (!q) {
      h += '<div class="dsb-qr-box"><div class="dsb-qr-ph">微</div>' +
        '<div class="dsb-qr-tip">还没生成二维码</div>' +
        '<button type="button" class="dsb-x-btn is-pri" data-im-qr="start"' + (imState.qrBusy ? " disabled" : "") + '>' + (imState.qrBusy ? "生成中…" : "生成微信二维码") + "</button></div>";
      return h;
    }
    var st = q.status || "wait";
    var tip = st === "wait" ? "请用手机微信扫描上方二维码"
      : st === "scaned" ? "已扫码，请在手机上点确认"
      : st === "need_verifycode" ? "手机上要求输入配对码，输在下面"
      : st === "verifying" ? "正在校验配对码…"
      : st === "expired" ? "二维码已过期，点下面重新生成"
      : st === "verify_code_blocked" ? "配对码错太多次了，重新生成二维码"
      : st === "binded_redirect" ? (q.error || "这个微信已经绑定过了")
      : st === "failed" ? (q.error || "绑定失败，请重新生成二维码")
      : st === "error" ? (q.error || "微信服务暂时不可用，稍后重试")
      : st === "idle" ? (q.error || "二维码已失效，请重新生成")
      : "处理中…";
    var bad = st === "expired" || st === "failed" || st === "verify_code_blocked" || st === "error" || st === "binded_redirect" || st === "idle";
    var cls = bad ? " is-err" : (st === "scaned" ? " is-ok" : "");
    h += '<div class="dsb-qr-box"><div class="dsb-qr-img">' + q.svg + "</div>" +
      '<div class="dsb-qr-tip' + cls + '" id="dsb-qr-tip">' + esc(tip) + "</div>";
    if (st === "need_verifycode" || st === "verifying") {
      h += '<div class="dsb-qr-row"><input type="text" data-im-qr-code placeholder="手机上的配对码" value="' + esc(q.verifyCode || "") + '" maxlength="16" autocomplete="off"/>' +
        '<button type="button" class="dsb-x-btn is-pri" data-im-qr-verify>提交配对码</button></div>';
    }
    h += '<div class="dsb-qr-row">' +
      '<button type="button" class="dsb-x-btn" data-im-qr="start"' + (imState.qrBusy ? " disabled" : "") + ">重新生成二维码</button>" +
      '<button type="button" class="dsb-x-btn" data-im-qr-cancel>取消</button></div></div>';
    return h;
  }

  function wxQrPoll(qrcode, immediate) {
    if (imState.qrTimer) { clearTimeout(imState.qrTimer); imState.qrTimer = null; }
    imState.qrTimer = setTimeout(function () {
      imState.qrTimer = null;
      if (!imState.qr || imState.qr.qrcode !== qrcode) return;
      if (pageKey !== "im") return;
      invokeDsh("im:wxqr:poll", { qrcode: qrcode, verifyCode: imState.qr.verifyCode || "" }).then(function (r) {
        if (!imState.qr || imState.qr.qrcode !== qrcode) return;
        var st = (r && r.status) || "error";
        if (r && r.error) imState.qr.error = r.error;
        imState.qr.status = st;
        if (st === "confirmed") {
          imState.qr = null; imState.qrBusy = false; imState.qrLast = "";
          toast("微信已绑定，在微信里直接发消息就行");
          pageIm();
          return;
        }
        if (st === "expired" || st === "failed" || st === "verify_code_blocked" || st === "binded_redirect" || st === "error" || st === "idle") {
          imState.qrBusy = false;
          if (pageKey === "im") renderIm();
          return;
        }
        if (st === "need_verifycode") { imState.qrBusy = false; if (pageKey === "im") renderIm(); return; }
        if (st !== imState.qrLast) { imState.qrLast = st; if (pageKey === "im") renderIm(); }
        wxQrPoll(qrcode, false);
      });
    }, immediate ? 0 : 250);
  }

  function renderIm() {
    var r = imState.data;
    if (!r) return;
    var html = '<div class="dsb-pg-note">豆芽自带 IM 接入 · 已连接 <b>' + r.connected + "</b> / " + r.channels.length + " 个渠道 · 配置存在本机，不依赖 DeepSeek Harness</div>";
    html += '<div class="dsb-imx"><div class="dsb-imx-list">';
    r.channels.forEach(function (c) {
      var m = IM_META[c.id] || { glyph: "?", c1: "#9aa5b1", c2: "#6b7280" };
      html += '<button type="button" class="dsb-imx-item' + (imState.sel === c.id ? " is-on" : "") + '" data-im-ch="' + esc(c.id) + '">' +
        '<span class="dsb-imx-ic" style="background:linear-gradient(135deg,' + m.c1 + "," + m.c2 + ')">' + esc(m.glyph) + "</span>" +
        '<span class="dsb-imx-lname">' + esc(c.label) + "</span>" +
        (c.exp ? '<span class="dsb-imx-exp">实验</span>' : "") +
        '<span class="dsb-imx-dot' + (c.connected ? " on" : "") + '" title="' + (c.connected ? "已连接" : c.supported ? "未连接" : "本机直连未内置") + '"></span></button>';
    });
    html += "</div><div class=\"dsb-imx-pane\">";
    var sel = r.channels.filter(function (c) { return c.id === imState.sel; })[0] || r.channels[0];
    var meta = IM_META[sel.id] || { glyph: "?", c1: "#9aa5b1", c2: "#6b7280" };
    var pill = sel.connected ? "已连接 · " + esc((sel.identity && (sel.identity.name || sel.identity.id)) || "bot") : sel.supported ? (sel.enabled ? "已断开" : "未连接") : "本机直连未内置";
    html += '<div class="dsb-imx-head">' +
      '<span class="dsb-imx-hic" style="background:linear-gradient(135deg,' + meta.c1 + "," + meta.c2 + ')">' + esc(meta.glyph) + "</span>" +
      '<div><div class="dsb-imx-hname">' + esc(sel.label) + (meta.exp ? ' <span class="dsb-imx-exp">实验功能</span>' : "") +
      ' <span class="dsb-imx-pill' + (sel.connected ? " on" : "") + '">' + pill + "</span></div></div></div>";
    if (sel.id === "weixin") {
      if (sel.connected) {
        html += '<div class="dsb-imx-sub">已绑定：' + esc((sel.identity && sel.identity.name) || "微信机器人") + " · 直接在微信里给这个机器人发消息，它会用豆芽的模型回复。</div>";
      } else {
        html += imWxQrHtml();
      }
      if (sel.connected && sel.error) html += '<div class="dsb-imx-err">' + esc(sel.error) + "</div>";
      html += '<div class="dsb-imx-btns">' +
        (sel.connected ? '<button type="button" class="dsb-x-btn" data-im-disconnect>断开绑定</button>' : "") +
        '<button type="button" class="dsb-x-btn" data-im-refresh>' + IC.refresh + "刷新状态</button></div>";
      var wlogs = sel.logs || [];
      if (wlogs.length) {
        html += '<div class="dsb-imx-sec">最近消息</div><div class="dsb-imx-logs">';
        wlogs.forEach(function (lg) {
          html += '<div class="dsb-imx-log"><span class="' + (lg.dir === "in" ? "is-in" : "is-out") + '">' + (lg.dir === "in" ? "收" : "发") + "</span>" +
            '<span class="dsb-imx-logw">' + esc(lg.who || "") + "</span>" + esc(lg.text || "") + "</div>";
        });
        html += "</div>";
      }
      html += "</div></div>";
      pageBodyEl.innerHTML = html;
      return;
    }
    if (!sel.supported) {
      html += '<div class="dsb-imx-sub">这个渠道要先在官方开放平台建应用、配公网回调地址，本机直连没有内置。能本机直连的：Weixin(扫码) / Telegram / Discord / Slack / Matrix。</div>';
    } else {
      html += '<div class="dsb-imx-form">';
      (sel.fields || []).forEach(function (f) {
        html += '<label class="dsb-imx-f"><span>' + esc(f.label) + "</span>" +
          '<input type="' + (f.secret ? "password" : "text") + '" data-im-f="' + esc(f.k) + '" value="' + esc(f.value || "") + '" placeholder="' + esc(f.ph || "") + '" autocomplete="off" spellcheck="false"/></label>';
      });
      html += "</div>";
      if (sel.error) html += '<div class="dsb-imx-err">' + esc(sel.error) + "</div>";
      html += '<div class="dsb-imx-btns">' +
        '<button type="button" class="dsb-x-btn is-pri" data-im-connect' + (imState.busy ? " disabled" : "") + ">" + (imState.busy ? "连接中…" : sel.connected ? "重新连接" : "连接并开始") + "</button>" +
        (sel.connected ? '<button type="button" class="dsb-x-btn" data-im-disconnect>断开</button>' : "") +
        '<button type="button" class="dsb-x-btn" data-im-refresh>' + IC.refresh + "刷新</button></div>";
      var logs = sel.logs || [];
      if (logs.length) {
        html += '<div class="dsb-imx-sec">最近消息</div><div class="dsb-imx-logs">';
        logs.forEach(function (lg) {
          html += '<div class="dsb-imx-log"><span class="' + (lg.dir === "in" ? "is-in" : "is-out") + '">' + (lg.dir === "in" ? "收" : "发") + "</span>" +
            '<span class="dsb-imx-logw">' + esc(lg.who || "") + "</span>" + esc(lg.text || "") + "</div>";
        });
        html += "</div>";
      }
    }
    html += "</div></div>";
    pageBodyEl.innerHTML = html;
  }

  /* ══════════════ 上下文洞察（照 dsh-context 仪表盘） ══════════════ */
  var ctxState = { data: null, range: 7, group: "" };
  var OV_COLORS = ["#d97757", "#e3a857", "#8fb573", "#5fb3a1", "#5f90d9", "#9a86e0", "#c9709f", "#9aa5b1", "#c9bfae"];

  function pageCtx() {
    pageBodyEl.innerHTML = '<div class="dsb-pg-load">正在读 dsh 的上下文缓存（477 个会话的聚合）…</div>';
    invokeDsh("dsh:ctxOverview", null).then(function (r) {
      if (pageKey !== "ctx") return;
      if (!r || !r.ok) {
        pageBodyEl.innerHTML = '<div class="dsb-pg-err">读取失败：' + esc((r && r.error) || "未知错误") + "</div>" +
          '<div class="dsb-pg-tip" style="margin-top:10px">这份数据来自 DeepSeek Harness 的 <span class="dsb-mono">dsh-context</span> 插件缓存（<span class="dsb-mono">~/.dsh/storages/dsh-context/overview-cache.v3</span>）。<br>先在 DeepSeek Harness 里聊过一次，再回来点刷新。</div>' +
          '<button type="button" class="dsb-x-btn" data-ctx-refresh>' + IC.refresh + "刷新</button>";
        return;
      }
      ctxState.data = r;
      renderCtx();
    });
  }

  function ctxHtml(r) {
    var t = r.totals || {};
    var html = "";
    /* KPI */
    html += '<div class="dsb-ov-kpis">' +
      kpi("全部会话", String(t.sessions || 0), "其中已归档 " + (t.archived || 0) + " 个 · 列出最近 " + (r.sessionTotal || 0) + " 个的计算") +
      kpi("Token 消耗", fmtBig(t.tokens), "轮次 " + (t.turns || 0) + " · 步骤 " + (t.steps || 0)) +
      kpi("预估费用", "¥" + (Number(t.cost) || 0).toFixed(2), "已计价 " + (t.priced || 0) + " / " + (t.pricedTotal || 0) + " 个会话") +
      kpi("缓存命中", (Number(t.cacheHitPct) || 0).toFixed(2) + "%", "含 " + (t.sessions || 0) + " 个会话 · 缓存读 " + fmtBig(t.cacheRead)) +
      kpi("工具调用", fmtBig(t.toolCalls), "工具执行 " + fmtHMS(t.toolMs) + " · 命令 " + fmtBig(t.commands)) +
      kpi("活跃时长", fmtHMS(t.wallMs), "模型调用 " + fmtBig(t.modelCalls) + " 次 · 输出速度 " + (t.speed || 0) + " tok/s") +
      "</div>";

    /* 近 N 天用量 */
    var days = (r.days || []).slice(-ctxState.range);
    var maxTok = days.reduce(function (a, d) { return Math.max(a, d.tokens || 0); }, 1);
    var sumTok = days.reduce(function (a, d) { return a + (d.tokens || 0); }, 0);
    var sumCost = days.reduce(function (a, d) { return a + (d.cost || 0); }, 0);
    html += '<div class="dsb-ov-card dsb-ov-days"><div class="dsb-ov-ch"><span class="dsb-ov-ct">近' + ctxState.range + "天用量</span>" +
      '<div class="dsb-ov-tabs"><button type="button" class="dsb-x-btn' + (ctxState.range === 7 ? " is-on" : "") + '" data-ctx-range="7">近7天</button>' +
      '<button type="button" class="dsb-x-btn' + (ctxState.range === 30 ? " is-on" : "") + '" data-ctx-range="30">近30天</button></div></div>';
    if (!days.length) html += '<div class="dsb-pg-empty">还没有按天记录</div>';
    else {
      html += '<div class="dsb-ov-bars">';
      days.forEach(function (d) {
        var h = Math.max(3, Math.round(((d.tokens || 0) / maxTok) * 100));
        html += '<div class="dsb-ov-col" title="' + esc(d.date) + " · " + fmtBig(d.tokens) + " tokens · ¥" + (Number(d.cost) || 0).toFixed(2) + " · 请求 " + (d.requests || 0) + " · 轮次 " + (d.turns || 0) + '">' +
          '<span class="dsb-ov-bv">' + fmtBig(d.tokens) + "</span>" +
          '<span class="dsb-ov-bar" style="height:' + h + '%"></span>' +
          '<span class="dsb-ov-bc">¥' + (Number(d.cost) || 0).toFixed(2) + "</span>" +
          '<span class="dsb-ov-bl">' + esc(d.label) + "</span></div>";
      });
      html += "</div>";
      html += '<div class="dsb-ov-sum">合计 <b>' + fmtBig(sumTok) + "</b> tokens · <b>¥" + sumCost.toFixed(2) + "</b> · 平均每天 <b>" + fmtBig(sumTok / days.length) + "</b></div>";
    }
    html += "</div>";

    /* Token 构成 + 耗时统计 */
    html += '<div class="dsb-ov-row">';
    var comp = r.comp || [];
    html += '<div class="dsb-ov-card"><div class="dsb-ov-ch"><span class="dsb-ov-ct">Token 构成</span><span class="dsb-ov-cs">各会话末次上下文快照合计</span></div>';
    html += '<div class="dsb-ov-stack">';
    comp.forEach(function (c, i) { if (c.pct > 0) html += '<span class="dsb-ov-seg" style="width:' + c.pct + '%;background:' + OV_COLORS[i % OV_COLORS.length] + '" title="' + esc(c.label) + " " + c.pct + '%"></span>'; });
    html += "</div><div class=\"dsb-ov-lg\">";
    comp.forEach(function (c, i) {
      html += '<div class="dsb-ov-li"><span class="dsb-ov-dot" style="background:' + OV_COLORS[i % OV_COLORS.length] + '"></span>' +
        '<span class="dsb-ov-ln">' + esc(c.label) + '</span><span class="dsb-ov-lv">' + fmtBig(c.tokens) + '</span><span class="dsb-ov-lp">' + c.pct + "%</span></div>";
    });
    html += "</div></div>";

    var tim = r.timing || [];
    html += '<div class="dsb-ov-card"><div class="dsb-ov-ch"><span class="dsb-ov-ct">耗时统计</span><span class="dsb-ov-cs">活跃 ' + fmtHMS(t.wallMs) + " · 模型 " + fmtHMS(t.genMs) + "</span></div>";
    html += '<div class="dsb-ov-stack">';
    tim.forEach(function (c, i) { if (c.pct > 0) html += '<span class="dsb-ov-seg" style="width:' + c.pct + '%;background:' + OV_COLORS[(i + 3) % OV_COLORS.length] + '" title="' + esc(c.label) + " " + c.pct + '%"></span>'; });
    html += "</div><div class=\"dsb-ov-lg\">";
    tim.forEach(function (c, i) {
      html += '<div class="dsb-ov-li"><span class="dsb-ov-dot" style="background:' + OV_COLORS[(i + 3) % OV_COLORS.length] + '"></span>' +
        '<span class="dsb-ov-ln">' + esc(c.label) + '</span><span class="dsb-ov-lv">' + fmtHMS(c.ms) + '</span><span class="dsb-ov-lp">' + c.pct + "%</span></div>";
    });
    html += "</div></div></div>";

    /* 工具调用 + 命令执行 */
    var tools = r.tools || [];
    var maxCalls = tools.reduce(function (a, x) { return Math.max(a, x.calls || 0); }, 1);
    html += '<div class="dsb-ov-row">';
    html += '<div class="dsb-ov-card"><div class="dsb-ov-ch"><span class="dsb-ov-ct">工具调用</span><span class="dsb-ov-cs">' + tools.length + " 种 · 共 " + fmtBig(t.toolCalls) + " 次</span></div>";
    if (!tools.length) html += '<div class="dsb-pg-empty">暂无工具调用记录</div>';
    tools.forEach(function (x) {
      html += '<div class="dsb-ov-tr"><span class="dsb-ov-tn" title="' + esc(x.name) + '">' + esc(x.name) + '</span><span class="dsb-ov-tb"><i style="width:' + Math.max(3, Math.round((x.calls / maxCalls) * 100)) + '%"></i></span>' +
        '<span class="dsb-ov-tc">' + fmtBig(x.calls) + " 次</span></div>";
    });
    html += "</div>";
    var cmds = r.cmds || [];
    var maxCmd = cmds.reduce(function (a, x) { return Math.max(a, x.n || 0); }, 1);
    html += '<div class="dsb-ov-card"><div class="dsb-ov-ch"><span class="dsb-ov-ct">命令执行</span><span class="dsb-ov-cs">' + cmds.length + " 种 · 共 " + fmtBig(t.commands) + " 次 · 技能加载 " + (t.skills || 0) + " 次</span></div>";
    if (!cmds.length) html += '<div class="dsb-pg-empty">暂无命令执行记录</div>';
    cmds.forEach(function (x) {
      html += '<div class="dsb-ov-tr"><span class="dsb-ov-tn dsb-mono" title="' + esc(x.name) + '">' + esc(x.name) + '</span><span class="dsb-ov-tb"><i style="width:' + Math.max(3, Math.round((x.n / maxCmd) * 100)) + '%;background:#5f90d9"></i></span>' +
        '<span class="dsb-ov-tc">' + fmtBig(x.n) + " 次</span></div>";
    });
    html += "</div></div>";

    /* 会话表 */
    var groups = r.groups || [];
    var list = (r.sessions || []).filter(function (s) { return !ctxState.group || s.group === ctxState.group; });
    html += '<div class="dsb-ov-card"><div class="dsb-ov-ch"><span class="dsb-ov-ct">会话</span>' +
      '<span class="dsb-ov-cs">' + list.length + " 个" + (ctxState.group ? "（" + esc(ctxState.group) + "）" : "") + " · 按最近更新排序</span></div>";
    html += '<div class="dsb-ov-tabs" style="margin-bottom:8px">' +
      '<button type="button" class="dsb-x-btn' + (!ctxState.group ? " is-on" : "") + '" data-ctx-group="">全部 ' + (r.sessionTotal || 0) + "</button>";
    groups.slice(0, 8).forEach(function (g) {
      html += '<button type="button" class="dsb-x-btn' + (ctxState.group === g.name ? " is-on" : "") + '" data-ctx-group="' + esc(g.name) + '">' + esc(g.name) + " " + g.n + "</button>";
    });
    html += "</div>";
    html += '<div style="overflow-x:auto"><table class="dsb-ov-tbl"><thead><tr><th>会话</th><th>工作区</th><th class="dsb-ov-num">轮次</th><th class="dsb-ov-num">Token</th><th class="dsb-ov-num">占上下文</th><th class="dsb-ov-num">费用</th><th class="dsb-ov-num">最近</th></tr></thead><tbody>';
    list.slice(0, 40).forEach(function (s) {
      var title = s.title || s.lastUser || s.id;
      html += '<tr title="' + esc(s.cwd || "") + '"><td><div class="dsb-ov-sn">' + esc(title) + '</div><div class="dsb-ov-sid dsb-mono">' + esc(String(s.id).slice(0, 8)) + " · " + esc(s.model || "") + "</div></td>" +
        '<td><span class="dsb-mkt-tag">' + esc(s.group) + "</span></td>" +
        '<td class="dsb-ov-num">' + (s.turns || 0) + " 轮 · " + (s.steps || 0) + " 步</td>" +
        '<td class="dsb-ov-num">' + fmtBig(s.tokens) + "</td>" +
        '<td class="dsb-ov-num">' + (s.ctxPct || 0).toFixed(1) + "%</td>" +
        '<td class="dsb-ov-num">' + (s.priced ? "¥" + Number(s.cost).toFixed(2) : "—") + "</td>" +
        '<td class="dsb-ov-num">' + esc(ago(s.mtime)) + "</td></tr>";
    });
    html += "</tbody></table></div>";
    if (list.length > 40) html += '<div class="dsb-ov-more">共 ' + list.length + " 个会话，这里显示最近 40 个</div>";
    html += "</div>";
    return html;
  }
  function kpi(label, val, sub) {
    return '<div class="dsb-ov-kpi"><i>' + esc(label) + "</i><b>" + esc(val) + "</b><span>" + esc(sub) + "</span></div>";
  }
  function renderCtx() {
    var r = ctxState.data;
    if (!r) return;
    var top = pageBodyEl.scrollTop;
    pageBodyEl.innerHTML = ctxHtml(r);
    pageBodyEl.scrollTop = top;
  }

  /* ══════════════ 自动化任务（独立页：定时任务 / 运行记录 / 新建） ══════════════ */
  var autoState = { tab: "tasks", filter: "all", items: [], runs: [], loaded: false, busyId: "", delId: "", delTimer: null, modalEl: null, dayPick: [1, 2, 3, 4, 5, 6, 7] };
  var WD = ["", "一", "二", "三", "四", "五", "六", "日"];

  function schedText(s) {
    s = s || {};
    var t = pad2(s.hour || 0) + ":" + pad2(s.minute || 0);
    if (s.freq === "weekly") {
      var ds = (s.byDay || []).map(function (x) { return "周" + (WD[x] || x); });
      return (ds.length ? ds.join("、") : "每周") + " " + t;
    }
    if (s.freq === "monthly") return "每月 " + (s.byMonthDay || 1) + " 日 " + t;
    return "每天 " + t;
  }

  function pageAuto() {
    pageBodyEl.innerHTML =
      '<div class="dsb-au-bar">' +
        '<div class="dsb-au-tabs"><button type="button" class="dsb-au-tab is-on" data-au-tab="tasks">定时任务</button><button type="button" class="dsb-au-tab" data-au-tab="runs">运行记录</button></div>' +
        '<div class="dsb-au-rt"><button type="button" class="dsb-x-btn" data-au-refresh>' + IC.refresh + "刷新</button>" +
        '<button type="button" class="dsb-x-btn is-pri" data-au-new>＋ 新建</button></div>' +
      "</div>" +
      '<div id="dsb-au-body"><div class="dsb-pg-load">正在读定时任务…</div></div>';
    autoLoad();
  }

  function autoLoad() {
    var api = window.api || {};
    var p1 = typeof api.automationList === "function" ? Promise.resolve(api.automationList()).catch(function () { return []; }) : Promise.resolve([]);
    var p2 = typeof api.automationRuns === "function" ? Promise.resolve(api.automationRuns({ limit: 60 })).catch(function () { return []; }) : Promise.resolve([]);
    Promise.all([p1, p2]).then(function (res) {
      if (pageKey !== "auto") return;
      autoState.items = Array.isArray(res[0]) ? res[0] : [];
      autoState.runs = Array.isArray(res[1]) ? res[1] : [];
      autoState.loaded = true;
      renderAuto();
    });
  }

  function renderAuto() {
    if (pageKey !== "auto") return;
    qa(".dsb-au-tab", pageBodyEl).forEach(function (b) { b.classList.toggle("is-on", b.getAttribute("data-au-tab") === autoState.tab); });
    var host = q("#dsb-au-body", pageBodyEl);
    if (!host) return;
    if (!autoState.loaded) return;
    var html = "";
    var items = autoState.items;
    if (autoState.tab === "tasks") {
      var on = items.filter(function (x) { return x.enabled !== false; }).length;
      var off = items.length - on;
      var shown = items.filter(function (x) {
        if (autoState.filter === "on") return x.enabled !== false;
        if (autoState.filter === "off") return x.enabled === false;
        return true;
      });
      html += '<div class="dsb-au-chips">' +
        auChip("all", "全部 (" + items.length + ")") + auChip("on", "进行中 (" + on + ")") + auChip("off", "已暂停 (" + off + ")") + "</div>";
      if (!shown.length) {
        html += '<div class="dsb-au-empty">' + (items.length ? "这个筛选下没有任务" : "还没有定时任务") + "</div>";
      }
      shown.forEach(function (it) {
        var enabled = it.enabled !== false;
        var running = autoState.busyId === it.id;
        html += '<div class="dsb-au-card" data-au-id="' + esc(it.id) + '">' +
          '<div class="dsb-au-top"><span class="dsb-au-name" title="' + esc(it.name) + '">' + esc(it.name || "未命名定时任务") + "</span>" +
          '<span class="dsb-au-state' + (enabled ? "" : " is-off") + '">' + (enabled ? "进行中" : "已暂停") + "</span>" +
          '<span class="dsb-au-acts">' +
            '<button type="button" class="dsb-au-act" data-au-act="run" data-au-id="' + esc(it.id) + '"' + (running ? " disabled" : "") + ">" + (running ? "执行中…" : "立即执行") + "</button>" +
            '<button type="button" class="dsb-au-act" data-au-act="toggle" data-au-id="' + esc(it.id) + '">' + (enabled ? "暂停" : "启用") + "</button>" +
            '<button type="button" class="dsb-au-act is-danger' + (autoState.delId === it.id ? " is-arm" : "") + '" data-au-act="del" data-au-id="' + esc(it.id) + '">' + (autoState.delId === it.id ? "再点一次删除" : "删除") + "</button>" +
          "</span></div>" +
          '<div class="dsb-au-prompt">' + esc(it.prompt || "") + "</div>" +
          '<div class="dsb-au-meta">' +
            "<span>🕒 <b>" + esc(schedText(it.schedule)) + "</b></span>" +
            "<span>下次 <b>" + esc(it.nextRunAt ? fmtTime(it.nextRunAt) : "—") + "</b></span>" +
            "<span>上次 <b>" + esc(it.lastRunAt ? fmtTime(it.lastRunAt) : "还没跑过") + "</b></span>" +
            "<span>最多 <b>" + (it.limits && it.limits.maxTurnsPerRun ? it.limits.maxTurnsPerRun : 12) + "</b> 轮</span>" +
          "</div></div>";
      });
    } else {
      if (!autoState.runs.length) {
        html += '<div class="dsb-au-empty">暂无执行记录<br><span>任务跑过之后，这里会有每一次的执行结果</span></div>';
      } else {
        var nameOf = {};
        items.forEach(function (x) { nameOf[x.id] = x.name || "未命名定时任务"; });
        html += '<div class="dsb-ov-card" style="padding:6px 4px">';
        autoState.runs.forEach(function (r) {
          var st = String(r.status || "running");
          var label = st === "success" || st === "done" || st === "ok" ? "成功" : st === "failed" || st === "error" ? "失败" : st === "running" ? "执行中" : st === "skipped" ? "跳过" : st;
          html += '<div class="dsb-au-run"><span class="dsb-au-rst dsb-rst-' + esc(st) + '">' + esc(label) + "</span>" +
            '<span class="dsb-au-rname">' + esc(nameOf[r.automationId] || r.automationId || "—") + "</span>" +
            '<span class="dsb-au-rmeta">' + esc(fmtTime(r.scheduledAt || r.startedAt)) + (r.durationMs ? " · 用时 " + fmtDur(r.durationMs) : "") + (r.tokensUsed ? " · " + fmtTok(r.tokensUsed) + " tok" : "") + "</span>" +
            '<span class="dsb-au-rsum" title="' + esc(r.summaryShort || r.reason || "") + '">' + esc(r.summaryShort || r.reason || "") + "</span></div>";
        });
        html += "</div>";
      }
    }
    host.innerHTML = html;
  }
  function auChip(k, label) {
    return '<button type="button" class="dsb-x-btn' + (autoState.filter === k ? " is-on" : "") + '" data-au-filter="' + k + '">' + esc(label) + "</button>";
  }

  function openAutoModal() {
    if (autoState.modalEl) return;
    autoState.dayPick = [1, 2, 3, 4, 5, 6, 7];
    var mask = document.createElement("div");
    mask.className = "dsb-au-mask";
    mask.id = "dsb-au-mask";
    mask.innerHTML =
      '<div class="dsb-au-dlg">' +
        '<div class="dsb-au-h">新建定时任务</div>' +
        '<div class="dsb-au-f"><label>任务名称</label><input id="dsb-au-name" type="text" maxlength="60" placeholder="例如：每天读一份行业早报" autocomplete="off"/></div>' +
        '<div class="dsb-au-f"><label>提示词（到点豆芽就把这段话发给自己去跑）</label><textarea id="dsb-au-prompt" rows="4" placeholder="写下要豆芽做的事…"></textarea></div>' +
        '<div class="dsb-au-row2">' +
          '<div class="dsb-au-f"><label>重复</label><select id="dsb-au-freq"><option value="daily">每天</option><option value="weekly">每周</option><option value="monthly">每月</option></select></div>' +
          '<div class="dsb-au-f"><label>时间</label><input id="dsb-au-time" type="time" value="09:00"/></div>' +
        "</div>" +
        '<div class="dsb-au-f" id="dsb-au-week" style="display:none"><label>每周几（可多选）</label><div class="dsb-au-days">' +
          [1, 2, 3, 4, 5, 6, 7].map(function (d) { return '<button type="button" class="dsb-au-day is-on" data-au-day="' + d + '">' + WD[d] + "</button>"; }).join("") +
        "</div></div>" +
        '<div class="dsb-au-f" id="dsb-au-mon" style="display:none"><label>每月几日</label><input id="dsb-au-dom" type="number" min="1" max="31" value="1"/></div>' +
        '<div class="dsb-au-err" id="dsb-au-err"></div>' +
        '<div class="dsb-au-foot"><button type="button" class="dsb-x-btn" data-au-close>取消</button><button type="button" class="dsb-x-btn is-pri" data-au-ok>确定</button></div>' +
      "</div>";
    document.body.appendChild(mask);
    autoState.modalEl = mask;
    mask.addEventListener("click", function (ev) {
      var t = ev.target;
      if (t === mask || (t.closest && t.closest("[data-au-close]"))) { closeAutoModal(); return; }
      var ok = t.closest && t.closest("[data-au-ok]");
      if (ok) { submitAuto(); return; }
      var day = t.closest && t.closest("[data-au-day]");
      if (day) {
        var d = Number(day.getAttribute("data-au-day"));
        var i = autoState.dayPick.indexOf(d);
        if (i >= 0) autoState.dayPick.splice(i, 1); else autoState.dayPick.push(d);
        autoState.dayPick.sort();
        day.classList.toggle("is-on", autoState.dayPick.indexOf(d) >= 0);
      }
    });
    mask.addEventListener("change", function (ev) {
      if (ev.target && ev.target.id === "dsb-au-freq") {
        var v = ev.target.value;
        var w = q("#dsb-au-week", mask), m = q("#dsb-au-mon", mask);
        if (w) w.style.display = v === "weekly" ? "" : "none";
        if (m) m.style.display = v === "monthly" ? "" : "none";
      }
    });
    var nameIn = q("#dsb-au-name", mask);
    if (nameIn) setTimeout(function () { try { nameIn.focus(); } catch (e) {} }, 30);
  }
  function closeAutoModal() {
    if (autoState.modalEl && autoState.modalEl.parentNode) autoState.modalEl.parentNode.removeChild(autoState.modalEl);
    autoState.modalEl = null;
  }
  function cleanupAutoModal() { if (autoState.modalEl) closeAutoModal(); }

  function submitAuto() {
    var mask = autoState.modalEl;
    if (!mask) return;
    var name = String((q("#dsb-au-name", mask) || {}).value || "").trim();
    var prompt = String((q("#dsb-au-prompt", mask) || {}).value || "").trim();
    var freq = String((q("#dsb-au-freq", mask) || {}).value || "daily");
    var tm = String((q("#dsb-au-time", mask) || {}).value || "09:00").split(":");
    var err = q("#dsb-au-err", mask);
    if (!name) { if (err) err.textContent = "先填任务名称"; var ni = q("#dsb-au-name", mask); if (ni) ni.focus(); return; }
    if (!prompt) { if (err) err.textContent = "提示词不能为空 —— 到点豆芽要照着它干活"; var pi = q("#dsb-au-prompt", mask); if (pi) pi.focus(); return; }
    var schedule = { freq: freq, hour: Number(tm[0] || 9), minute: Number(tm[1] || 0) };
    if (freq === "weekly") {
      if (!autoState.dayPick.length) { if (err) err.textContent = "每周模式至少选一天"; return; }
      schedule.byDay = autoState.dayPick.slice();
    }
    if (freq === "monthly") schedule.byMonthDay = Math.min(31, Math.max(1, Number((q("#dsb-au-dom", mask) || {}).value || 1)));
    var api = window.api || {};
    if (typeof api.automationCreate !== "function") { if (err) err.textContent = "当前版本不支持创建定时任务（preload 没暴露 automationCreate）"; return; }
    var okBtn = q("[data-au-ok]", mask);
    if (okBtn) { okBtn.disabled = true; okBtn.textContent = "保存中…"; }
    var co = currentCompany();
    var input = {
      name: name, prompt: prompt, schedule: schedule, enabled: true,
      context: { companyId: co.id || "", companyName: co.name || "", username: "" },
    };
    Promise.resolve(api.automationCreate(input)).then(function () {
      closeAutoModal();
      toast("已创建定时任务 · " + name);
      autoLoad();
    }).catch(function (e) {
      if (okBtn) { okBtn.disabled = false; okBtn.textContent = "确定"; }
      if (err) err.textContent = errText(e);
    });
  }

  function autoAct(act, id) {
    var api = window.api || {};
    if (act === "run") {
      if (autoState.busyId) return;
      autoState.busyId = id;
      renderAuto();
      if (typeof api.automationRunNow !== "function") { toast("当前版本不支持立即执行"); return; }
      toast("已开始执行，跑完会在「运行记录」里看到");
      Promise.resolve(api.automationRunNow(id)).then(function () {
        autoState.busyId = "";
        toast("执行结束");
        autoLoad();
      }).catch(function (e) {
        autoState.busyId = "";
        toast("执行失败：" + errText(e));
        renderAuto();
      });
      return;
    }
    if (act === "toggle") {
      var it = autoState.items.filter(function (x) { return x.id === id; })[0];
      if (!it) return;
      Promise.resolve(api.automationUpdate(id, { enabled: it.enabled === false })).then(function () {
        toast(it.enabled === false ? "已启用" : "已暂停");
        autoLoad();
      }).catch(function (e) { toast("操作失败：" + errText(e)); });
      return;
    }
    if (act === "del") {
      if (autoState.delId !== id) {
        autoState.delId = id;
        if (autoState.delTimer) clearTimeout(autoState.delTimer);
        autoState.delTimer = setTimeout(function () { autoState.delId = ""; renderAuto(); }, 3000);
        renderAuto();
        return;
      }
      autoState.delId = "";
      if (autoState.delTimer) clearTimeout(autoState.delTimer);
      Promise.resolve(api.automationRemove(id)).then(function () {
        toast("已删除");
        autoLoad();
      }).catch(function (e) { toast("删除失败：" + errText(e)); });
    }
  }

  /* ══════════════ 企业大脑 ══════════════ */
  /* ══════════════ 对话归档 / 删除（new32） ══════════════ */
  var ARCH_LS = "douya-chat-archived";
  var archState = { el: null };
  var sessArmTimer = null;
  function archGet() {
    var a = [];
    try { a = JSON.parse(getLS(ARCH_LS, "[]")) || []; } catch (e) { a = []; }
    return a.filter(function (x) { return typeof x === "string" && !!x; });
  }
  function archSet(a) {
    var seen = {}, out = [];
    (a || []).forEach(function (x) { if (x && !seen[x]) { seen[x] = 1; out.push(x); } });
    setLS(ARCH_LS, JSON.stringify(out));
  }
  function sessOp(op, key, btn) {
    if (op === "arch-open") { openArch(); return; }
    if (op === "arch") {
      if (!key) return;
      var a = archGet();
      if (a.indexOf(key) < 0) a.push(key);
      archSet(a);
      sessSig = "";
      syncSessions();
      toast("已归档，可在列表底部「已归档」里恢复");
      return;
    }
    if (op === "del") {
      if (!btn || !key) return;
      if (btn.getAttribute("data-armed") !== "1") {
        btn.setAttribute("data-armed", "1");
        btn.classList.add("is-arm");
        btn.textContent = "确认删除";
        if (sessArmTimer) clearTimeout(sessArmTimer);
        sessArmTimer = setTimeout(function () { sessSig = ""; try { syncSessions(); } catch (e) {} }, 3500);
        return;
      }
      if (sessArmTimer) { clearTimeout(sessArmTimer); sessArmTimer = null; }
      btn.disabled = true;
      deleteChat(key);
    }
  }
  function deleteChat(key, done, silent) {
    var drawer = hiddenDrawer();
    if (!drawer) { toast("找不到会话列表，删除失败"); if (done) done(false); return; }
    var tries = 0;
    function gone() {
      return !drawer.querySelector('.tc-item[data-task-key="' + cssQ(key) + '"]') && !drawer.querySelector('.tc-confirm[data-tc-confirm="' + cssQ(key) + '"]');
    }
    function attempt() {
      if (gone()) { finish(true); return; }
      var real = drawer.querySelector('.tc-item[data-task-key="' + cssQ(key) + '"]');
      var del = real && q(".tc-del", real);
      if (!real || !del) { finish(false, "没找到这条对话，可能已经被删掉了"); return; }
      del.click();
      var t0 = Date.now();
      (function waitConfirm() {
        var cf = drawer.querySelector('.tc-confirm[data-tc-confirm="' + cssQ(key) + '"]');
        if (!cf) {
          if (Date.now() - t0 > 700) { if (++tries < 2) attempt(); else finish(false, "删除没成功：确认条没有出现"); return; }
          setTimeout(waitConfirm, 50);
          return;
        }
        var yes = q(".tc-confirm-yes", cf);
        if (yes) yes.click();
        var t1 = Date.now();
        (function waitGone() {
          if (gone()) { finish(true); return; }
          if (Date.now() - t1 > 900) { if (++tries < 2) attempt(); else finish(false, "删除没成功，请再点一次"); return; }
          setTimeout(waitGone, 60);
        })();
      })();
    }
    function finish(ok, msg) {
      if (ok) {
        archSet(archGet().filter(function (k) { return k !== key; }));
        sessSig = "";
        setTimeout(function () { try { syncSessions(); } catch (e) {} }, 30);
        if (!silent) toast("已删除这条对话");
      } else if (!silent) toast(msg || "删除没成功，请再试一次");
      if (done) done(!!ok);
    }
    attempt();
  }
  function cssQ(v) { return String(v == null ? "" : v).replace(/\\/g, "\\\\").replace(/"/g, '\\"'); }

  /* ══════════════ new39 · 空草稿会话不保存 ══════════════
     React 里点「新会话」会立刻建一条 {title:"新对话", messages:[]} 并落盘（v7 → wc → store:set）。
     两层拦截：
       ① index-bd6KbIaL.js 的 nBe 已改成：没有 role==="user" 消息的会话不进 store:set（落不了盘）；
       ② 这里在内存里也清掉：切走会话后打扫非活动草稿（syncSessions 后调用，单条串行，静默删），
          离开聊天（打开页面 / 点导航 / 设置）时把当前草稿也清掉。 */
  var emptyBusy = false;
  function isDraftSess(el) {
    if ((el.getAttribute("data-task-kind") || "chat") !== "chat") return false;
    var nm = txt(q(".tc-name", el));
    return !nm || nm === "新对话";
  }
  function dropEmptyChat(includeActive) {
    if (emptyBusy) return;
    var list = hiddenSess();
    if (!list.length) return;
    var v = list.filter(function (el) { return isDraftSess(el) && (includeActive || !el.classList.contains("active")); })[0];
    if (!v) return;
    var k = v.getAttribute("data-task-key") || "";
    if (!k) return;
    emptyBusy = true;
    deleteChat(k, function () { emptyBusy = false; sessSig = ""; try { syncSessions(); } catch (e) {} }, true);
  }
  function openArch() {
    closeArch();
    var a = archGet();
    var map = {};
    hiddenSess().forEach(function (el) {
      map[el.getAttribute("data-task-key") || ""] = { name: txt(q(".tc-name", el)) || "未命名", time: txt(q(".tc-time", el)) };
    });
    var rows = "";
    a.forEach(function (k) {
      var m = map[k] || { name: "（已不存在）", time: "" };
      rows += '<div class="dsb-arch-row" data-arch-key="' + esc(k) + '"><span class="dsb-arch-name">' + esc(m.name) + '</span><span class="dsb-arch-time">' + esc(m.time) + "</span>" +
        '<button type="button" class="dsb-x-btn dsb-arch-btn" data-arch-act="unarch" data-arch-key="' + esc(k) + '">恢复</button>' +
        '<button type="button" class="dsb-x-btn dsb-arch-btn is-del" data-arch-act="del" data-arch-key="' + esc(k) + '">删除</button></div>';
    });
    if (!rows) rows = '<div class="dsb-pg-empty">还没有归档的对话</div>';
    var el = document.createElement("div");
    el.className = "dsb-au-mask";
    el.id = "dsb-arch-modal";
    el.innerHTML = '<div class="dsb-au-dlg dsb-arch-dlg"><div class="dsb-au-h">已归档对话 <span class="dsb-arch-n">' + a.length + " 条</span></div>" +
      '<div class="dsb-arch-list">' + rows + "</div>" +
      '<div class="dsb-au-foot"><button type="button" class="dsb-x-btn" data-arch-close="1">关闭</button></div></div>';
    el.addEventListener("click", function (ev) {
      var t = ev.target;
      if (!t) return;
      if (t === el || (t.closest && t.closest("[data-arch-close]"))) { closeArch(); return; }
      var b = t.closest && t.closest("[data-arch-act]");
      if (!b) return;
      var act = b.getAttribute("data-arch-act");
      var key = b.getAttribute("data-arch-key") || "";
      if (act === "unarch") {
        archSet(archGet().filter(function (k) { return k !== key; }));
        sessSig = "";
        try { syncSessions(); } catch (e) {}
        openArch();
        toast("已恢复到会话列表");
      } else if (act === "del") {
        if (b.getAttribute("data-armed") !== "1") {
          b.setAttribute("data-armed", "1");
          b.classList.add("is-del-armed");
          b.textContent = "确认删除";
          return;
        }
        b.disabled = true;
        b.textContent = "删除中…";
        deleteChat(key, function () { if (archState.el) openArch(); });
      }
    });
    document.body.appendChild(el);
    archState.el = el;
  }
  function closeArch() {
    if (archState.el && archState.el.parentNode) archState.el.parentNode.removeChild(archState.el);
    archState.el = null;
  }

  /* ══════════════ 企业信息（企业大脑，new32 重做） ══════════════ */
  /* ══════════════ 模型接入 · 初始化（new50a P0） ══════════════ */
  var initState = { loaded: false, busy: "", msg: "", err: "", probe: null, direct: null, route: null,
    wanx: { loaded: false, hasKey: false, masked: "", mediaDir: "", busy: false, msg: "", err: "" } };
  /* new50c：需求方口径 —— 联网模型就两种：内网模式 / 公网模式。 */
  var initPresets = [
    { id: "intranet", label: "内网模式", short: "公司内网网关", baseURL: "http://llm.example.com:10003/v1", model: "deepseek-v4-pro-wb" },
    { id: "deepseek", label: "公网模式", short: "DeepSeek 官方 API", baseURL: "https://api.deepseek.com/v1", model: "deepseek-flash" },
  ];
  /* new50d：网关地址归一化（与主进程 initWizard.normalizeBaseURL 同一口径）。
     用户常把完整 endpoint（…/v1/chat/completions）整段粘进来 —— 比较模式高亮、显示时都先归一化，
     真正写盘/测试由主进程归一化，这里只为「看起来一致」。 */
  function initNormBase(u) {
    var s = String(u || "").trim();
    if (!s) return "";
    if (!/^[a-z][a-z0-9+.\-]*:\/\//i.test(s)) s = "http://" + s;
    return s.replace(/\/+chat\/completions\/?$/i, "").replace(/\/+$/, "");
  }
  function initLoad(force) {
    if (initState.busy) return;
    invokeDsh("dsh:init:probe", null).then(function (r) {
      initState.probe = r && r.ok ? r : { ready: false, items: [], current: {} };
      initState.loaded = true;
      if (pageKey === "init") pageInit();
    }).catch(function () { initState.loaded = true; });
    if (force || !initState.wanx.loaded) initLoadExtra();
  }
  /* new50c：「AI 生成」页的通义万象 Key 现在在「模型接入」页最下面配（旧入口已隐藏）。这里读它的现状。 */
  function initLoadExtra() {
    if (window.api && typeof window.api.wanxStatus === "function") {
      window.api.wanxStatus().then(function (s) {
        initState.wanx = Object.assign({}, initState.wanx, { loaded: true, hasKey: !!(s && s.hasKey), masked: (s && s.masked) || "", mediaDir: (s && s.mediaDir) || "" });
        if (pageKey === "init") pageInit();
      }).catch(function (e) { initState.wanx.loaded = true; initState.wanx.err = "读通义万象状态失败：" + String((e && e.message) || e); });
    } else { initState.wanx.loaded = true; }
  }
  function initSaveWanx() {
    if (initState.wanx.busy) return;
    var k = initVal("#dsb-init-wanx-key");
    if (!k) { initState.wanx.msg = ""; initState.wanx.err = "先粘贴通义万象 API Key 再保存"; pageInit(); return; }
    if (!window.api || typeof window.api.wanxSaveKey !== "function") { initState.wanx.msg = ""; initState.wanx.err = "这一版主进程还没有保存通道，需要更新到新版客户端"; pageInit(); return; }
    initState.wanx.busy = true; initState.wanx.err = ""; initState.wanx.msg = "保存中…"; pageInit();
    window.api.wanxSaveKey(k).then(function (r) {
      initState.wanx.busy = false;
      if (!r || r.ok !== true) { initState.wanx.msg = ""; initState.wanx.err = "保存失败：" + ((r && r.error) || "未知错误"); pageInit(); return; }
      initState.wanx.msg = "已保存，只存在这台电脑上";
      initLoadExtra();
      pageInit();
    }).catch(function (e) { initState.wanx.busy = false; initState.wanx.msg = ""; initState.wanx.err = "保存失败：" + String((e && e.message) || e); pageInit(); });
  }
  function initOpenWanx() {
    if (window.api && typeof window.api.wanxOpenFolder === "function") {
      window.api.wanxOpenFolder({}).then(function (r) {
        if (!r || r.ok !== true) { initState.wanx.err = "打开失败：" + ((r && r.error) || "未知错误"); pageInit(); }
      }).catch(function (e) { initState.wanx.err = "打开失败：" + String((e && e.message) || e); pageInit(); });
    } else { initState.wanx.err = "这一版主进程还没有打开目录的通道，需要更新到新版客户端"; pageInit(); }
  }
  function initVal(sel) { var el = q(sel); return el ? String(el.value || "").trim() : ""; }
  function initApply() {
    if (initState.busy) return;
    var baseURL = initVal("#dsb-init-base"), apiKey = initVal("#dsb-init-key"), model = initVal("#dsb-init-model");
    if (!baseURL || !model) { initState.err = "请先填模型网关地址和模型名"; pageInit(); return; }
    initState.busy = "apply"; initState.msg = "正在保存并写入本机 Agent 路由…"; initState.err = ""; initState.direct = null; pageInit();
    invokeDsh("dsh:init:apply", { baseURL: baseURL, apiKey: apiKey, model: model }).then(function (r) {
      initState.busy = "";
      if (!r || !r.ok) { initState.msg = ""; initState.err = (r && r.error) || "保存失败"; pageInit(); return; }
      /* new50d：主进程会把地址归一化（剥掉末尾 /chat/completions）；整理过就明说，并让输入框同步成整理后的值 */
      var cleanBase = (r && r.baseURL) ? r.baseURL : baseURL;
      if (r && r.normalized) {
        initState.form = Object.assign({}, initState.form, { base: cleanBase });
        /* pageInit 重绘前会把输入框里的旧值抓回 form.base —— 所以连 DOM 一起改，输入框才会显示整理后的地址 */
        var bi = q("#dsb-init-base"); if (bi) bi.value = cleanBase;
      }
      initState.msg = "已保存，并写入本机 Agent 路由" + (r && r.normalized ? "（地址已自动整理为 " + cleanBase + "：只保留到 /v1 这一级，去掉了末尾多余的路径）" : "") + ((r.notes || []).length ? "（注意：" + r.notes.join("；") + "）" : "");
      initState.probe = r.probe || initState.probe;
      return invokeDsh("dsh:init:direct", { baseURL: cleanBase, apiKey: apiKey, model: model }).then(function (d) {
        initState.direct = d || null;
        if (pageKey === "init") pageInit();
      });
    }).catch(function (e) { initState.busy = ""; initState.err = String((e && e.message) || e); pageInit(); });
  }
  function initInstall() {
    if (initState.busy) return;
    initState.busy = "install"; initState.err = ""; initState.msg = "正在检查/安装 Agent 运行环境（已安装会立刻返回）…"; pageInit();
    invokeDsh("dsh:init:install", null).then(function (r) {
      initState.busy = "";
      if (r && r.ok) { initState.msg = r.already ? "Agent 运行环境已就绪" : "Agent 运行环境已安装"; return initLoad(true); }
      initState.msg = ""; initState.err = (r && r.error) || "安装失败"; pageInit();
    }).catch(function (e) { initState.busy = ""; initState.err = String((e && e.message) || e); pageInit(); });
  }
  function initTestDirect() {
    if (initState.busy) return;
    var baseURL = initVal("#dsb-init-base"), apiKey = initVal("#dsb-init-key"), model = initVal("#dsb-init-model");
    if (!baseURL || !model) { initState.err = "请先填模型网关地址和模型名"; pageInit(); return; }
    initState.busy = "direct"; initState.err = ""; initState.msg = "正在直连测试模型网关…"; initState.direct = null; pageInit();
    invokeDsh("dsh:init:direct", { baseURL: baseURL, apiKey: apiKey, model: model }).then(function (r) {
      initState.busy = ""; initState.msg = ""; initState.direct = r || { ok: false, error: "无返回" }; pageInit();
    }).catch(function (e) { initState.busy = ""; initState.msg = ""; initState.err = String((e && e.message) || e); pageInit(); });
  }
  function initTestRoute() {
    if (initState.busy) return;
    initState.busy = "test"; initState.route = null; initState.err = ""; initState.msg = "正在用本机 Agent 运行环境验证模型与工具链（最多 90 秒）…"; pageInit();
    invokeDsh("dsh:init:test", null).then(function (r) {
      initState.busy = ""; initState.msg = ""; initState.route = r || { ok: false, error: "无返回" }; pageInit();
    }).catch(function (e) { initState.busy = ""; initState.msg = ""; initState.err = String((e && e.message) || e); pageInit(); });
  }
  function pageInit() {
    if (!initState.loaded && !initState.busy) initLoad();
    // 页面每次状态变化都整块重绘 —— 重绘前先把用户已经敲进去的值抓下来，
    // 否则点「测试模型直连」这类操作会把输入框刷回上次保存的值。
    // 但第一次拿到体检数据之前不能抓：那时 input 是按空数据渲染的，抓了会把真实地址/模型名洗成空串。
    var eb = q("#dsb-init-base"), ek = q("#dsb-init-key"), em = q("#dsb-init-model");
    if (eb && initState.painted) initState.form = { base: eb.value || "", key: ek ? (ek.value || "") : "", model: em ? (em.value || "") : "" };
    var pr = initState.probe || { ready: false, items: [], current: {} };
    if (pr && initState.probe) initState.painted = true;
    var cur = pr.current || {};
    var f = initState.form || {};
    var vBase = (f.base != null && f.base !== undefined) ? f.base : (cur.baseURL || "");
    var vModel = (f.model != null && f.model !== undefined) ? f.model : (cur.dshModel || cur.model || "");
    var h = '<div class="dsb-pg-tip">豆芽的联网模型只有两种：<b>内网模式</b>（公司内网网关）和<b>公网模式</b>（DeepSeek 官方 API）。点一个模式自动填好地址和模型名，填上 API Key，再点「保存并初始化」——豆芽会自动写好本机 Agent 路由（不用改任何文件、不用装插件）；最后点「测试 Agent 路由」确认模型和工具链都通。</div>';
    h += '<div class="dsb-br-sec"><i>本机状态' + (pr.ready ? ' · 已就绪' : ' · 还没配齐') + "</i></div>";
    h += '<div class="dsb-br-card">';
    (pr.items || []).forEach(function (it) {
      h += '<div style="display:flex;gap:8px;align-items:flex-start;padding:3px 0;line-height:1.5;">' +
        '<span style="flex:0 0 18px;color:' + (it.ok ? "#2e9e5b" : "#d4380d") + ';">' + (it.ok ? "✓" : "✗") + "</span>" +
        '<span style="flex:1;"><b>' + esc(it.label) + '</b><br><span style="opacity:.75;font-size:12px;word-break:break-all;">' + esc(it.detail || "") + "</span></span></div>";
    });
    h += "</div>";
    h += '<div class="dsb-br-hint">当前主对话通道：引擎 <b>' + esc(cur.engine || "-") + "</b>" +
      (cur.acpProvider ? " ｜ 路由 <b>" + esc(cur.acpProvider) + "</b> / " + esc(cur.acpModel || "-") : "") +
      (cur.baseURL ? " ｜ 网关 <b>" + esc(cur.baseURL) + "</b>" : "") + "</div>";
    /* new50d：本机配置里还存着带 /chat/completions 的旧地址（以前保存时没剥）——提示点一次保存把它改干净 */
    if (cur.baseURLNeedsSave) h += '<div class="dsb-br-hint" style="color:#d4380d;">本机配置里存的地址带了多余的路径（/chat/completions），上面显示的是整理后的可用地址。点一次「保存并初始化」就会把本机配置改干净。</div>';
    h += '<div class="dsb-br-sec"><i>联网模型（两种模式，二选一）</i></div>';
    h += '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px;">';
    initPresets.forEach(function (p) {
      var active = initNormBase(vBase) === p.baseURL;
      h += '<button type="button" class="dsb-kg-tab" data-init-preset="' + p.id + '" style="cursor:pointer;' + (active ? "border-color:#2e9e5b;color:#2e9e5b;font-weight:600;" : "") + '">' + esc(p.label) + '（' + esc(p.short) + "）</button>";
    });
    h += "</div>";
    h += '<div class="dsb-br-hint" style="margin:-2px 0 8px;">内网模式：走公司内网网关，只有连公司网络时能通，Key 可留空（用网关默认）。公网模式：走 DeepSeek 官方 API，能上外网就行，要填你自己的 API Key。</div>';
    h += '<div class="dsb-br-card" style="display:flex;flex-direction:column;gap:8px;">' +
      '<label style="font-size:12px;opacity:.75;">模型网关地址（baseURL，填到 /v1 为止，不要带 /chat/completions；带了会自动去掉）</label>' +
      '<input id="dsb-init-base" class="dsb-br-in" type="text" spellcheck="false" placeholder="https://api.deepseek.com/v1" value="' + esc(vBase) + '">' +
      '<label style="font-size:12px;opacity:.75;">API Key' + (cur.hasKey || cur.routeHasKey ? "（已保存；留空 = 不改）" : "") + "</label>" +
      '<input id="dsb-init-key" class="dsb-br-in" type="password" spellcheck="false" autocomplete="off" value="' + esc(f.key || "") + '" placeholder="' + (cur.routeHasKey ? "已写入本机凭据，留空不改" : "粘贴你的 API Key（内网网关可留空）") + '">' +
      '<label style="font-size:12px;opacity:.75;">模型名</label>' +
      '<input id="dsb-init-model" class="dsb-br-in" type="text" spellcheck="false" placeholder="deepseek-flash" value="' + esc(vModel) + '">' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:4px;">' +
      '<button type="button" class="dsb-br-go" data-go="init-apply" style="cursor:pointer;">' + (initState.busy === "apply" ? "保存中…" : "保存并初始化") + "</button>" +
      '<button type="button" class="dsb-br-go" data-go="init-test" style="cursor:pointer;' + (initState.busy ? "opacity:.5;" : "") + '">' + (initState.busy === "test" ? "验证中（最多 90 秒）…" : "测试 Agent 路由") + "</button>" +
      '<button type="button" class="dsb-br-go" data-go="init-direct" style="cursor:pointer;">测试模型直连</button>' +
      '<button type="button" class="dsb-br-go" data-go="init-install" style="cursor:pointer;">初始化运行环境</button>' +
      "</div></div>";
    if (initState.msg) h += '<div class="dsb-br-hint" style="color:#2e9e5b;">' + esc(initState.msg) + "</div>";
    if (initState.err) h += '<div class="dsb-br-hint" style="color:#d4380d;">' + esc(initState.err) + "</div>";
    if (initState.direct) {
      var dd = initState.direct;
      h += '<div class="dsb-br-card"><b>模型直连</b><p>' + (dd.ok
        ? "✓ 通（" + esc(String(dd.latencyMs || 0)) + " ms" + (dd.reply ? "，返回：" + esc(dd.reply) : "，网关 200；这次没输出正文") + "）"
          + (dd.baseURL && String(vBase || "").trim().replace(/\/+$/, "") !== dd.baseURL ? '<br><span style="opacity:.75;font-size:12px;">实际测试地址：' + esc(dd.baseURL) + "（已自动去掉末尾多余的路径 /chat/completions）</span>" : "")
        : "✗ " + esc(dd.error || "失败") + (dd.diag && dd.diag.fix ? "<br>怎么办：" + esc(dd.diag.fix) : "")) + "</p></div>";
    }
    if (initState.route) {
      var rr = initState.route;
      h += '<div class="dsb-br-card"><b>Agent 路由</b><p>' + (rr.ok
        ? "✓ 通（" + esc(String(rr.ms || 0)) + " ms，模型 " + esc(rr.model || "") + "，返回：" + esc(rr.reply || "") + "）"
        : "✗ " + esc((rr.diag && rr.diag.title) || "验证失败") + "：" + esc(rr.error || "") + (rr.diag && rr.diag.fix ? "<br>怎么办：" + esc(rr.diag.fix) : "")) + "</p></div>";
    }
    // new50b：生图/视频（原来在「AI 生成」页）—— 该页已隐藏；Agent 的 image_generate / video_generate / poster_generate 技能用这个 key（优先级低，放在页底，不配也不挡主流程）
    var wn = initState.wanx || {};
    h += '<div class="dsb-br-sec"><i>生图 / 视频（可选：通义万象）</i></div>';
    h += '<div class="dsb-br-card" style="display:flex;flex-direction:column;gap:8px;">' +
      '<div style="font-size:12px;line-height:1.5;">通义万象 Key：<b>' + (wn.hasKey ? "已配置（" + esc(wn.masked || "已保存") + "）" : "未配置") + "</b>" +
      '<br><span style="opacity:.75;">不配的话，Agent 的「生成图片 / 生成视频 / 生成海报」技能会直接报「未配置 Key」并提示来这里配（不会假装已生成）。</span></div>' +
      '<input id="dsb-init-wanx-key" class="dsb-br-in" type="password" spellcheck="false" autocomplete="off" placeholder="' + (wn.hasKey ? "已保存，留空不改；要换就粘贴新的" : "粘贴通义万象（DashScope）API Key") + '">' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;">' +
      '<button type="button" class="dsb-br-go" data-go="init-save-wanx" style="cursor:pointer;">' + (wn.busy ? "保存中…" : "保存通义万象 Key") + "</button>" +
      '<button type="button" class="dsb-br-go" data-go="init-open-wanx" style="cursor:pointer;">打开作品目录</button></div>' +
      (wn.mediaDir ? '<div class="dsb-br-hint" style="word-break:break-all;">作品目录：' + esc(wn.mediaDir) + "</div>" : "") +
      (wn.msg ? '<div class="dsb-br-hint" style="color:#2e9e5b;">' + esc(wn.msg) + "</div>" : "") +
      (wn.err ? '<div class="dsb-br-hint" style="color:#d4380d;">' + esc(wn.err) + "</div>" : "") +
      "</div>";
    pageBodyEl.innerHTML = h;
  }

  function pageBrain() {
    var kind = wsKind();
    var co = currentCompany();
    var html = '<div class="dsb-kg-switch">' +
      '<button type="button" class="dsb-kg-tab' + (kind === "company" ? " is-on" : "") + '" data-wsk="company">🏢 企业工作区</button>' +
      '<button type="button" class="dsb-kg-tab' + (kind === "personal" ? " is-on" : "") + '" data-wsk="personal">👤 个人工作区</button></div>';
    if (kind === "personal") {
      html += '<div class="dsb-pg-tip">个人工作区：<b>不需要填企业名称，也不用建档</b>。豆芽只按你的个人偏好和对话记忆来配合你。需要企业档案时点上面「企业工作区」。</div>';
      pageBodyEl.innerHTML = html;
      return;
    }
    var know = {};
    try { know = (JSON.parse(getLS("douya-company-knowledge", "{}")) || {})[co.id] || {}; } catch (e) { know = {}; }
    var brainMap = {};
    try { brainMap = JSON.parse(getLS("douya-company-brain", "{}")) || {}; } catch (e) { brainMap = {}; }
    var brain = brainMap[co.id] || null;
    var dirs = [];
    try { dirs = (JSON.parse(getLS("douya-directions", "[]")) || []).filter(function (d) { return d && d.companyId === co.id; }); } catch (e) { dirs = []; }
    var plans = null;
    try { plans = (JSON.parse(getLS("douya-monthly-plans", "{}")) || {})[co.id] || null; } catch (e) { plans = null; }
    var pf = (know && know.profile) || {};
    var hasPf = !!(pf.companyName || pf.industry || pf.summary || pf.products || (pf.coreSellingPoints || []).length);
    // ① 企业名称 + 检索建档（已有档案时按钮 = 重新检索）
    html += '<div class="dsb-br-form"><input id="dsb-br-in" class="dsb-br-in" type="text" placeholder="填企业名称，例如：青禾集团医药有限公司" autocomplete="off" spellcheck="false" value="' + esc(pf.companyName || co.name || "") + '"/>' +
      '<button type="button" class="dsb-br-go" data-go="brain-run">' + (hasPf ? "重新检索" : "开始检索") + "</button></div>" +
      '<div class="dsb-br-target">当前企业：<b>' + esc(co.name || "未命名企业") + "</b>" + (pf.companyName ? "（" + esc(pf.companyName) + "）" : "") + " · 点检索，豆芽联网查公开资料并整理成企业档案</div>";
    // ② 企业档案（本地知识库里已有的画像）
    if (hasPf) {
      html += '<div class="dsb-br-sec"><i>企业档案</i></div><div class="dsb-kg-grid">';
      if (pf.industry) html += '<div class="dsb-kg-item"><span>所属行业</span><b>' + esc(pf.industry) + "</b></div>";
      if (pf.brandPositioning) html += '<div class="dsb-kg-item"><span>品牌定位</span><b>' + esc(pf.brandPositioning) + "</b></div>";
      if (pf.products) html += '<div class="dsb-kg-item dsb-kg-wide"><span>主营产品</span><b>' + esc(pf.products) + "</b></div>";
      if (pf.targetCustomers && pf.targetCustomers.length) html += '<div class="dsb-kg-item dsb-kg-wide"><span>目标客户</span><b>' + esc((pf.targetCustomers || []).join("、")) + "</b></div>";
      html += "</div>";
      if (pf.summary) html += '<div class="dsb-br-card"><b>企业简介</b><p>' + esc(pf.summary) + "</p></div>";
      if (pf.coreSellingPoints && pf.coreSellingPoints.length) {
        html += '<div class="dsb-br-card"><b>核心卖点</b>';
        pf.coreSellingPoints.slice(0, 8).forEach(function (p) { html += "<p>· " + esc(String(p).replace(/\s*\[\d+\]\s*/g, "")) + "</p>"; });
        html += "</div>";
      }
      if (know.facts && know.facts.length) html += '<div class="dsb-br-hint">知识库已收录 ' + know.facts.length + " 条事实（工商 / 官网 / 公开资料）</div>";
    }
    // ③ 企业方向（douya-directions 里属于这家企业的）
    html += '<div class="dsb-br-sec"><i>企业方向</i></div>';
    if (dirs.length) {
      dirs.forEach(function (d) {
        html += '<div class="dsb-br-card"><b>' + esc(d.name || "未命名方向") + (d.status === "active" ? ' <em class="dsb-kg-tag">进行中</em>' : "") + "</b>" +
          (d.summary ? "<p>" + esc(d.summary) + "</p>" : "") +
          (d.problems && d.problems.length ? "<p>要解决的问题：" + esc(d.problems.join("；")) + "</p>" : "") +
          (d.optimization && d.optimization.length ? "<p>优化动作：" + esc(d.optimization.join("；")) + "</p>" : "") +
          (d.expectedPeriodDays ? "<p>预期周期：" + esc(String(d.expectedPeriodDays)) + " 天</p>" : "") + "</div>";
      });
    } else html += '<div class="dsb-pg-empty">这家企业还没有设定方向（在经营规划里定一个方向后，会自动出现在这里）。</div>';
    // ④ 目标与 KPI（月度计划里带 目标/KPI/指标 的节点）
    var kpis = [];
    if (plans && Array.isArray(plans.nodes)) {
      kpis = plans.nodes.filter(function (n) { return n && /KPI|目标|指标|考核/i.test(String(n.title || "")); }).slice(0, 8);
    }
    html += '<div class="dsb-br-sec"><i>目标与 KPI</i></div>';
    if (kpis.length) {
      html += '<div class="dsb-br-card">';
      kpis.forEach(function (k) { html += "<p><b>" + esc(k.date || "") + " · " + esc(k.title || "") + "</b>" + (k.note ? "<br/>" + esc(k.note) : "") + "</p>"; });
      html += "</div>";
    } else html += '<div class="dsb-pg-empty">还没有排目标 / KPI（在月度计划里定了目标与 KPI 后，会自动出现在这里）。</div>';
    // ⑤ 企业大脑检索结果
    html += '<div class="dsb-br-sec"><i>企业大脑 · 检索结果</i></div><div id="dsb-br-out">';
    if (brain) html += brainHtml(pf.companyName || co.name, brain, co);
    else if (!hasPf) html += '<div class="dsb-pg-empty">还没有企业档案：在上面填企业名称，点「开始检索」，豆芽会联网检索并整理成企业档案。</div>';
    else html += '<div class="dsb-pg-empty">这家企业还没跑过「检索建档」：点上面的「重新检索」，补上品牌调性 / 客户分层 / 经营洞察 / 内容切入点 / 营销策略。</div>';
    html += "</div>";
    pageBodyEl.innerHTML = html;
  }
  function chatOnce(messages, maxTokens) {
    var base = (window.api && window.api.backendURL) || "http://127.0.0.1:10119";
    return fetch(base + "/api/chat-once", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: messages, temperature: 0.3, maxTokens: maxTokens || 2200 }),
    }).then(function (r) { return r.json(); });
  }
  var BRAIN_SYS = [
    "你是企业大脑建档助手。根据用户给的企业或项目名称，检索公开信息与行业常识，输出严格的 JSON（不要 markdown 代码块、不要任何解释文字）。",
    'JSON 结构：{"businessModel":"b2b|b2c|unknown","brandTone":"一句话品牌调性","customerSegments":[{"name":"客户类型","pain":"核心痛点","decisionChain":"了解 → 比较 → 决策 → 复购"}],"operatingInsights":[{"title":"洞察标题","why":"为什么","expect":"带来什么"}],"contentAngles":["一句内容切入点"],"marketingStrategy":"200 字以内的营销策略"}',
    "要求：customerSegments 3-5 个、operatingInsights 3-5 条、contentAngles 4-8 条；不确定该主体是什么时，就按名称里的行业词做保守推断，不要编造具体数字与人名。",
  ].join("\n");

  function brainRun() {
    if (pageKey !== "brain") return;
    var input = q("#dsb-br-in", pageBodyEl);
    var out = q("#dsb-br-out", pageBodyEl);
    var btn = q(".dsb-br-go", pageBodyEl);
    var name = String((input && input.value) || "").trim();
    if (!name) { toast("先填企业或项目名称"); if (input) input.focus(); return; }
    var co = currentCompany();
    if (!co.id) { out.innerHTML = '<div class="dsb-pg-err">当前没有企业档案（先登录并建一个企业）</div>'; return; }
    if (btn) { btn.disabled = true; btn.textContent = "检索中…"; }
    out.innerHTML = '<div class="dsb-pg-load">正在检索「' + esc(name) + "」：模型在查资料 + 整理成企业大脑，可能要 30–90 秒，别关窗口…</div>";
    chatOnce([
      { role: "system", content: BRAIN_SYS },
      { role: "user", content: "企业/项目名称：" + name },
    ]).then(function (r) {
      if (!r || !r.ok) throw new Error((r && r.error) || "模型没有返回内容");
      var raw = String(r.content || "");
      var m = raw.match(/\{[\s\S]*\}/);
      if (!m) throw new Error("模型返回的不是 JSON：" + raw.slice(0, 120));
      var j = JSON.parse(m[0]);
      var brain = normBrain(j);
      writeBrain(co.id, brain);
      out.innerHTML = brainHtml(name, brain, co);
      toast("已写入企业大脑 · " + (co.name || name));
    }).catch(function (e) {
      out.innerHTML = '<div class="dsb-pg-err">检索失败：' + esc(String((e && e.message) || e)) + "</div>";
    }).then(function () {
      if (btn) { btn.disabled = false; btn.textContent = "重新检索"; }
    });
  }
  function normBrain(j) {
    function arr(x) { return Array.isArray(x) ? x : []; }
    function s(v, n) { return String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n); }
    var bm = ["b2b", "b2c", "unknown"].indexOf(j && j.businessModel) >= 0 ? j.businessModel : "unknown";
    return {
      generatedAt: Date.now(),
      status: "ready",
      degraded: false,
      businessModel: bm,
      brandTone: s(j && j.brandTone, 200),
      customerSegments: arr(j && j.customerSegments).map(function (x) {
        return { name: s(x && x.name, 60), pain: s(x && x.pain, 300), decisionChain: s(x && x.decisionChain, 300) };
      }).filter(function (x) { return !!x.name; }).slice(0, 6),
      competitors: [],
      platformAccounts: [],
      operatingInsights: arr(j && j.operatingInsights).map(function (x) {
        return { title: s(x && x.title, 80), why: s(x && x.why, 500), expect: s(x && x.expect, 300) };
      }).filter(function (x) { return !!x.title; }).slice(0, 8),
      activitySuggestions: [],
      contentAngles: arr(j && j.contentAngles).map(function (x) { return s(x, 200); }).filter(Boolean).slice(0, 12),
      marketingStrategy: s(j && j.marketingStrategy, 1400),
    };
  }
  function writeBrain(companyId, brain) {
    var map = {};
    try { map = JSON.parse(getLS("douya-company-brain", "{}")) || {}; } catch (e) { map = {}; }
    map[companyId] = brain;
    setLS("douya-company-brain", JSON.stringify(map));
  }
  function brainHtml(name, b, co) {
    var html = '<div class="dsb-br-done"><span class="dsb-br-ok">✓ 检索完成，已写入企业大脑</span><span class="dsb-br-when">' + esc(fmtTime(b.generatedAt)) + " · " + esc(co.name || name) + "</span></div>";
    html += '<div class="dsb-br-sec"><i>品牌调性</i><p>' + esc(b.brandTone || "—") + "</p></div>";
    if (b.customerSegments.length) {
      html += '<div class="dsb-br-sec"><i>客户分层</i>';
      b.customerSegments.forEach(function (c) {
        html += '<div class="dsb-br-card"><b>' + esc(c.name) + "</b>" + (c.pain ? "<p>痛点：" + esc(c.pain) + "</p>" : "") + (c.decisionChain ? "<p>决策链：" + esc(c.decisionChain) + "</p>" : "") + "</div>";
      });
      html += "</div>";
    }
    if (b.operatingInsights.length) {
      html += '<div class="dsb-br-sec"><i>经营洞察</i>';
      b.operatingInsights.forEach(function (o) {
        html += '<div class="dsb-br-card"><b>' + esc(o.title) + "</b>" + (o.why ? "<p>" + esc(o.why) + "</p>" : "") + (o.expect ? "<p>预期：" + esc(o.expect) + "</p>" : "") + "</div>";
      });
      html += "</div>";
    }
    if (b.contentAngles.length) {
      html += '<div class="dsb-br-sec"><i>内容切入点</i><div class="dsb-chips">';
      b.contentAngles.forEach(function (c) { html += '<span class="dsb-chip">' + esc(c) + "</span>"; });
      html += "</div></div>";
    }
    if (b.marketingStrategy) html += '<div class="dsb-br-sec"><i>营销策略</i><p>' + esc(b.marketingStrategy) + "</p></div>";
    html += '<div class="dsb-br-foot"><button type="button" class="dsb-br-reload" data-go="reload">刷新界面，让豆芽立刻用上</button><span class="dsb-br-hint">写完就不用再动它了；下次点「企业大脑」会直接读这份。</span></div>';
    return html;
  }

  /* 设置里去重（new50b）：高级配置里的「模型名称」与「模型接入」页的模型名重复 —— 隐藏这一栏。
     只隐藏 DOM、不动它的 state；保存时原值照回写（值没变，不会改坏配置）。 */
  function hideAdvancedDup() {
    var modal = q(".ant-modal");
    if (!modal) return;
    qa(".field-label", modal).forEach(function (lb) {
      if (!/模型名称/.test(txt(lb) || "")) return;
      if (!lb.classList.contains("dsb-hide")) lb.classList.add("dsb-hide");
      var nx = lb.nextElementSibling;
      if (nx && !nx.classList.contains("dsb-hide")) nx.classList.add("dsb-hide");
    });
  }

  /* 设置弹层：注一行「企业大脑」 */
  function injectSettingsRow() {
    var modal = q(".ant-modal");
    if (!modal) return;
    var board = q(".settings-board", modal);
    if (!board) return;
    // 第十七批：设置里删掉「商城 / 小程序 / 账号」三项（账号顶栏有入口；反馈走顶栏 → 网页版）
    // new50b：「联网模型」与「AI 生成」也隐藏 —— 它们的模型接入（API）卡与「模型接入」页重复；
    //   里面的联网检索/联网搜索、通义万象 Key 已搬进「模型接入」页（见 pageInit 的联网/生图两栏）。
    qa(".settings-board-item", board).forEach(function (b) {
      var nm = txt(q(".settings-board-name", b));
      if (nm === "商城" || nm === "小程序" || nm === "账号" || nm === "联网模型" || nm === "AI 生成"
        || nm === "AI 生成（出图 / 视频 / 海报）" || nm === "视频设计") b.classList.add("dsb-hide");
    });
    if (q("#dsb-brain-item", board)) return;
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "settings-board-item";
    btn.id = "dsb-brain-item";
    btn.innerHTML =
      '<span class="settings-board-icon"><span class="line-ic li-green" style="width:28px;height:28px;display:inline-flex;align-items:center;justify-content:center;">' + IC.brain + "</span></span>" +
      '<span class="settings-board-bd"><span class="settings-board-name">企业大脑</span><span class="settings-board-desc">填企业 / 项目名称，自动检索建档</span></span>' +
      '<span class="settings-board-arrow">›</span>';
    btn.addEventListener("click", function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      var x = q(".ant-modal-close", modal);
      if (x) x.click();
      openPage("brain");
    });
    board.appendChild(btn);
    if (!q("#dsb-init-item", board)) {
      var ib = document.createElement("button");
      ib.type = "button";
      ib.className = "settings-board-item";
      ib.id = "dsb-init-item";
      ib.innerHTML =
        '<span class="settings-board-icon"><span class="line-ic li-green" style="width:28px;height:28px;display:inline-flex;align-items:center;justify-content:center;">' + IC.gear + "</span></span>" +
        '<span class="settings-board-bd"><span class="settings-board-name">模型接入</span><span class="settings-board-desc">填地址与 Key，自动初始化并验证（不用改任何文件）</span></span>' +
        '<span class="settings-board-arrow">›</span>';
      ib.addEventListener("click", function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        var x2 = q(".ant-modal-close", modal);
        if (x2) x2.click();
        openPage("init");
      });
      board.appendChild(ib);
    }
  }

  /* 页内点击分发（除 data-home / data-go 之外的新页面动作） */
  function pageClick(t) {
    if (t.closest("[data-init-preset]")) {
      var pid = t.closest("[data-init-preset]").getAttribute("data-init-preset");
      var pp = initPresets.filter(function (x) { return x.id === pid; })[0];
      if (pp) {
        var ib0 = q("#dsb-init-base"), im0 = q("#dsb-init-model");
        if (ib0) ib0.value = pp.baseURL;
        if (im0) im0.value = pp.model;
        toast("已填入「" + pp.label + "」，点「保存并初始化」");
      }
      return;
    }
    if (t.closest("[data-mkt-tab]")) {
      var tb = t.closest("[data-mkt-tab]");
      mkState.installed = tb.getAttribute("data-mkt-tab") === "installed";
      if (mkState.installed && mkState.cat) mkState.cat = "";
      qa(".dsb-mkt-tab", pageBodyEl).forEach(function (b) { b.classList.toggle("is-on", b === tb); });
      marketLoad(false);
      return;
    }
    if (t.closest("[data-mkt-cat]")) {
      mkState.cat = t.closest("[data-mkt-cat]").getAttribute("data-mkt-cat") || "";
      marketLoad(false);
      return;
    }
    if (t.closest("[data-im-ch]")) {
      imState.sel = t.closest("[data-im-ch]").getAttribute("data-im-ch") || "weixin";
      imState.busy = false;
      if (imState.sel !== "weixin" && imState.qrTimer) { clearTimeout(imState.qrTimer); imState.qrTimer = null; }
      renderIm();
      if (imState.sel === "weixin" && imState.qr && imState.qr.qrcode) wxQrPoll(imState.qr.qrcode, false);
      return;
    }
    if (t.closest("[data-im-qr-cancel]")) {
      if (imState.qrTimer) { clearTimeout(imState.qrTimer); imState.qrTimer = null; }
      imState.qr = null; imState.qrBusy = false; imState.qrLast = "";
      invokeDsh("im:wxqr:cancel", null);
      renderIm();
      return;
    }
    if (t.closest("[data-im-qr-verify]")) {
      var vbox = t.closest(".dsb-qr-box") || pageBodyEl;
      var vin = q("[data-im-qr-code]", vbox);
      if (imState.qr) {
        imState.qr.verifyCode = String((vin && vin.value) || "").replace(/\s+/g, "");
        if (imState.qr.qrcode) { imState.qr.status = "verifying"; renderIm(); wxQrPoll(imState.qr.qrcode, true); }
      }
      return;
    }
    if (t.closest("[data-im-qr]")) {
      if (imState.qrBusy) return;
      if (imState.qrTimer) { clearTimeout(imState.qrTimer); imState.qrTimer = null; }
      imState.qrBusy = true; imState.qr = null; imState.qrLast = "";
      renderIm();
      invokeDsh("im:wxqr:start", null).then(function (r) {
        imState.qrBusy = false;
        if (!r || !r.ok) {
          toast("生成二维码失败：" + ((r && r.error) || "未知错误"));
          if (pageKey === "im") renderIm();
          return;
        }
        imState.qr = { qrcode: r.qrcode, svg: r.svg, status: "wait", verifyCode: "", error: "" };
        imState.qrLast = "wait";
        if (pageKey === "im") renderIm();
        wxQrPoll(r.qrcode, false);
      });
      return;
    }
    if (t.closest("[data-im-connect]")) {
      if (imState.busy) return;
      var pane = t.closest(".dsb-imx-pane") || pageBodyEl;
      var cfg = {};
      qa("[data-im-f]", pane).forEach(function (inp) { cfg[inp.getAttribute("data-im-f") || ""] = String(inp.value || "").trim(); });
      imState.busy = true;
      renderIm();
      toast("正在校验凭据并连接…");
      invokeDsh("im:connect", { id: imState.sel, cfg: cfg }).then(function (r) {
        imState.busy = false;
        if (r && r.ok) toast("已连接：" + ((r.identity && r.identity.name) || imState.sel));
        else toast("连接失败：" + ((r && r.error) || "未知错误"));
        return invokeDsh("im:status", null);
      }).then(function (r2) {
        if (r2 && r2.ok) { imState.data = r2; }
        if (pageKey === "im") renderIm();
      });
      return;
    }
    if (t.closest("[data-im-disconnect]")) {
      invokeDsh("im:disconnect", imState.sel).then(function () {
        toast("已断开：" + imState.sel);
        return invokeDsh("im:status", null);
      }).then(function (r2) {
        if (r2 && r2.ok) imState.data = r2;
        if (pageKey === "im") renderIm();
      });
      return;
    }
    if (t.closest("[data-im-refresh]")) { pageIm(); return; }
    if (t.closest("[data-ctx-range]")) {
      ctxState.range = Number(t.closest("[data-ctx-range]").getAttribute("data-ctx-range")) === 30 ? 30 : 7;
      renderCtx();
      return;
    }
    if (t.closest("[data-ctx-group]")) {
      ctxState.group = t.closest("[data-ctx-group]").getAttribute("data-ctx-group") || "";
      renderCtx();
      return;
    }
    if (t.closest("[data-ctx-refresh]")) { pageCtx(); return; }
    if (t.closest("[data-au-tab]")) {
      autoState.tab = t.closest("[data-au-tab]").getAttribute("data-au-tab") === "runs" ? "runs" : "tasks";
      renderAuto();
      return;
    }
    if (t.closest("[data-au-filter]")) { autoState.filter = t.closest("[data-au-filter]").getAttribute("data-au-filter") || "all"; renderAuto(); return; }
    if (t.closest("[data-au-new]")) { openAutoModal(); return; }
    if (t.closest("[data-au-refresh]")) { autoLoad(); return; }
    if (t.closest("[data-au-act]")) {
      var b = t.closest("[data-au-act]");
      autoAct(b.getAttribute("data-au-act"), b.getAttribute("data-au-id") || "");
      return;
    }
  }

  /* ── 定位 / 显隐 ─────────────────────────────────────── */
  function setStyle(el, prop, val) {
    if (el && el.style[prop] !== val) el.style[prop] = val;
  }

  function render() {
    injectLoginPet();
    // 登录页没有 .app-body，syncWinMode 必须放在 !body 的提前 return 之前，否则登录页永远不会缩窗
    syncWinMode();
    var body = q(".app-body");
    var main = q(".main");
    try { document.body.classList.toggle("dsb-side-on", !!body); } catch (e) {}
    // 面板打开时给 body 打标：CSS 据此把工作页（.dw-side/.dw-main）藏掉，避免和 #dsb-page 叠在一起
    try { document.body.classList.toggle("dsb-page-on", !!body && !!pageKey); } catch (e) {}
    if (!body) {
      if (botEl) { setStyle(botEl, "display", "none"); setStyle(pillEl, "display", "none"); setStyle(panelEl, "display", "none"); }
      if (sideEl) setStyle(sideEl, "display", "none");
      if (pageEl) setStyle(pageEl, "display", "none");
      try { document.body.classList.remove("dsb-stats-on"); } catch (e) {}
      return;
    }
    if (sideEl) setStyle(sideEl, "display", "flex");
    if (pageEl) setStyle(pageEl, "display", pageKey ? "flex" : "none");
    syncCompany();
    syncSessions();
    try { dropEmptyChat(false); } catch (e) {}
    try { syncWelcomeBot(); } catch (e) {}
    syncWorkSide();
    injectSettingsRow();
    hideAdvancedDup();
    reflectModuleNav();
    updatePerm();
    if (!main) {
      if (botEl) { setStyle(botEl, "display", "none"); setStyle(pillEl, "display", "none"); setStyle(panelEl, "display", "none"); }
      try { document.body.classList.remove("dsb-stats-on"); } catch (e) {}
      return;
    }

    var r = main.getBoundingClientRect();
    var busy = isBusy();
    try { watchTaskDone(busy); } catch (e) {}

    if (document.body.classList.contains("dsb-stats-on") !== !!openState) document.body.classList.toggle("dsb-stats-on", !!openState);
    var sig = [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height), Math.round(window.innerWidth), Math.round(window.innerHeight), busy, openState, pageKey].join(",");
    if (sig !== lastSig) {
      lastSig = sig;
      setStyle(botEl, "display", "flex");
      setStyle(botEl, "left", Math.round(r.left + 14) + "px");
      setStyle(botEl, "top", Math.round(r.top + 6) + "px");
      if (botEl.classList.contains("is-busy") !== busy) botEl.classList.toggle("is-busy", busy);
      var wantText = busy ? "AI正在控制电脑" : "待命";
      if (statusTextEl.textContent !== wantText) statusTextEl.textContent = wantText;

      var rightGap = Math.round(window.innerWidth - r.right + 10);
      var ib = q(".inputbar") || q(".dw-composer");
      var ibTop = ib ? ib.getBoundingClientRect().top : r.bottom - 94;
      var top = Math.round(r.top + 54);
      setStyle(pillEl, "display", openState ? "none" : "inline-flex");
      if (!openState) {
        setStyle(pillEl, "left", Math.round(r.right - 86) + "px");
        setStyle(pillEl, "top", Math.round(r.top + 14) + "px");
      }
      setStyle(panelEl, "display", openState ? "flex" : "none");
      if (openState) {
        setStyle(panelEl, "top", top + "px");
        setStyle(panelEl, "right", rightGap + "px");
        var h = Math.max(180, Math.round(ibTop - top - 10));
        setStyle(panelEl, "height", h + "px");
        setStyle(panelEl, "maxHeight", h + "px");
      }
    }
  }

  /* 数据入口：引擎 SSE 帧 → 渲染层 CustomEvent */
  window.addEventListener("dsb:stats", function (e) {
    var d = e && e.detail;
    if (!d || typeof d !== "object") return;
    lastStats = d;
    renderBody(d);
    try { if (!openState) { openState = true; setLS("dsb-stats-open", "1"); } } catch (x) {}
    lastSig = "";
    render();
  });
  window.addEventListener("dsb:usage", function (e) {
    var d = e && e.detail;
    if (!d || typeof d !== "object") return;
    if (!lastStats) return;
    if (!lastStats.ctx) lastStats.ctx = {};
    if (d.used != null) lastStats.ctx.used = Number(d.used) || 0;
    if (d.size != null) lastStats.ctx.size = Number(d.size) || 0;
    lastStats.ctx.pct = lastStats.ctx.size ? Math.round((lastStats.ctx.used / lastStats.ctx.size) * 1000) / 10 : 0;
    lastStats.ctx.free = Math.max(0, (lastStats.ctx.size || 0) - (lastStats.ctx.used || 0));
    renderBody(lastStats);
  });

  /* ══════════════ new39 · 欢迎区：AI 动态机器人（眼睛跟着鼠标走） ══════════════ */
  var botUid = "";
  var botRaf = 0;
  function authName() {
    try {
      var u = JSON.parse(getLS("douya-auth-user", "{}"));
      return String((u && (u.username || u.name)) || "").trim();
    } catch (e) { return ""; }
  }
  function botSvg() {
    return '<div class="dsb-bot">' +
      '<div class="dsb-bot-halo" aria-hidden="true"></div>' +
      '<svg class="dsb-bot-fig" viewBox="0 0 180 160" width="156" height="139" aria-hidden="true">' +
        '<defs>' +
          '<linearGradient id="dsbBotHead" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#EEECF8"/></linearGradient>' +
          '<linearGradient id="dsbBotVisor" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2E2C4A"/><stop offset="1" stop-color="#191830"/></linearGradient>' +
        '</defs>' +
        '<ellipse class="dsb-bot-shadow" cx="90" cy="150" rx="42" ry="6" fill="#1C1B33" opacity=".10"/>' +
        '<g class="dsb-bot-head">' +
          '<line x1="90" y1="28" x2="90" y2="12" stroke="#8C84C9" stroke-width="3" stroke-linecap="round"/>' +
          '<circle cx="90" cy="9" r="5.5" fill="#A076E2"/>' +
          '<circle cx="24" cy="80" r="11" fill="#FFB4A2"/><circle cx="156" cy="80" r="11" fill="#FFB4A2"/>' +
          '<rect x="20" y="26" width="140" height="102" rx="46" fill="url(#dsbBotHead)" stroke="#E3E0F0" stroke-width="1.5"/>' +
          '<rect x="42" y="48" width="96" height="52" rx="26" fill="url(#dsbBotVisor)"/>' +
          '<g class="dsb-bot-eye dsb-bot-eye-l"><circle cx="72" cy="74" r="13" fill="#F6F4FF"/><g class="dsb-bot-pupil"><circle cx="72" cy="74" r="6.6" fill="#1C1B33"/><circle cx="69.4" cy="71.4" r="2.1" fill="#FFFFFF" opacity=".9"/></g></g>' +
          '<g class="dsb-bot-eye dsb-bot-eye-r"><circle cx="108" cy="74" r="13" fill="#F6F4FF"/><g class="dsb-bot-pupil"><circle cx="108" cy="74" r="6.6" fill="#1C1B33"/><circle cx="105.4" cy="71.4" r="2.1" fill="#FFFFFF" opacity=".9"/></g></g>' +
          '<circle cx="35" cy="112" r="6" fill="#FFB4A2" opacity=".5"/><circle cx="145" cy="112" r="6" fill="#FFB4A2" opacity=".5"/>' +
        '</g>' +
      "</svg></div>";
  }
  function syncWelcomeBot() {
    var host = q(".dsb-welcome-bot");
    if (!host) return;
    var nm = authName() || "你好";
    if (host.getAttribute("data-bot-ready") === "1" && botUid === nm) return;
    botUid = nm;
    host.setAttribute("data-bot-ready", "1");
    host.innerHTML = botSvg() + '<div class="dsb-bot-say"><b>' + esc(nm) + "</b>，我能帮你做些什么？</div>";
  }
  function onBotPointer(ev) {
    if (botRaf) return;
    var px = ev.clientX, py = ev.clientY;
    botRaf = requestAnimationFrame(function () {
      botRaf = 0;
      var fig = q(".dsb-bot-fig");
      if (!fig) return;
      var head = q(".dsb-bot-head", fig);
      var eye = q(".dsb-bot-eye-l", fig);
      if (!head || !eye) return;
      var r = eye.getBoundingClientRect();
      var cx = r.left + r.width / 2 + (r.width * 0.5), cy = r.top + r.height / 2;
      var hr = head.getBoundingClientRect();
      var hx = hr.left + hr.width / 2, hy = hr.top + hr.height / 2;
      var dx = px - cx, dy = py - cy;
      var d = Math.sqrt(dx * dx + dy * dy) || 1;
      var k = Math.min(1, d / 260);
      var ox = (dx / d) * 6.2 * k, oy = (dy / d) * 5.2 * k;
      var t = "translate(" + ox.toFixed(2) + "px," + oy.toFixed(2) + "px)";
      qa(".dsb-bot-pupil", fig).forEach(function (p) { p.style.transform = t; });
      var tilt = Math.max(-5, Math.min(5, (px - hx) / 46));
      head.style.transform = "rotate(" + tilt.toFixed(2) + "deg)";
    });
  }
  document.addEventListener("pointermove", onBotPointer, { passive: true });
  document.addEventListener("mousemove", onBotPointer, { passive: true });

  // ════ [new51] ① 门禁详情折叠：引擎把【交付门禁（未通过 · 只读裁判）】/【待确认事项】拼成一条带标记的
  //   notice（⟨DSB_GATE_FOLD⟩{json}）。对话正文里不再出现整段门禁报告 —— 这里把它渲染成默认收起的 <details>，
  //   状态条另有「交付门禁未通过 · N 类问题」。证据（文件 + 行号 + code + 原文）全保留，用户点开才看。
  //   标记必须与主进程 agentEngineDsh.js 的 GATE_FOLD_MARK 一致。
  var GATE_FOLD_MARK = "\u27e8DSB_GATE_FOLD\u27e9";
  function foldGateNotices() {
    qa('[data-msg-notice="1"]').forEach(function (el) {
      if (el.querySelector("details.dsb-fold")) return;
      var raw = String(el.textContent || "");
      if (raw.indexOf(GATE_FOLD_MARK) !== 0) return;
      var p = null;
      try { p = JSON.parse(raw.slice(GATE_FOLD_MARK.length)); } catch (e) { return; }
      if (!p || !Array.isArray(p.parts) || !p.parts.length) return;
      var blocking = Number(p.blocking) || 0;
      var pending = Number(p.pending) || 0;
      var title = blocking > 0
        ? ("交付门禁未通过 · " + blocking + " 类问题" + (pending ? " · 待确认 " + pending + " 处" : ""))
        : ("待确认事项 " + pending + " 处（不阻断）");
      var body = p.parts.map(function (x) {
        return '<pre class="dsb-fold-pre">' + esc(String((x && x.text) || "").replace(/^\n+/, "")) + "</pre>";
      }).join("");
      el.classList.add("dsb-fold-host");
      el.innerHTML = '<details class="dsb-fold"><summary>' + esc(title)
        + '<span class="dsb-fold-tip">门禁只读 · 点开看完整清单与证据</span></summary>'
        + '<div class="dsb-fold-body">' + body + "</div></details>";
    });
  }

  var timerPending = null;
  function schedule() {
    if (timerPending) return;
    timerPending = setTimeout(function () { timerPending = null; try { render(); } catch (e) {} try { foldGateNotices(); } catch (e) {} }, 60);
  }

  function start() {
    watchTheme();
    initSky();
    build();
    buildSide();
    initPet();
    initKeys();
    renderBody(lastStats);
    if (sideEl && !sideOpen) sideEl.classList.add("is-collapsed");
    new MutationObserver(schedule).observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "placeholder", "disabled"],
    });
    window.addEventListener("resize", schedule);
    schedule();
  }

  if (document.body) start();
  else window.addEventListener("DOMContentLoaded", start);
})();


/* ════ [fix-2026-12-22 第十七批] ① Ctrl+V 粘贴截图 → 附件  ② 助手回复下方「复制」按钮 ════
   ① 粘贴：聊天输入框（TextArea，data-home-ask="input"）原本既没有前端 onPaste，主进程也没引
      clipboard。包内对 TextArea 补了 onPaste → 调这里 window.__douyaPaste(ev, mS)：只有剪贴板里
      确为图片时才 preventDefault，然后经 window.api.saveClipboardImage()（主进程 clipboard.readImage()
      → 落 %TEMP%/douya-clipboard/paste-*.png）拿路径，交回包内原生 mS() 追加附件 —— 与「上传选图 /
      拖图进窗」完全同一条路。纯文字粘贴不拦，走默认行为。
   ② 复制：助手消息（.msg.assistant > .msg-asst-col）原来只有「正文 + 失败块 + 思考过程」，
      没有任何操作栏。这里用 MutationObserver 给每条助手回复的列底部挂一个「复制」小按钮，
      取 .msg-bubble 的 innerText（渲染后纯文本，不含 ** / # 等 Markdown 标记）。
   两件事都只写 DOM / 走既有 IPC，不碰引擎、不碰发送链路；删掉本段即回退。 */
(function () {
  // ---- ① 粘贴截图 ----
  window.__douyaPaste = function (ev, addFiles) {
    try {
      var cd = ev && ev.clipboardData;
      var items = cd && cd.items ? Array.prototype.slice.call(cd.items) : [];
      var hasImg = false;
      for (var i = 0; i < items.length; i++) {
        if (items[i] && items[i].kind === "file" && /^image\//i.test(items[i].type || "")) { hasImg = true; break; }
      }
      if (!hasImg) return; // 纯文字粘贴：放行默认行为
      ev.preventDefault();
      var api = window.api;
      if (!api || typeof api.saveClipboardImage !== "function") {
        console.warn("[dsb-paste] 主进程还没有 saveClipboardImage 通道，需更新客户端");
        return;
      }
      api.saveClipboardImage().then(function (res) {
        if (res && res.ok && res.path) { try { addFiles([res.path]); } catch (e) {} }
        else console.warn("[dsb-paste] 剪贴板图片没存下来：", res);
      }).catch(function (e) { console.warn("[dsb-paste] 异常：", e); });
    } catch (e) { console.warn("[dsb-paste] 异常：", e); }
  };

  // ---- ② 助手回复「复制」按钮 ----
  var COPY_CSS = '.dsb-copy-btn{display:inline-block;margin:2px 2px 0 0;padding:1px 10px;font-size:12px;line-height:18px;'
    + 'color:var(--text-dim,#8a8f98);background:transparent;border:1px solid var(--border,rgba(0,0,0,.14));border-radius:6px;'
    + 'cursor:pointer;align-self:flex-end;opacity:.78;transition:opacity .12s}'
    + '.dsb-copy-btn:hover{opacity:1;color:var(--text,#1f1e1d);border-color:var(--border-strong,rgba(0,0,0,.28))}'
    + '.dsb-copy-btn.done{color:var(--green,#3a9e58);border-color:var(--green,#3a9e58)}';
  function ensureCss() {
    if (document.getElementById("dsb-copy-style")) return;
    var st = document.createElement("style");
    st.id = "dsb-copy-style";
    st.textContent = COPY_CSS;
    (document.head || document.documentElement).appendChild(st);
  }
  function copyPlain(text) {
    function legacy() {
      try {
        var ta = document.createElement("textarea");
        ta.value = text; ta.setAttribute("readonly", "");
        ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
        document.body.appendChild(ta); ta.select();
        var ok = false; try { ok = document.execCommand("copy"); } catch (e) {}
        document.body.removeChild(ta); return ok;
      } catch (e) { return false; }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { return true; }, legacy);
    }
    return Promise.resolve(legacy());
  }
  function attachCopyBtn(col) {
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "dsb-copy-btn";
    btn.textContent = "复制";
    btn.title = "复制这条回复的纯文本";
    btn.addEventListener("click", function (ev) {
      ev.preventDefault(); ev.stopPropagation();
      var b = col.querySelector(":scope > .msg-bubble");
      var t = b ? String(b.innerText || "") : "";
      if (!t.trim()) return;
      copyPlain(t).then(function (ok) {
        btn.textContent = ok ? "已复制" : "复制失败";
        btn.classList.toggle("done", !!ok);
        setTimeout(function () { btn.textContent = "复制"; btn.classList.remove("done"); }, 1500);
      });
    });
    col.appendChild(btn);
  }
  function enhance() {
    ensureCss();
    document.querySelectorAll(".msg.assistant .msg-asst-col").forEach(function (col) {
      if (col.querySelector(":scope > .dsb-copy-btn")) return;
      if (!col.querySelector(":scope > .msg-bubble")) return;
      attachCopyBtn(col);
    });
  }
  var t = null;
  function sch() { if (t) return; t = setTimeout(function () { t = null; try { enhance(); } catch (e) {} }, 150); }
  if (document.body) sch();
  else window.addEventListener("DOMContentLoaded", sch);
  try { new MutationObserver(sch).observe(document.body || document.documentElement, { childList: true, subtree: true }); } catch (e) {}
})();

/* ════ new61 · E：正文里的 Windows 路径 → 可点的「📁 文件名」小标签（点击在资源管理器定位；是文件夹就直接打开） ════
   老板原话：「不要把文件地址在正文文字上显示，要做成点击就可以跳转到文件夹的。」
   · 只处理已定稿的气泡（页面里有 [data-chat-generating="1"] 正在生成时不碰，避免和 React 重渲染打架）；
   · 把文本节点里的 C:\...\x.md / D:/... 这类 Windows 绝对路径换成小标签（标题 hover 看完整路径，正文只显文件名），
     点击 → window.api.showInFolder(完整路径)（主进程：文件夹直接打开，文件在资源管理器里选中）；
   · 只扫 .msg-bubble 的文本节点（跳过 <pre> 代码块、已有 <a> 和已处理的标签）；处理过的气泡打 data-dsb-path="1"，不重复处理；
   · 幂等标记 __DSB_PATH_CHIP__；删掉本段即回退。 */
(function () {
  "use strict";
  if (window.__DSB_PATH_CHIP__) return;
  window.__DSB_PATH_CHIP__ = true;

  // Windows 绝对路径：盘符 + 斜杠 + 至少一段；到空白 / 引号 / 中英文标点为止
  var PATH_RE = /[A-Za-z]:[\\\/][^\s"'<>|*?\r\n，。；：、（）()【】「」『』]+/g;

  // 纯文本 → 片段数组：[{ t: "text", v }, { t: "path", v }]（DOM 部分只用它；单测也直接测它）
  function splitPaths(text) {
    var s = String(text == null ? "" : text);
    var out = [];
    var last = 0;
    var m;
    PATH_RE.lastIndex = 0;
    while ((m = PATH_RE.exec(s))) {
      var raw = m[0];
      var p = raw;
      // 前一个字符是英文字母/数字（如 https:）或形如 X:// → 是协议不是盘符，跳过（防 URL 误伤）
      var prevCh = m.index > 0 ? s.charAt(m.index - 1) : "";
      if (/[A-Za-z0-9_]/.test(prevCh) || (raw.charAt(1) + raw.charAt(2) + raw.charAt(3)) === "://") { PATH_RE.lastIndex = m.index + Math.max(1, raw.length); continue; }
      while (p.length > 3 && /[\\\/.]$/.test(p)) p = p.slice(0, -1);
      if (p.length < 5 || !/^[A-Za-z]:[\\\/].+/.test(p)) { PATH_RE.lastIndex = m.index + Math.max(1, raw.length); continue; }
      if (m.index > last) out.push({ t: "text", v: s.slice(last, m.index) });
      out.push({ t: "path", v: p });
      last = m.index + p.length;
      PATH_RE.lastIndex = last;
    }
    if (last < s.length) out.push({ t: "text", v: s.slice(last) });
    return out;
  }
  function chipLabel(p) {
    var s = String(p || "").replace(/[\\\/]+$/, "");
    var i = Math.max(s.lastIndexOf("\\"), s.lastIndexOf("/"));
    return i >= 0 ? s.slice(i + 1) : s;
  }
  window.__DSB_PATH_CHIP_API__ = { splitPaths: splitPaths, chipLabel: chipLabel };

  function ensureCss() {
    if (document.getElementById && document.getElementById("dsb-path-style")) return;
    var st = document.createElement("style");
    st.id = "dsb-path-style";
    st.textContent = ".dsb-path-chip{display:inline-flex;align-items:center;gap:4px;max-width:280px;padding:0 8px;margin:0 2px;"
      + "font-size:12px;line-height:20px;vertical-align:baseline;color:#3a9e58;background:rgba(144,209,46,.10);"
      + "border:1px solid rgba(144,209,46,.38);border-radius:6px;cursor:pointer;text-decoration:none;white-space:nowrap;"
      + "overflow:hidden;text-overflow:ellipsis;user-select:none}"
      + ".dsb-path-chip:hover{background:rgba(144,209,46,.22)}"
      + ".dsb-path-chip:active{transform:translateY(1px)}";
    (document.head || document.documentElement).appendChild(st);
  }

  function pathifyTextNode(node) {
    var text = node && node.nodeValue;
    if (!text || text.length < 5) return;
    if (!/[A-Za-z]:[\\\/]/.test(text)) return;
    var parts = splitPaths(text);
    var hasPath = false;
    for (var i = 0; i < parts.length; i++) if (parts[i].t === "path") { hasPath = true; break; }
    if (!hasPath) return;
    var parent = node.parentNode;
    if (!parent) return;
    var doc = node.ownerDocument || document;
    var frag = doc.createDocumentFragment();
    parts.forEach(function (x) {
      if (x.t === "path") {
        var el = doc.createElement("span");
        el.className = "dsb-path-chip";
        el.setAttribute("data-dsb-path", x.v);
        el.setAttribute("role", "link");
        el.setAttribute("tabindex", "0");
        el.title = "点击在文件夹里定位：" + x.v;
        el.textContent = "📁 " + chipLabel(x.v);
        frag.appendChild(el);
      } else {
        frag.appendChild(doc.createTextNode(x.v));
      }
    });
    parent.replaceChild(frag, node);
  }

  function walkBubbles() {
    if (!document.querySelectorAll || !document.createTreeWalker || typeof NodeFilter === "undefined") return;
    if (document.querySelector && document.querySelector('[data-chat-generating="1"]')) return; // 正在生成：等定稿
    ensureCss();
    var bubbles = document.querySelectorAll(".msg-bubble");
    for (var i = 0; i < bubbles.length; i++) {
      var b = bubbles[i];
      if (b.getAttribute("data-dsb-path") === "1") continue;
      var walker = document.createTreeWalker(b, NodeFilter.SHOW_TEXT, {
        acceptNode: function (n) {
          var p = n.parentNode;
          if (!p) return NodeFilter.FILTER_REJECT;
          var tag = (p.nodeName || "").toUpperCase();
          if (tag === "PRE") return NodeFilter.FILTER_REJECT;
          if (p.closest && p.closest("pre,a,.dsb-path-chip")) return NodeFilter.FILTER_REJECT;
          return NodeFilter.FILTER_ACCEPT;
        },
      }, false);
      var nodes = [];
      var t;
      while ((t = walker.nextNode())) nodes.push(t);
      for (var k = 0; k < nodes.length; k++) { try { pathifyTextNode(nodes[k]); } catch (e) { console.warn('[dsb-path] 路径标签化失败（不影响显示）:', e && e.message); } }
      b.setAttribute("data-dsb-path", "1");
    }
  }

  try {
    document.addEventListener("click", function (ev) {
      var el = ev.target && ev.target.closest ? ev.target.closest(".dsb-path-chip") : null;
      if (!el) return;
      ev.preventDefault(); ev.stopPropagation();
      var p = el.getAttribute("data-dsb-path") || "";
      if (!p) return;
      try {
        if (window.api && typeof window.api.showInFolder === "function") window.api.showInFolder(p);
        else if (window.api && typeof window.api.openPath === "function") window.api.openPath(p);
      } catch (e) {}
    }, true);
  } catch (e) {}

  var pending = null;
  function schedule() {
    if (pending) return;
    pending = setTimeout(function () { pending = null; try { walkBubbles(); } catch (e) { console.warn('[dsb-path] 扫描失败:', e && e.message); } }, 180);
  }
  try {
    if (document.body && typeof MutationObserver === "function") {
      new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true, characterData: true });
      schedule();
    }
  } catch (e) {}
})();

/* ════ new65 · 正文自动贴底：说完停在半路、要手动拉到底 ════
   现象（老板 12-29）：「每次说完 他不会拉到正文最下面 需要手动去拉」。
   取证（宿主 index-*.js 的 WI 组件，不在本文件；这里只说明为什么要在 DOM 层补）：
   ① 它的自动贴底 effect 只认 revision = 消息条数 +「最后一条消息的 content 长度」+（生成中?1:0）。本轮里只要
      引擎把 tool_call 追加在 assistant 后面（renderer 把 tool_call 也当一条消息挂在末尾），o[o.length-1] 就是
      tool_call（content 恒为空）⇒ 助手正文再长 revision 也不变 ⇒ 不触发贴底；
   ② 收尾（finally）里 N 由 1→0 只让 revision 变一次：0ms / rAF / 90ms 三次贴底就收工，可 qPump 还在补帧把
      剩余正文滴完、dsb 的复制按钮/折叠块也要百毫秒后才挂上 ⇒ 内容继续长高，再没人滚；
   ③ 它的 scroll 监听 `y.current = atBottom`：程序刚写到底、scroll 事件晚到而内容又长高 >24px，会把「贴底」
      标志误清成 false，这一轮后面都不再跟。
   修法（只写 scrollTop，不碰 React / 引擎；删掉本段即回退）：
   · 盯主对话容器 .chat（不含微信开发者工具那页的 .chat.dw-chat）：内容一有变化（流式逐字、折叠块/复制按钮晚挂）
     就在 rAF 里把 scrollTop 顶到底——只要「贴底」标志还立着；
   · 贴底判定：离底 ≤24px（与宿主 WI 同阈值）= 贴底；我们上一次写进去的那个位置不算「用户上滚」；
   · 用户自己往上滚（离底 >24px 且 scrollTop 掉到上次写入位置以下）→ 停跟；
     滚回底部 / 发新消息（新 .msg.user 挂上）/ 换会话（整批消息挂上）→ 恢复跟随；
   · 容器不可见（clientHeight=0，比如切到别的页）时不写、也不空转；
   · 幂等标记 __DSB_STICK_BOTTOM__。 */
(function () {
  "use strict";
  if (window.__DSB_STICK_BOTTOM__) return;
  window.__DSB_STICK_BOTTOM__ = true;

  var TOL = 24;        // 离底多少 px 以内算「贴底」（与宿主 WI 的 bottomThreshold 一致）
  var IDLE_MS = 900;   // 最后一次内容变化后再盯多久（覆盖字体/图片/折叠晚一拍的排版）
  var SEL = ".chat:not(.dw-chat):not([data-dsb-stick])";

  // 这次 scroll 事件之后，「贴底」标志还立不立？
  //   lastAuto = 我们上一次写进去的 scrollTop（没写过是 -1）
  function keepStick(scrollTop, scrollHeight, clientHeight, lastAuto) {
    var st = Number(scrollTop) || 0, sh = Number(scrollHeight) || 0, ch = Number(clientHeight) || 0;
    if (ch <= 0) return true;                                    // 容器不可见：不算离底
    if (sh - ch - st <= TOL) return true;                        // 就在底部
    if (lastAuto >= 0 && st >= Number(lastAuto) - 4) return true; // 是我们自己写的那次，只是内容又长高了
    return false;                                                // 用户自己往上滚了
  }

  function isUserMsg(n) {
    try {
      if (!n || n.nodeType !== 1) return false;
      var cls = " " + String(n.className || "") + " ";
      if (cls.indexOf(" msg ") >= 0 && cls.indexOf(" user ") >= 0) return true;
      return !!(n.querySelector && n.querySelector(".msg.user"));
    } catch (e) { return false; }
  }

  function attach(scroller) {
    if (!scroller || scroller.__dsbStickAttached) return;
    scroller.__dsbStickAttached = true;
    if (typeof scroller.setAttribute === "function") scroller.setAttribute("data-dsb-stick", "1");

    var stick = true;      // 贴底标志（初值：跟着底）
    var lastAuto = -1;     // 我们上一次写进去的 scrollTop
    var raf = null;
    var until = 0;         // 盯到什么时候（最后一次变化 + IDLE_MS）

    function nearBottom() {
      var ch = Number(scroller.clientHeight) || 0;
      if (ch <= 0) return true; // 不可见：不用滚，也别空转
      return (Number(scroller.scrollHeight) || 0) - ch - (Number(scroller.scrollTop) || 0) <= TOL;
    }
    function toBottom() {
      try {
        scroller.scrollTop = Number(scroller.scrollHeight) || 0;
        lastAuto = Number(scroller.scrollTop) || 0;
      } catch (e) {}
    }
    function tick() {
      raf = null;
      try {
        if (scroller.isConnected === false) return; // 容器被换掉：交给 scan 重新挂
        if (stick && !nearBottom()) toBottom();
        if (Date.now() < until) {
          if (typeof requestAnimationFrame === "function") raf = requestAnimationFrame(tick);
        }
      } catch (e) {}
    }
    function pump() {
      until = Math.max(until, Date.now() + IDLE_MS);
      if (raf !== null) return;
      if (typeof requestAnimationFrame === "function") { raf = requestAnimationFrame(tick); return; }
      if (stick && !nearBottom()) toBottom(); // 没有 rAF（单测/老环境）：同步贴一次
    }

    try {
      scroller.addEventListener("scroll", function () {
        var was = stick;
        stick = keepStick(scroller.scrollTop, scroller.scrollHeight, scroller.clientHeight, lastAuto);
        if (stick && !was) pump(); // 用户自己滚回底部：恢复跟随
      }, { passive: true });
    } catch (e) {}

    try {
      if (typeof MutationObserver === "function") {
        new MutationObserver(function (muts) {
          for (var i = 0; i < muts.length; i++) {
            var rec = muts[i];
            if (rec && rec.type === "childList" && rec.addedNodes) {
              for (var j = 0; j < rec.addedNodes.length; j++) {
                if (isUserMsg(rec.addedNodes[j])) stick = true; // 发了新消息 / 换了会话：重新跟
              }
            }
          }
          pump();
        }).observe(scroller, { childList: true, subtree: true, characterData: true });
      }
    } catch (e) {}

    pump();
  }

  function scan() {
    try {
      if (typeof document.querySelector !== "function") return;
      var el = document.querySelector(SEL);
      if (el) attach(el);
    } catch (e) {}
  }

  var scanTimer = null;
  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(function () { scanTimer = null; scan(); }, 80);
  }

  try {
    if (document.body && typeof MutationObserver === "function") {
      new MutationObserver(scheduleScan).observe(document.body, { childList: true, subtree: true });
    }
  } catch (e) {}
  scheduleScan();

  window.__DSB_STICK_BOTTOM_API__ = { keepStick: keepStick, isUserMsg: isUserMsg, attach: attach, scan: scan };
})();

/* ════ new57 · 正文引用角标：外链点击交系统浏览器打开（原来 will-navigate 全拦 ⇒ 点了没反应） ════ */
(function () {
  "use strict";
  if (window.__DSB_FOOTNOTE_CLICK__) return;
  window.__DSB_FOOTNOTE_CLICK__ = true;
  document.addEventListener("click", function (ev) {
    var a = ev.target && ev.target.closest ? ev.target.closest("a[href]") : null;
    if (!a) return;
    var href = String(a.getAttribute("href") || "").trim();
    if (!/^https?:\/\//i.test(href)) return; // 页内锚点（脚注上下跳）保持默认行为
    ev.preventDefault();
    try {
      if (window.api && typeof window.api.openExternal === "function") window.api.openExternal(href);
      else window.open(href, "_blank");
    } catch (e) {}
  }, true);
})();

