'use strict';
/**
 * imHub —— DOUYA 3.0 自带的 IM 机器人接入（不依赖 DeepSeek Harness / dsh）
 *
 * 设计：
 *   - 配置写在 userData/im/<channel>.json（{ enabled, config, identity, error, lastAt, updatedAt }），
 *     换电脑只要重新填一遍 token，不需要装任何别的东西。
 *   - 真正能「本机直连」的渠道（轮询拉消息 + 调豆芽本地模型回复）：Telegram / Discord / Slack / Matrix。
 *   - 协议必须靠官方服务器回调或扫码签发的渠道（微信 / 飞书 / 钉钉 / 企业微信 / QQ / WhatsApp / …）
 *     本机没有服务器可接回调，这里如实标 unsupported，不假装能连。
 *   - 收到消息 → POST 127.0.0.1:10119/api/chat-once（豆芽自己的模型接口）→ 原路回发。
 */
const fs = require('fs');
const path = require('path');

const KB = 1024;

function userDataDir() {
  try { return require('electron').app.getPath('userData'); } catch { return path.join(process.env.APPDATA || process.env.HOME || '.', 'douya-claw'); }
}
function storeDir() {
  const d = path.join(userDataDir(), 'im');
  try { fs.mkdirSync(d, { recursive: true }); } catch { /* ignore */ }
  return d;
}
function fileOf(id) { return path.join(storeDir(), String(id).replace(/[^a-z0-9_-]/gi, '') + '.json'); }
function readCfg(id) {
  try { return JSON.parse(fs.readFileSync(fileOf(id), 'utf8')); } catch { return null; }
}
function writeCfg(id, obj) {
  try {
    fs.writeFileSync(fileOf(id), JSON.stringify(Object.assign({ channel: id, updatedAt: Date.now() }, obj), null, 2), 'utf8');
    return true;
  } catch { return false; }
}

/* ───────────── 渠道表：字段 / 是否本机可直连 ───────────── */
const CHANNELS = {
  weixin: {
    label: '微信', mode: 'qr',
    fields: [],
  },
  telegram: {
    label: 'Telegram', mode: 'token',
    fields: [{ k: 'token', label: 'Bot Token', ph: '在 @BotFather 创建机器人后拿到的 token（123456:ABC…）', secret: true }],
  },
  discord: {
    label: 'Discord', mode: 'token',
    fields: [
      { k: 'token', label: 'Bot Token', ph: 'Discord Developer Portal → Bot → Reset Token', secret: true },
      { k: 'channelId', label: '监听频道 ID', ph: 'Discord 设置里开「高级模式」→ 频道右键「复制频道 ID」' },
    ],
  },
  slack: {
    label: 'Slack', mode: 'token',
    fields: [
      { k: 'token', label: 'Bot Token', ph: 'xoxb- 开头（需要 channels:history + chat:write 权限）', secret: true },
      { k: 'channelId', label: '监听频道 ID', ph: '频道名 → 查看频道详情，最底下那串 C 开头的 ID' },
    ],
  },
  matrix: {
    label: 'Matrix', mode: 'token',
    fields: [
      { k: 'homeserver', label: 'Homeserver', ph: 'https://matrix.example.org' },
      { k: 'token', label: 'Access Token', ph: 'Element → 设置 → 帮助与关于 → 高级 → 访问令牌', secret: true },
      { k: 'roomId', label: '房间 ID', ph: '!abcdef:example.org' },
    ],
  },
};
const KNOWN_IDS = ['weixin', 'feishu', 'dingtalk', 'wecom', 'qq', 'slack', 'telegram', 'discord', 'whatsapp', 'wecom-app', 'imessage', 'email', 'matrix', 'office'];

/* ───────────── HTTP 小工具（主进程里用 Node 的 fetch） ───────────── */
function getFetch() {
  if (typeof fetch === 'function') return fetch;
  try { return require('electron').net.fetch; } catch { throw new Error('主进程没有 fetch 可用'); }
}
async function fetchJson(url, opts) {
  const o = opts || {};
  const ac = new AbortController();
  const timer = setTimeout(() => { try { ac.abort(); } catch { /* ignore */ } }, o.timeout || 15000);
  try {
    const res = await getFetch()(url, {
      method: o.method || 'GET',
      headers: Object.assign({ Accept: 'application/json' }, o.body ? { 'Content-Type': 'application/json' } : {}, o.headers || {}),
      body: o.body || undefined,
      signal: ac.signal,
    });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch { /* 非 JSON */ }
    return { ok: res.ok, status: res.status, data, text };
  } finally {
    clearTimeout(timer);
  }
}

const AI_SYS = '你是 DOUYA 3.0（豆芽）的 IM 机器人助手。用简体中文直接回答，简洁、给结论，不要客套，不要自我介绍，不要用表格。';
async function aiReply(text) {
  try {
    const r = await fetchJson('http://127.0.0.1:10119/api/chat-once', {
      method: 'POST',
      body: JSON.stringify({ messages: [{ role: 'system', content: AI_SYS }, { role: 'user', content: String(text || '').slice(0, 4000) }], temperature: 0.4, maxTokens: 900 }),
      timeout: 90000,
    });
    if (r.data && r.data.ok && r.data.content) return String(r.data.content).trim();
    return '（豆芽没连上模型：请先在「设置 → 联网模型」配好再试）';
  } catch (e) {
    return '（豆芽回复失败：' + String((e && e.message) || e).slice(0, 80) + '）';
  }
}

/* ───────────── 各渠道适配器 ───────────── */
function tgApi(tok, method, payload) {
  const url = 'https://api.telegram.org/bot' + tok + '/' + method;
  return fetchJson(url, payload ? { method: 'POST', body: JSON.stringify(payload), timeout: 20000 } : { timeout: 20000 }).then((r) => {
    if (!r.ok || !r.data || r.data.ok === false) throw new Error((r.data && r.data.description) || ('HTTP ' + r.status));
    return r.data.result;
  });
}
/* ───────────── 微信 iLink（扫码登录 · ilinkai.weixin.qq.com） ───────────── */
const WX_BASE = 'https://ilinkai.weixin.qq.com/';
const WX_VER = '2.4.6';
function wxCommon() {
  return { 'iLink-App-Id': 'bot', 'iLink-App-ClientVersion': String((2 << 16) | (4 << 8) | 6) };
}
function wxHeaders(token) {
  const h = Object.assign({}, wxCommon(), {
    'content-type': 'application/json',
    AuthorizationType: 'ilink_bot_token',
    'X-WECHAT-UIN': Buffer.from(String(Math.floor(Math.random() * 4294967295)), 'utf8').toString('base64'),
  });
  if (token) h.Authorization = 'Bearer ' + String(token).trim();
  return h;
}
function wxBaseInfo() { return { channel_version: WX_VER, bot_agent: 'Douya/3.0' }; }
function wxNormBase(v, fallback) {
  let t = String(v || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  if (!t) return fallback || WX_BASE;
  return 'https://' + t + '/';
}
function wxTextOf(m) {
  if (!m || !Array.isArray(m.item_list)) return '';
  for (const it of m.item_list) {
    if (it && it.type === 1 && it.text_item && typeof it.text_item.text === 'string') return it.text_item.text.trim();
  }
  return '';
}
async function wxSendText(base, token, to, text, contextToken) {
  const body = {
    msg: {
      from_user_id: '', to_user_id: to,
      client_id: 'douya-im-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10),
      message_type: 2, message_state: 2,
      item_list: [{ type: 1, text_item: { text: String(text || '').slice(0, 1800) } }],
      ...(contextToken ? { context_token: contextToken } : {}),
    },
    base_info: wxBaseInfo(),
  };
  return fetchJson(base + 'ilink/bot/sendmessage', { method: 'POST', headers: wxHeaders(token), body: JSON.stringify(body), timeout: 20000 });
}
function qrSvg(text) {
  try {
    const QR = require('qrcode/lib/core/qrcode');
    const S = require('qrcode/lib/renderer/svg-tag');
    const q = QR.create(String(text), { errorCorrectionLevel: 'M' });
    return String(S.render(q, { type: 'svg', margin: 1, width: 232, color: { dark: '#1c1b33', light: '#ffffff' } }) || '');
  } catch (e) { return ''; }
}

const ADAPTERS = {
  weixin: {
    async identify(cfg) {
      if (!cfg || !cfg.token) throw new Error('缺微信机器人凭据');
      return { id: String(cfg.accountId || ''), name: '微信 · ' + String(cfg.accountId || 'bot') };
    },
    async start(cfg, ctx) {
      const base = wxNormBase(cfg.baseUrl, WX_BASE);
      let buf = String(cfg.getUpdatesBuf || '');
      const seen = new Set();
      let busy = false;
      const tick = async () => {
        if (busy || ctx.stopped()) return;
        busy = true;
        try {
          const r = await fetchJson(base + 'ilink/bot/getupdates', {
            method: 'POST', headers: wxHeaders(cfg.token),
            body: JSON.stringify({ get_updates_buf: buf, base_info: wxBaseInfo() }), timeout: 40000,
          });
          if (!r.ok) throw new Error('微信 getupdates HTTP ' + r.status);
          const d = r.data || {};
          if (typeof d.get_updates_buf === 'string' && d.get_updates_buf && d.get_updates_buf !== buf) {
            buf = d.get_updates_buf;
            try {
              const cur = readCfg('weixin') || {};
              if (cur.config) writeCfg('weixin', Object.assign({}, cur, { config: Object.assign({}, cur.config, { getUpdatesBuf: buf }) }));
            } catch { /* ignore */ }
          }
          if (ctx.ok) ctx.ok();
          const msgs = Array.isArray(d.msgs) ? d.msgs : [];
          for (const m of msgs) {
            const text = wxTextOf(m);
            const from = m && m.from_user_id ? String(m.from_user_id) : '';
            if (!text || !from) continue;
            const mid = String((m && (m.message_id || m.msg_id || m.client_id)) || '');
            if (mid) { if (seen.has(mid)) continue; seen.add(mid); if (seen.size > 400) seen.delete(seen.values().next().value); }
            ctx.log('in', from.slice(0, 22), text);
            const reply = await aiReply(text);
            ctx.log('out', 'bot', String(reply).slice(0, 120));
            try { await wxSendText(base, cfg.token, from, reply, m.context_token); } catch (e) { ctx.log('out', 'bot', '发送失败：' + String((e && e.message) || e).slice(0, 60)); }
          }
        } catch (e) {
          if (!ctx.stopped()) ctx.fail(e);
        } finally {
          busy = false;
        }
      };
      await tick();
      ctx.setInterval(tick, 1200);
    },
  },
  telegram: {
    async identify(cfg) {
      const me = await tgApi(cfg.token, 'getMe');
      return { id: String(me.id || ''), name: me.username ? '@' + me.username : (me.first_name || 'bot') };
    },
    async start(cfg, ctx) {
      await ADAPTERS.telegram.identify(cfg);
      let offset = 0, busy = false;
      const tick = async () => {
        if (busy || ctx.stopped()) return;
        busy = true;
        try {
          const ups = await tgApi(cfg.token, 'getUpdates', { offset, timeout: 0, allowed_updates: ['message'] });
          const list = Array.isArray(ups) ? ups : [];
          for (const u of list) {
            offset = Math.max(offset, Number(u.update_id) + 1);
            const m = u.message;
            if (!m || !m.text) continue;
            ctx.log('in', (m.from && m.from.username) || 'user', m.text);
            const reply = await aiReply(m.text);
            ctx.log('out', 'bot', reply.slice(0, 120));
            await tgApi(cfg.token, 'sendMessage', { chat_id: m.chat.id, text: reply.slice(0, 4000) });
          }
        } catch (e) {
          ctx.fail(e);
        } finally {
          busy = false;
        }
      };
      await tick();
      ctx.setInterval(tick, 3500);
    },
  },
  discord: {
    async identify(cfg) {
      const r = await fetchJson('https://discord.com/api/v10/users/@me', { headers: { Authorization: 'Bot ' + cfg.token } });
      if (!r.ok || !r.data || !r.data.id) throw new Error((r.data && r.data.message) || ('Discord 校验失败 HTTP ' + r.status));
      return { id: String(r.data.id), name: '@' + (r.data.username || 'bot') };
    },
    async start(cfg, ctx) {
      const me = await ADAPTERS.discord.identify(cfg);
      const base = 'https://discord.com/api/v10';
      const auth = { Authorization: 'Bot ' + cfg.token };
      let lastId = '';
      let busy = false;
      const tick = async () => {
        if (busy || ctx.stopped()) return;
        busy = true;
        try {
          const r = await fetchJson(base + '/channels/' + encodeURIComponent(cfg.channelId) + '/messages?limit=10', { headers: auth });
          if (!r.ok) throw new Error((r.data && r.data.message) || ('Discord HTTP ' + r.status));
          const arr = (Array.isArray(r.data) ? r.data : []).slice().sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
          for (const m of arr) {
            if (lastId && BigInt(m.id) <= BigInt(lastId)) continue;
            lastId = m.id;
            if (!m.author || m.author.id === me.id || m.author.bot) continue;
            const text = String(m.content || '').trim();
            if (!text) continue;
            ctx.log('in', m.author.username || 'user', text);
            const reply = await aiReply(text);
            await fetchJson(base + '/channels/' + encodeURIComponent(cfg.channelId) + '/messages', { method: 'POST', headers: auth, body: JSON.stringify({ content: reply.slice(0, 1900) }), timeout: 20000 });
          }
        } catch (e) {
          ctx.fail(e);
        } finally {
          busy = false;
        }
      };
      await tick();
      ctx.setInterval(tick, 4000);
    },
  },
  slack: {
    async identify(cfg) {
      const r = await fetchJson('https://slack.com/api/auth.test', { method: 'POST', headers: { Authorization: 'Bearer ' + cfg.token } });
      if (!r.ok || !r.data || !r.data.ok) throw new Error((r.data && r.data.error) || ('Slack 校验失败 HTTP ' + r.status));
      return { id: String(r.data.user_id || ''), name: '@' + (r.data.user || 'bot') + (r.data.team ? ' · ' + r.data.team : '') };
    },
    async start(cfg, ctx) {
      await ADAPTERS.slack.identify(cfg);
      const auth = { Authorization: 'Bearer ' + cfg.token };
      let lastTs = '';
      let busy = false;
      const tick = async () => {
        if (busy || ctx.stopped()) return;
        busy = true;
        try {
          const r = await fetchJson('https://slack.com/api/conversations.history?channel=' + encodeURIComponent(cfg.channelId) + '&limit=8', { headers: auth });
          if (!r.ok || !r.data || !r.data.ok) throw new Error((r.data && r.data.error) || ('Slack HTTP ' + r.status));
          const arr = (r.data.messages || []).slice().sort((a, b) => Number(a.ts) - Number(b.ts));
          for (const m of arr) {
            if (lastTs && Number(m.ts) <= Number(lastTs)) continue;
            lastTs = m.ts;
            if (m.bot_id || m.subtype || !m.text) continue;
            const text = String(m.text).trim();
            if (!text) continue;
            ctx.log('in', m.user || 'user', text);
            const reply = await aiReply(text);
            await fetchJson('https://slack.com/api/chat.postMessage', { method: 'POST', headers: auth, body: JSON.stringify({ channel: cfg.channelId, text: reply.slice(0, 3000) }), timeout: 20000 });
          }
        } catch (e) {
          ctx.fail(e);
        } finally {
          busy = false;
        }
      };
      await tick();
      ctx.setInterval(tick, 4000);
    },
  },
  matrix: {
    async identify(cfg) {
      const base = String(cfg.homeserver || '').replace(/\/+$/, '');
      if (!base) throw new Error('缺 homeserver');
      const r = await fetchJson(base + '/_matrix/client/v3/account/whoami', { headers: { Authorization: 'Bearer ' + cfg.token } });
      if (!r.ok || !r.data || !r.data.user_id) throw new Error((r.data && r.data.error) || ('Matrix 校验失败 HTTP ' + r.status));
      return { id: String(r.data.user_id), name: r.data.user_id };
    },
    async start(cfg, ctx) {
      const me = await ADAPTERS.matrix.identify(cfg);
      const base = String(cfg.homeserver || '').replace(/\/+$/, '');
      const auth = { Authorization: 'Bearer ' + cfg.token };
      let since = '';
      let busy = false, txn = 0;
      const tick = async () => {
        if (busy || ctx.stopped()) return;
        busy = true;
        try {
          const r = await fetchJson(base + '/_matrix/client/v3/sync?timeout=0&since=' + encodeURIComponent(since), { headers: auth, timeout: 20000 });
          if (!r.ok || !r.data) throw new Error('Matrix sync HTTP ' + r.status);
          since = String(r.data.next_batch || since);
          const room = r.data.rooms && r.data.rooms.join && r.data.rooms.join[cfg.roomId];
          const evs = (room && room.timeline && room.timeline.events) || [];
          for (const ev of evs) {
            if (ev.type !== 'm.room.message' || !ev.content || ev.content.msgtype !== 'm.text') continue;
            if (ev.sender === me.id) continue;
            ctx.log('in', ev.sender, String(ev.content.body || ''));
            const reply = await aiReply(ev.content.body);
            txn++;
            const url = base + '/_matrix/client/v3/rooms/' + encodeURIComponent(cfg.roomId) + '/send/m.room.message/' + Date.now() + '_' + txn;
            await fetchJson(url, { method: 'PUT', headers: auth, body: JSON.stringify({ msgtype: 'm.text', body: reply.slice(0, 3000) }), timeout: 20000 });
          }
        } catch (e) {
          ctx.fail(e);
        } finally {
          busy = false;
        }
      };
      await tick();
      ctx.setInterval(tick, 4000);
    },
  },
};

/* ───────────── 运行态 ───────────── */
const runtimes = new Map(); // id -> { timer, stopped, identity, error, logs:[] }

function stopChannel(id) {
  const rt = runtimes.get(id);
  if (!rt) return;
  rt.stopped = true;
  if (rt.timer) clearInterval(rt.timer);
  runtimes.delete(id);
}
function stopAll() { for (const id of Array.from(runtimes.keys())) stopChannel(id); }

async function startChannel(id, cfg) {
  const ad = ADAPTERS[id];
  if (!ad) throw new Error('该渠道不支持本机直连');
  stopChannel(id);
  const rt = { timer: null, stopped: false, identity: null, error: '', logs: [] };
  runtimes.set(id, rt);
  const ctx = {
    stopped: () => rt.stopped,
    setInterval: (fn, ms) => { rt.timer = setInterval(fn, ms); },
    fail: (e) => { rt.error = String((e && e.message) || e).slice(0, 200); },
    ok: () => { if (rt.error) rt.error = ''; },
    log: (dir, who, text) => {
      rt.logs.push({ at: Date.now(), dir, who: String(who).slice(0, 40), text: String(text || '').slice(0, 160) });
      if (rt.logs.length > 24) rt.logs.shift();
      try { fs.appendFileSync(path.join(storeDir(), id + '.log'), JSON.stringify({ at: Date.now(), dir, who, text }) + '\n', 'utf8'); } catch { /* ignore */ }
    },
  };
  try {
    await ad.start(cfg, ctx);
    rt.error = '';
    const old = readCfg(id) || {};
    writeCfg(id, Object.assign({}, old, { channel: id, enabled: true, config: cfg, error: '', connectedAt: Date.now() }));
    return true;
  } catch (e) {
    rt.error = String((e && e.message) || e).slice(0, 200);
    writeCfg(id, { channel: id, enabled: false, config: cfg, identity: null, error: rt.error, updatedAt: Date.now() });
    stopChannel(id);
    throw e;
  }
}

function maskVal(f, v) {
  const s = String(v || '');
  if (!f.secret) return s;
  if (!s) return '';
  return s.length <= 8 ? '••••••' : s.slice(0, 4) + '••••••' + s.slice(-4);
}

function status() {
  const channels = KNOWN_IDS.map((id) => {
    const ad = CHANNELS[id];
    const cfgFile = readCfg(id) || {};
    const rt = runtimes.get(id);
    const sup = !!ADAPTERS[id];
    const cfg = cfgFile.config || {};
    return {
      id,
      label: ad ? ad.label : id,
      supported: sup,
      fields: ad ? ad.fields.map((f) => ({ k: f.k, label: f.label, ph: f.ph, secret: !!f.secret, value: f.secret ? maskVal(f, cfg[f.k]) : String(cfg[f.k] || '') })) : [],
      enabled: !!cfgFile.enabled,
      running: !!rt && !rt.stopped,
      connected: !!cfgFile.enabled && !!rt && !rt.stopped && !rt.error,
      identity: cfgFile.identity || null,
      error: (rt && rt.error) || cfgFile.error || '',
      owner: cfgFile.owner || null,
      logs: rt ? rt.logs.slice(-6) : [],
      config: id === 'weixin' ? { accountId: cfg.accountId || '', ownerUserId: cfg.ownerUserId || '', baseUrl: cfg.baseUrl || '' } : cfg,
    };
  });
  const connected = channels.filter((c) => c.connected).length;
  return { ok: true, channels, connected, supportedCount: Object.keys(ADAPTERS).length, store: storeDir() };
}

/* ───────────── IPC ───────────── */
function register(ipcMain) {
  ipcMain.handle('im:status', () => { try { return status(); } catch (e) { return { ok: false, error: String((e && e.message) || e) }; } });
  ipcMain.handle('im:connect', async (_e, payload) => {
    try {
      const id = payload && payload.id;
      const cfg = payload && payload.cfg;
      const c = String(id || '');
      if (!ADAPTERS[c]) return { ok: false, error: '该渠道不支持本机直连' };
      if (CHANNELS[c] && CHANNELS[c].mode === 'qr') return { ok: false, error: '这个渠道用扫码绑定，点「生成二维码」' };
      const prev = readCfg(c) || {};
      const prevCfg = prev.config || {};
      const clean = {};
      (CHANNELS[c].fields || []).forEach((f) => {
        const raw = String((cfg && cfg[f.k]) || '').trim();
        // 渲染层把 secret 字段打了码（含 •）→ 没改就沿用已存的值
        clean[f.k] = f.secret && raw.indexOf('••') >= 0 ? String(prevCfg[f.k] || '') : raw;
      });
      for (const f of CHANNELS[c].fields) if (!clean[f.k]) return { ok: false, error: '还没填：' + f.label };
      stopChannel(c);
      const ad = ADAPTERS[c];
      let identity = null;
      try { identity = await ad.identify(clean); } catch (e) {
        const msg = String((e && e.message) || e).slice(0, 200);
        writeCfg(c, { channel: c, enabled: false, config: clean, identity: null, error: msg, updatedAt: Date.now() });
        return { ok: false, error: msg };
      }
      const old = readCfg(c) || {};
      writeCfg(c, Object.assign({}, old, { channel: c, enabled: true, config: clean, identity, error: '', updatedAt: Date.now() }));
      try { await startChannel(c, clean); } catch (e) {
        return { ok: false, error: String((e && e.message) || e).slice(0, 200) };
      }
      return { ok: true, identity };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });
  ipcMain.handle('im:disconnect', (_e, id) => {
    try {
      const c = String(id || '');
      stopChannel(c);
      const old = readCfg(c) || {};
      writeCfg(c, Object.assign({}, old, { channel: c, enabled: false, error: '' }));
      return { ok: true };
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });
  /* ── 微信扫码绑定（iLink） ── */
  let wxQr = null;
  ipcMain.handle('im:wxqr:start', async () => {
    try {
      const r = await fetchJson(WX_BASE + 'ilink/bot/get_bot_qrcode?bot_type=3', {
        method: 'POST', headers: wxCommon(), body: JSON.stringify({ local_token_list: [] }), timeout: 12000,
      });
      if (!r.ok) return { ok: false, error: '微信服务 HTTP ' + r.status };
      const d = r.data || {};
      const qrcode = String(d.qrcode || '');
      const qrUrl = String(d.qrcode_img_content || '');
      if (!qrcode || !qrUrl) return { ok: false, error: '微信服务没有返回二维码内容' };
      wxQr = { qrcode, qrUrl, baseUrl: WX_BASE, startedAt: Date.now() };
      const svg = qrSvg(qrUrl);
      if (!svg) return { ok: false, error: '二维码生成失败（本机 QR 编码器不可用）' };
      return { ok: true, qrcode, svg };
    } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
  });
  ipcMain.handle('im:wxqr:poll', async (_e, payload) => {
    try {
      if (!wxQr) return { ok: false, status: 'idle', error: '二维码已失效，请重新生成' };
      const qrcode = String((payload && payload.qrcode) || wxQr.qrcode);
      if (qrcode !== wxQr.qrcode) return { ok: false, status: 'idle', error: '二维码已更换，请重新生成' };
      let ep = 'ilink/bot/get_qrcode_status?qrcode=' + encodeURIComponent(qrcode);
      const vc = String((payload && payload.verifyCode) || '').trim();
      if (vc) ep += '&verify_code=' + encodeURIComponent(vc);
      const r = await fetchJson(wxQr.baseUrl + ep, { method: 'GET', headers: wxCommon(), timeout: 40000 });
      if (!r.ok) return { ok: false, status: 'error', error: '微信服务 HTTP ' + r.status };
      const d = r.data || {};
      const st = String(d.status || '');
      if (st === 'scaned_but_redirect' && d.redirect_host) { wxQr.baseUrl = wxNormBase(d.redirect_host, wxQr.baseUrl); return { ok: true, status: 'scaned' }; }
      if (st === 'confirmed') {
        const token = String(d.bot_token || ''), acc = String(d.ilink_bot_id || ''), owner = String(d.ilink_user_id || '');
        if (!token || !acc || !owner) return { ok: false, status: 'failed', error: '微信已授权，但返回的凭据不完整' };
        const baseUrl = wxNormBase(d.baseurl, wxQr.baseUrl || WX_BASE);
        const cfg = { token, accountId: acc, ownerUserId: owner, baseUrl, botId: 'weixin-1' };
        const old = readCfg('weixin') || {};
        writeCfg('weixin', Object.assign({}, old, {
          channel: 'weixin', enabled: true, config: cfg,
          identity: { id: acc, name: '微信 · ' + owner.slice(0, 14) }, owner, error: '', connectedAt: Date.now(),
        }));
        wxQr = null;
        try { await startChannel('weixin', cfg); } catch (e) {
          return { ok: false, status: 'failed', error: '已拿到凭据但启动失败：' + String((e && e.message) || e).slice(0, 120) };
        }
        return { ok: true, status: 'confirmed' };
      }
      if (st === 'binded_redirect') {
        const has = !!(readCfg('weixin') || {}).config;
        return { ok: true, status: 'binded_redirect', error: has ? '这个微信已经绑定过了，可以直接用' : '这个微信已绑定其他机器人，本机没有它的凭据' };
      }
      return { ok: true, status: st || 'wait' };
    } catch (e) {
      const msg = String((e && e.message) || e);
      if (/timeout|abort/i.test(msg)) return { ok: true, status: 'wait' };
      return { ok: false, status: 'error', error: msg };
    }
  });
  ipcMain.handle('im:wxqr:cancel', () => { wxQr = null; return { ok: true }; });

  // 启动时把上次开着的渠道拉起来（失败只记错误，不打扰启动）
  setTimeout(() => {
    try {
      for (const id of Object.keys(ADAPTERS)) {
        const f = readCfg(id);
        if (!f || !f.enabled || !f.config) continue;
        startChannel(id, f.config).catch(() => { /* 状态里有 error */ });
      }
    } catch { /* ignore */ }
  }, 4000);
}

module.exports = { register, status, stopAll, CHANNELS, SUPPORTED: Object.keys(ADAPTERS) };
