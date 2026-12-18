'use strict';
/**
 * dshHub v2 —— 把 dsh 桌面的插件 / 市场 / IM / 上下文数据接进豆芽
 *
 * 铁律：渲染层不直连外网 → 所有读盘、拉目录、解 zstd 都在主进程做，
 * 渲染层只经 preload 的 window.api.invoke('dsh:*') 拿结构化结果。
 * 任何一项失败都 fail-soft 返回 { ok:false, error }，绝不抛到渲染层。
 *
 * v2（第十六批）：
 *   - dsh:im            每个渠道读 ~/.dsh/integrations/dsh-<id>（bots 数 / config.json）+ 插件版本
 *   - dsh:ctxOverview   直接读 dsh-context 插件的 overview-cache.v3 分片（477 会话聚合，纯 JSON 不用解 zstd）
 *   - dsh:market        带分类（目录自带 metadata.categories 中文名）/ 已安装标记 / 最近收录排序
 *   - dsh:openDsh       打开 DeepSeek Harness 桌面版（IM 渠道接入只能在那边扫码/填 token）
 */
const fs = require('fs');
const path = require('path');
const os = require('os');

const DSH_HOME = path.join(os.homedir(), '.dsh');
const CATALOG_URL = 'https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json';
const MARKET_TTL_MS = 24 * 3600 * 1000;
const MARKET_CACHE_V = 2;

// dsh-im 支持的渠道（顺序照 DSH-IM 设置页截图）
const IM_CHANNELS = [
  { id: 'weixin', label: '微信', kind: 'qr' },
  { id: 'feishu', label: '飞书', kind: 'token' },
  { id: 'dingtalk', label: '钉钉', kind: 'token' },
  { id: 'wecom', label: '企业微信', kind: 'qr' },
  { id: 'qq', label: 'QQ', kind: 'token' },
  { id: 'slack', label: 'Slack', kind: 'token' },
  { id: 'telegram', label: 'Telegram', kind: 'token' },
  { id: 'discord', label: 'Discord', kind: 'token' },
  { id: 'whatsapp', label: 'WhatsApp', kind: 'qr' },
  { id: 'wecom-app', label: '企业微信应用', kind: 'token', exp: true },
  { id: 'imessage', label: 'iMessage', kind: 'token', exp: true },
  { id: 'email', label: '邮箱', kind: 'token', exp: true },
  { id: 'matrix', label: 'Matrix', kind: 'token', exp: true },
  { id: 'office', label: 'AI Office', kind: 'token', exp: true },
];

const CAT_ORDER = ['theme', 'agi', 'ui', 'usage', 'identity', 'model', 'session', 'memory', 'tools', 'remote', 'workflow', 'dev', 'skill', 'security', 'notify', 'fun', 'docs', 'browser', 'vision', 'voice', 'git', 'market', 'wsl'];
const CAT_LABEL = {
  agi: 'AGI 架构探索', ui: 'UI 增强', usage: '用量与计费', theme: '主题与外观', model: '模型与账号接入', identity: '身份与通信',
  session: '会话与消息', memory: '记忆', tools: '工具与能力', wsl: 'WSL 与 Windows 互操作', browser: '浏览器与网页', vision: '视觉与多模态',
  voice: '语音与音频', docs: '文档与渲染', skill: '技能包', workflow: '工作流与自动化', git: 'Git 与代码评审', notify: '通知与集成',
  dev: '开发与运行时', security: '安全与权限', remote: '远程与移动端', market: '插件市场与管理', fun: '娱乐',
};

function readJson(p, def) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return def;
  }
}
function profileDir() {
  // new44：豆芽的对话引擎跑的是 acp profile（dshClient 默认 profile='acp'），插件页/已装标记都要跟它对齐。
  // acp 不存在时才退回 desktop。
  const acp = path.join(DSH_HOME, 'profiles', 'acp');
  try { if (fs.existsSync(path.join(acp, 'package.json'))) return acp; } catch { /* ignore */ }
  return path.join(DSH_HOME, 'profiles', 'desktop');
}

/* ───────────── 插件：dsh profile 已装插件（读 package.json 实况） ───────────── */
function installedNames() {
  const pkg = readJson(path.join(profileDir(), 'package.json'), null);
  return pkg && pkg.dependencies ? Object.keys(pkg.dependencies) : [];
}

function listPlugins() {
  try {
    const dir = profileDir();
    const pkg = readJson(path.join(dir, 'package.json'), null);
    if (!pkg || !pkg.dependencies) return { ok: false, error: '找不到 dsh profile 的 package.json' };
    const out = [];
    for (const name of Object.keys(pkg.dependencies)) {
      const meta = readJson(path.join(dir, 'node_modules', name, 'package.json'), null);
      if (!meta) {
        out.push({ name, version: String(pkg.dependencies[name] || '').replace(/^[\^~]/, ''), desc: '' });
        continue;
      }
      let desc = String(meta.description || '').trim().replace(/\s+/g, ' ');
      out.push({ name, version: String(meta.version || ''), desc });
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    let skills = [];
    try {
      const sk = path.join(process.resourcesPath || '', 'skills');
      skills = fs.readdirSync(sk, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
      skills.sort();
    } catch { /* 技能目录缺失不算错 */ }
    return { ok: true, plugins: out, skills, profile: dir };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/* ───────────── IM 机器人：读 dsh-im 的 integrations 配置实况 ───────────── */
function imStatus() {
  try {
    const integRoot = path.join(DSH_HOME, 'integrations', 'dsh-im');
    const settings = readJson(path.join(integRoot, 'settings.json'), null);
    // 兜底：万一写进了 settings/config 里，也尽量数出来（老逻辑保留）
    const looseBots = [];
    try {
      const walk = (o, depth) => {
        if (!o || typeof o !== 'object' || depth > 4) return;
        if (typeof o.channel === 'string' && (o.id || o.botId || o.name)) {
          looseBots.push({ channel: String(o.channel).toLowerCase(), name: String(o.name || o.botName || o.id || o.botId) });
        }
        for (const k of Object.keys(o)) {
          if (Array.isArray(o[k])) o[k].forEach((x) => walk(x, depth + 1));
          else if (o[k] && typeof o[k] === 'object') walk(o[k], depth + 1);
        }
      };
      if (settings) walk(settings, 0);
    } catch { /* ignore */ }

    const channels = IM_CHANNELS.map((c) => {
      const dir = path.join(DSH_HOME, 'integrations', 'dsh-' + c.id);
      let dirExists = false;
      let bots = 0;
      let hasConfig = false;
      try { dirExists = fs.statSync(dir).isDirectory(); } catch { dirExists = false; }
      if (dirExists) {
        try { hasConfig = fs.existsSync(path.join(dir, 'config.json')); } catch { hasConfig = false; }
        try {
          const bd = path.join(dir, 'bots');
          bots = fs.readdirSync(bd).length;
        } catch { bots = 0; }
        if (!bots) {
          const cfg = readJson(path.join(dir, 'config.json'), null);
          if (cfg) {
            if (Array.isArray(cfg.bots)) bots = cfg.bots.length;
            else if (cfg && typeof cfg === 'object' && cfg.botToken) bots = 1;
          }
        }
      }
      const loose = looseBots.filter((b) => b.channel === c.id || b.channel === 'dsh-' + c.id);
      if (loose.length > bots) bots = loose.length;
      return {
        id: c.id, label: c.label, kind: c.kind, exp: !!c.exp,
        connected: bots > 0, bots, dirExists, hasConfig,
        dir,
      };
    });

    let pluginVersion = '';
    try {
      const meta = readJson(path.join(profileDir(), 'node_modules', '@xmanrui', 'dsh-im', 'package.json'), null);
      pluginVersion = (meta && meta.version) || '';
    } catch { /* ignore */ }
    return {
      ok: true,
      configured: !!settings,
      pluginInstalled: !!pluginVersion,
      pluginVersion,
      settingsPath: path.join(integRoot, 'settings.json'),
      channels,
      connected: channels.filter((c) => c.connected).length,
      completed: channels.filter((c) => c.connected).length,
      total: channels.length,
    };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/* ───────────── 上下文洞察：dsh-context 插件的 overview-cache 分片聚合 ───────────── */
function shardDir() {
  return path.join(DSH_HOME, 'storages', 'dsh-context', 'overview-cache.v3');
}

function costCny(costObj, prices, usdToCny) {
  // costObj: {provider:{model:{peak|off:{uncached,cacheRead,cacheWrite,output}}}}
  let cny = 0;
  let priced = false;
  let unpriced = false;
  if (!costObj || typeof costObj !== 'object') return { cny: 0, priced: false, unpriced: false };
  for (const prov of Object.keys(costObj)) {
    const models = costObj[prov];
    if (!models || typeof models !== 'object') continue;
    for (const model of Object.keys(models)) {
      const tiers = models[model] || {};
      let pm = null;
      try {
        const ss = require('./sessionStats');
        pm = ss.priceFor(prices, model);
      } catch { pm = null; }
      for (const tierKey of Object.keys(tiers)) {
        const t = tiers[tierKey] || {};
        const tierName = tierKey === 'peak' ? 'peak' : 'offPeak';
        const tbl = pm ? ((pm.CNY || pm.USD || {})[tierName] || null) : null;
        if (!tbl) { unpriced = true; continue; }
        const rate = pm.CNY ? 1 : (usdToCny || 7.2);
        const v = (
          (Number(t.uncached) || 0) * (Number(tbl.cacheMiss) || 0) +
          (Number(t.cacheRead) || 0) * (Number(tbl.cacheHit) || 0) +
          (Number(t.cacheWrite) || 0) * (Number(tbl.cacheMiss) || 0) +
          (Number(t.output) || 0) * (Number(tbl.output) || 0)
        ) / 1e6 * rate;
        cny += v;
        priced = true;
      }
    }
  }
  return { cny, priced, unpriced };
}

function mergeCostInto(acc, costObj) {
  if (!costObj || typeof costObj !== 'object') return;
  for (const prov of Object.keys(costObj)) {
    const models = costObj[prov];
    if (!models || typeof models !== 'object') continue;
    acc[prov] = acc[prov] || {};
    for (const model of Object.keys(models)) {
      const tiers = models[model] || {};
      acc[prov][model] = acc[prov][model] || {};
      for (const tierKey of Object.keys(tiers)) {
        const t = tiers[tierKey] || {};
        const slot = acc[prov][model][tierKey] = acc[prov][model][tierKey] || { uncached: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
        slot.uncached += Number(t.uncached) || 0;
        slot.cacheRead += Number(t.cacheRead) || 0;
        slot.cacheWrite += Number(t.cacheWrite) || 0;
        slot.output += Number(t.output) || 0;
      }
    }
  }
}

function ymdOf(ts) {
  const d = new Date(Number(ts) || 0);
  const p = (n) => (n < 10 ? '0' : '') + n;
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

let __ovCache = null; // { maxM, fileCount, data }

function ctxOverview() {
  try {
    const dir = shardDir();
    let files = [];
    let maxM = 0;
    let fileCount = 0;
    try {
      files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
      fileCount = files.length;
      for (const f of files) {
        try { maxM = Math.max(maxM, fs.statSync(path.join(dir, f)).mtimeMs); } catch { /* ignore */ }
      }
    } catch {
      return { ok: false, error: '没找到 dsh 上下文缓存（' + dir + '）。先在 DeepSeek Harness 里聊过一次再来。' };
    }
    if (!fileCount) return { ok: false, error: '上下文缓存目录是空的：' + dir };
    if (__ovCache && __ovCache.maxM === maxM && __ovCache.fileCount === fileCount) return Object.assign({ ok: true }, __ovCache.data);

    let ss = null;
    try { ss = require('./sessionStats'); } catch { ss = null; }
    const prices = ss ? ss.loadPrices() : { usdToCny: 7.2, aliases: {}, models: {} };

    const seen = Object.create(null);
    const dayMap = Object.create(null);
    const toolMap = Object.create(null);
    const toolMsMap = Object.create(null);
    const cmdMap = Object.create(null);
    const comp = { system: 0, tools: 0, skill: 0, inject: 0, user: 0, reasoning: 0, answer: 0, call: 0, tool: 0 };
    const tot = {
      sessions: 0, archived: 0, turns: 0, steps: 0, tokens: 0, cost: 0, priced: 0, pricedTotal: 0,
      uncached: 0, cacheRead: 0, cacheWrite: 0, output: 0,
      toolCalls: 0, toolMs: 0, wallMs: 0, modelCalls: 0, genMs: 0, reasoningMs: 0, textMs: 0, toolArgMs: 0, ttftMs: 0,
      speedTokens: 0, speedMs: 0, skills: 0, commands: 0, requests: 0, compactions: 0,
    };
    const sessions = [];

    for (const f of files) {
      const j = readJson(path.join(dir, f), null);
      if (!j || !Array.isArray(j.sessions)) continue;
      for (const s of j.sessions) {
        const mat = s && s.materialization;
        if (!mat || !mat.facts || !mat.values) continue;
        const facts = mat.facts;
        const id = String(facts.id || '');
        if (!id || seen[id]) continue;
        seen[id] = 1;
        const v = mat.values;
        const t = v.contextTimeline || {};
        const meta = v.sessionListMetadata || {};
        if (meta.blank === true) continue;
        const act = v.contextActivity || {};
        const days = act.days || {};

        tot.sessions += 1;
        const c = t.counts || {};
        tot.turns += Number(c.turns) || 0;
        tot.steps += Number(c.steps) || 0;
        tot.skills += Number(c.skills) || 0;
        tot.compactions += Number(c.compactions) || 0;

        const cur = t.current || {};
        comp.system += Number(cur.system) || 0;
        comp.tools += Number(cur.tools) || 0;
        comp.skill += Number(cur.skill) || 0;
        comp.inject += Number(cur.inject) || 0;
        comp.user += Number(cur.user) || 0;
        comp.reasoning += Number(cur.assistantReasoning) || 0;
        comp.answer += Number(cur.assistantAnswerTokens) || 0;
        comp.call += Number(cur.assistantCallTokens) || 0;
        comp.tool += Number(cur.tool) || 0;

        const tm = t.timing || {};
        tot.wallMs += Number(tm.wallMs) || 0;
        tot.genMs += Number(tm.genMs) || 0;
        tot.reasoningMs += Number(tm.reasoningMs) || 0;
        tot.textMs += Number(tm.textMs) || 0;
        tot.toolArgMs += Number(tm.toolArgMs) || 0;
        tot.ttftMs += Number(tm.ttftMs) || 0;
        tot.toolMs += Number(tm.toolsMs) || 0;
        tot.modelCalls += Number(tm.calls) || 0;
        tot.speedTokens += Number(tm.speedTokens) || 0;
        tot.speedMs += Number(tm.speedMs) || 0;
        const tcalls = Number(t.toolCalls) || Number(tm.toolCalls) || 0;
        tot.toolCalls += tcalls;
        tot.commands += Number((t.commandStats && t.commandStats.runs) || 0);

        const tt = t.toolTally || {};
        for (const k of Object.keys(tt)) toolMap[k] = (toolMap[k] || 0) + (Number(tt[k]) || 0);
        const tmTools = tm.tools || {};
        for (const k of Object.keys(tmTools)) toolMsMap[k] = (toolMsMap[k] || 0) + (Number(tmTools[k] && tmTools[k].ms) || 0);
        const pt = t.programTally || {};
        for (const k of Object.keys(pt)) cmdMap[k] = (cmdMap[k] || 0) + (Number(pt[k]) || 0);

        let sTok = 0;
        let sCostObj = {};
        let sCostPriced = false;
        for (const dk of Object.keys(days)) {
          const d = days[dk] || {};
          const dt = Number(d.tokens) || 0;
          sTok += dt;
          mergeCostInto(sCostObj, d.cost);
          if (d.cost) sCostPriced = true;
          const dm = dayMap[dk] = dayMap[dk] || { date: dk, tokens: 0, requests: 0, turns: 0, toolCalls: 0, costObj: {} };
          dm.tokens += dt;
          dm.requests += Number(d.requests) || 0;
          dm.turns += Number(d.turns) || 0;
          dm.toolCalls += Number(d.toolCalls) || 0;
          mergeCostInto(dm.costObj, d.cost);
        }
        if (!sTok) {
          // 没有按天记录的老会话：退回最后一次请求的快照
          sTok = Number(t.last && t.last.total) || 0;
          if (!sCostPriced) mergeCostInto(sCostObj, t.cost);
        }
        tot.tokens += sTok;

        const cc = costCny(sCostObj, prices, prices.usdToCny);
        if (cc.priced) { tot.cost += cc.cny; tot.priced += 1; }
        else if (sCostPriced) tot.priced += 1;
        tot.pricedTotal += 1;

        // 输入/输出明细（来自 cost 分档原始 token）
        for (const prov of Object.keys(sCostObj)) {
          for (const model of Object.keys(sCostObj[prov])) {
            for (const tk of Object.keys(sCostObj[prov][model])) {
              const q = sCostObj[prov][model][tk];
              tot.uncached += Number(q.uncached) || 0;
              tot.cacheRead += Number(q.cacheRead) || 0;
              tot.cacheWrite += Number(q.cacheWrite) || 0;
              tot.output += Number(q.output) || 0;
            }
          }
        }

        const cwd = String(facts.cwd || '');
        const group = cwd ? (cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || cwd) : '未分组';
        const ctxUsed = Number(t.last && t.last.total) || 0;
        const ctxWin = Number(t.contextWindow) || 0;
        sessions.push({
          id,
          title: String(v.title || (meta && meta.title) || '').slice(0, 80),
          lastUser: String(t.lastUser || '').replace(/\s+/g, ' ').slice(0, 90),
          group,
          cwd,
          mtime: Number((s.identity && s.identity.mtimeMs) || s.mtimeMs || 0) || Number(facts.createdAt) || 0,
          created: Number(facts.createdAt) || 0,
          turns: Number(c.turns) || 0,
          steps: Number(c.steps) || 0,
          tokens: sTok,
          cost: Math.round(cc.cny * 10000) / 10000,
          priced: cc.priced,
          ctxUsed,
          ctxPct: ctxWin ? Math.round((ctxUsed / ctxWin) * 1000) / 10 : 0,
          model: String(t.model || ''),
          speed: (Number(tm.speedMs) || 0) > 0 ? Math.round(((Number(tm.speedTokens) || 0) / tm.speedMs) * 1000) : 0,
          toolCalls: tcalls,
          sk: Number(c.skills) || 0,
        });
      }
    }

    const dayList = Object.keys(dayMap).sort().map((k) => {
      const d = dayMap[k];
      const cc = costCny(d.costObj, prices, prices.usdToCny);
      const dt = new Date(k + 'T00:00:00');
      const p = (n) => (n < 10 ? '0' : '') + n;
      return {
        date: k,
        label: p(dt.getMonth() + 1) + '-' + p(dt.getDate()),
        tokens: Math.round(d.tokens),
        cost: Math.round(cc.cny * 100) / 100,
        requests: d.requests,
        turns: d.turns,
        toolCalls: d.toolCalls,
      };
    });

    const compSum = Object.keys(comp).reduce((a, k) => a + comp[k], 0) || 1;
    const COMP_LABEL = [
      ['system', '系统提示词'], ['tools', '工具定义'], ['skill', '技能注入'], ['inject', '注入内容'], ['user', '用户消息'],
      ['reasoning', '模型思考'], ['answer', '模型回复'], ['call', '工具参数'], ['tool', '工具结果'],
    ];
    const compOut = COMP_LABEL.map(([k, label]) => ({
      k, label, tokens: comp[k], pct: Math.round((comp[k] / compSum) * 1000) / 10,
    }));

    const timParts = [
      ['reasoning', '模型思考', tot.reasoningMs],
      ['answer', '模型回复', tot.textMs],
      ['call', '工具参数', tot.toolArgMs],
      ['wait', '模型等待', tot.ttftMs],
      ['tool', '工具执行', tot.toolMs],
    ];
    const timBase = timParts.reduce((a, x) => a + (Number(x[2]) || 0), 0) || 1;
    const timOut = timParts.map(([k, label, ms]) => ({
      k, label, ms: Math.round(ms), pct: Math.round((ms / timBase) * 1000) / 10,
    }));

    const tools = Object.keys(toolMap).map((name) => ({
      name, calls: toolMap[name], ms: Math.round(toolMsMap[name] || 0),
    })).sort((a, b) => b.calls - a.calls).slice(0, 14);

    const cmds = Object.keys(cmdMap).map((name) => ({ name, n: cmdMap[name] }))
      .sort((a, b) => b.n - a.n).slice(0, 14);

    sessions.sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
    const groupsMap = {};
    for (const s of sessions) groupsMap[s.group] = (groupsMap[s.group] || 0) + 1;
    const groups = Object.keys(groupsMap).map((name) => ({ name, n: groupsMap[name] })).sort((a, b) => b.n - a.n).slice(0, 12);

    const cacheHitPct = (tot.uncached + tot.cacheRead + tot.cacheWrite) > 0
      ? Math.round((tot.cacheRead / (tot.uncached + tot.cacheRead + tot.cacheWrite)) * 10000) / 100
      : 0;

    const data = {
      generatedAt: Date.now(),
      cacheMtime: maxM,
      shards: fileCount,
      totals: {
        sessions: tot.sessions,
        archived: tot.archived,
        turns: tot.turns,
        steps: tot.steps,
        tokens: Math.round(tot.tokens),
        cost: Math.round(tot.cost * 100) / 100,
        priced: tot.priced,
        pricedTotal: tot.pricedTotal,
        cacheHitPct,
        toolCalls: tot.toolCalls,
        toolMs: Math.round(tot.toolMs),
        wallMs: Math.round(tot.wallMs),
        modelCalls: tot.modelCalls,
        genMs: Math.round(tot.genMs),
        reasoningMs: Math.round(tot.reasoningMs),
        textMs: Math.round(tot.textMs),
        toolArgMs: Math.round(tot.toolArgMs),
        ttftMs: Math.round(tot.ttftMs),
        output: Math.round(tot.output),
        uncached: Math.round(tot.uncached),
        cacheRead: Math.round(tot.cacheRead),
        cacheWrite: Math.round(tot.cacheWrite),
        speed: tot.speedMs > 0 ? Math.round((tot.speedTokens / tot.speedMs) * 1000) : 0,
        skills: tot.skills,
        commands: tot.commands,
        requests: tot.requests,
        compactions: tot.compactions,
      },
      days: dayList.slice(-60),
      comp: compOut,
      timing: timOut,
      tools,
      cmds,
      groups,
      sessions: sessions.slice(0, 200),
      sessionTotal: sessions.length,
    };
    __ovCache = { maxM, fileCount, data };
    return Object.assign({ ok: true }, data);
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/* ───────────── 旧版：会话清单 + 单会话复算（保留兼容） ───────────── */
function contextList() {
  try {
    const root = path.join(DSH_HOME, 'sessions');
    const sessions = [];
    let projects = [];
    try { projects = fs.readdirSync(root); } catch { projects = []; }
    for (const p of projects) {
      let ids = [];
      try { ids = fs.readdirSync(path.join(root, p)); } catch { continue; }
      for (const id of ids) {
        const f = path.join(root, p, id, 'session.v4.jsonl.zstd');
        try {
          const st = fs.statSync(f);
          if (!st.isFile()) continue;
          sessions.push({ id, project: p, mtime: st.mtimeMs, bytes: st.size });
        } catch { /* ignore */ }
      }
    }
    sessions.sort((a, b) => b.mtime - a.mtime);
    return { ok: true, total: sessions.length, sessions: sessions.slice(0, 30) };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

async function contextOne(sessionId) {
  try {
    const sid = String(sessionId || '').trim();
    if (!sid) return { ok: false, error: '缺少 sessionId' };
    const { collect } = require('./sessionStats');
    const st = await collect({ sessionId: sid });
    if (!st) return { ok: false, error: '这个会话没有可读的统计（文件缺失或解析失败）' };
    return { ok: true, sid, data: st };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/* ───────────── 插件市场：dsh-plugin-catalog（jsDelivr，磁盘缓存 24h） ───────────── */
let __marketMem = null; // { t, items, total, cats }
function marketCachePath() {
  try {
    const { app } = require('electron');
    return path.join(app.getPath('userData'), 'dsh-market-cache.json');
  } catch {
    return path.join(os.tmpdir(), 'dsh-market-cache.json');
  }
}

async function loadCatalog() {
  const now = Date.now();
  if (__marketMem && now - __marketMem.t < MARKET_TTL_MS) return __marketMem;
  const cp = marketCachePath();
  const disk = readJson(cp, null);
  if (disk && disk.v === MARKET_CACHE_V && Array.isArray(disk.items) && now - Number(disk.t || 0) < MARKET_TTL_MS) {
    __marketMem = { t: Number(disk.t), items: disk.items, total: disk.total || disk.items.length, cats: disk.cats || null };
    return __marketMem;
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 30000);
  try {
    const r = await fetch(CATALOG_URL, { signal: ac.signal });
    if (!r.ok) throw new Error('catalog HTTP ' + r.status);
    const j = await r.json();
    const arr = Array.isArray(j.plugins) ? j.plugins : [];
    // 分类官方中文名（目录 metadata.categories）
    const catsMeta = (j.metadata && j.metadata.categories) || {};
    const items = arr.map((p) => {
      const d = p.description || {};
      const zh = typeof d === 'string' ? d : String(d.zh || d.en || '');
      const en = typeof d === 'string' ? '' : String(d.en || '');
      let ver = '';
      let ts = 0;
      try {
        const vs = p.versions || [];
        if (vs.length) {
          ver = String(vs[vs.length - 1].version || '');
          ts = Number(vs[vs.length - 1].publishTimestamp || 0) * 1000;
        }
      } catch { /* ignore */ }
      const title = String(p.title || '');
      const slash = title.indexOf('/');
      const author = slash > 0 ? title.slice(0, slash) : '';
      const cat = String((p.metadata && p.metadata.category) || '');
      return {
        name: String(p.name || ''),
        title: slash > 0 ? title.slice(slash + 1) : (title || String(p.name || '')),
        author,
        zh: zh.replace(/\s+/g, ' ').slice(0, 180),
        en: en.replace(/\s+/g, ' ').slice(0, 180),
        cat,
        catLabel: ((catsMeta[cat] && catsMeta[cat].title && (catsMeta[cat].title.zh || catsMeta[cat].title.en)) || CAT_LABEL[cat] || cat),
        ver,
        ts,
        home: String(p.homepage || (p.repository && p.repository.url) || ''),
      };
    });
    const cats = Object.keys(catsMeta).map((id) => ({
      id,
      label: (catsMeta[id].title && (catsMeta[id].title.zh || catsMeta[id].title.en)) || CAT_LABEL[id] || id,
      count: 0,
    }));
    for (const id of Object.keys(CAT_LABEL)) {
      if (!cats.some((c) => c.id === id)) cats.push({ id, label: CAT_LABEL[id], count: 0 });
    }
    const byId = {};
    cats.forEach((c) => { byId[c.id] = c; });
    for (const it of items) { if (byId[it.cat]) byId[it.cat].count += 1; }
    cats.forEach((c) => { delete byId[c.id]; });
    cats.sort((a, b) => {
      const ia = CAT_ORDER.indexOf(a.id);
      const ib = CAT_ORDER.indexOf(b.id);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
    __marketMem = { t: now, items, total: items.length, cats };
    try { fs.writeFileSync(cp, JSON.stringify({ v: MARKET_CACHE_V, t: now, items, total: items.length, cats })); } catch { /* 缓存写不进不影响展示 */ }
    return __marketMem;
  } catch (e) {
    if (disk && Array.isArray(disk.items)) {
      const cats = Array.isArray(disk.cats) ? disk.cats : [];
      __marketMem = { t: Number(disk.t || 0), items: disk.items, total: disk.items.length, cats, stale: true };
      return __marketMem;
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function market(opts) {
  try {
    const o = typeof opts === 'string' ? { q: opts } : (opts || {});
    const q = String(o.q || '').trim().toLowerCase();
    const cat = String(o.cat || '').trim();
    const sort = String(o.sort || 'recent');
    const limit = Math.min(240, Math.max(1, Number(o.limit) || 96));
    const onlyInstalled = !!o.installed;
    const installedSet = new Set(installedNames());
    const catData = await loadCatalog();
    let arr = catData.items;
    if (cat) arr = arr.filter((it) => it.cat === cat);
    if (onlyInstalled) arr = arr.filter((it) => installedSet.has(it.name));
    if (q) {
      arr = arr.filter((it) => it.name.toLowerCase().includes(q) || (it.title || '').toLowerCase().includes(q) || it.zh.toLowerCase().includes(q) || it.en.toLowerCase().includes(q) || (it.author || '').toLowerCase().includes(q));
    }
    if (sort === 'recent') arr = arr.slice().sort((a, b) => (b.ts || 0) - (a.ts || 0));
    else if (sort === 'name') arr = arr.slice().sort((a, b) => a.name.localeCompare(b.name));
    const shown = arr.slice(0, limit).map((it) => Object.assign({}, it, { installed: installedSet.has(it.name) }));
    return {
      ok: true, total: catData.total, matched: arr.length, shown: shown.length, items: shown,
      cats: catData.cats || [], installedCount: installedSet.size,
      stale: !!catData.stale, fetchedAt: catData.t,
    };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/* ───────────── 打开 DeepSeek Harness 桌面版 ───────────── */
function dshDesktopExe() {
  const la = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const cands = [
    path.join(la, 'Programs', 'DeepSeek Harness', 'DeepSeek Harness.exe'),
    path.join(la, 'Programs', 'DeepSeek Harness 2', 'DeepSeek Harness.exe'),
    path.join(la, 'DeepSeek Harness', 'DeepSeek Harness.exe'),
  ];
  for (const c of cands) { try { if (fs.existsSync(c)) return c; } catch { /* ignore */ } }
  return '';
}
function openDshDesktop() {
  try {
    const exe = dshDesktopExe();
    if (!exe) return { ok: false, error: '没找到 DeepSeek Harness 桌面版（AppData\\Local\\Programs\\DeepSeek Harness）' };
    const { spawn } = require('child_process');
    const child = spawn(exe, [], { detached: true, stdio: 'ignore' });
    child.unref();
    return { ok: true, exe };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

/* ───────────── 登录页 ⇄ 主界面 窗口尺寸（new21） ─────────────
   登录页只留中间一张卡：主进程把窗口收到 460×640 居中；登录后恢复进主界面前的尺寸。
   ⚠️ Windows 实测踩过的坑：
     · setResizable(false) 之后再去 setSize / setBounds 会被**静默忽略** ⇒ 必须「先改尺寸、后锁 resizable」；
     · 只靠 setResizable(false) 拦不住最大化（Electron 31 行为）⇒ 同时 setMaximizable(false)；
     · 回到大窗要先 setResizable(true) + setMaximizable(true) + setMaximumSize(0,0) 清掉登录态上限；
     · 从未最大化过的大窗，用 getNormalBounds 记还原尺寸（getBounds 在最大化时给的是全屏矩形）。 */
let savedAppBounds = null;
function winMode(ipcMain) {
  ipcMain.handle('dsb:winMode', (e, mode) => {
    const dbg = [];
    try {
      const { BrowserWindow } = require('electron');
      const w = BrowserWindow.fromWebContents(e.sender);
      if (!w || w.isDestroyed()) return { ok: false, error: 'no window' };
      const snap = (tag) => { try { dbg.push(tag + ' ' + JSON.stringify({ b: w.getBounds(), r: w.isResizable(), mx: w.isMaximized() })); } catch { /* ignore */ } };
      const workAreaOf = () => {
        try {
          const { screen } = require('electron');
          return screen.getDisplayMatching(w.getBounds()).workArea;
        } catch { return { x: 0, y: 0, width: 1180, height: 780 }; }
      };
      if (mode === 'login') {
        const wa = workAreaOf();
        w.setResizable(true);
        w.setMaximizable(true);
        w.setMaximumSize(0, 0);
        w.setMinimumSize(440, 560);
        if (w.isMaximized()) w.unmaximize();
        const cur = w.getNormalBounds ? w.getNormalBounds() : w.getBounds();
        if (cur.width >= 900 && cur.height >= 620) savedAppBounds = cur; // 只在「大窗」时记：登录页里重复调用不会把 460 当成还原尺寸
        snap('login-before');
        const W = 460, H = 640;
        w.setBounds({ x: Math.round(wa.x + (wa.width - W) / 2), y: Math.round(wa.y + (wa.height - H) / 2), width: W, height: H });
        snap('login-resized');
        w.setMaximizable(false);
        w.setResizable(false);
        snap('login-locked');
        return { ok: true, mode: 'login', bounds: w.getBounds(), dbg };
      }
      if (mode === 'app') {
        const wa = workAreaOf();
        w.setResizable(true);
        w.setMaximizable(true);
        w.setMaximumSize(0, 0);
        w.setMinimumSize(900, 620);
        const cur = w.getBounds();
        const small = cur.width < 900 || cur.height < 620;
        if (small) {
          let t = savedAppBounds && savedAppBounds.width >= 900 && savedAppBounds.height >= 620 ? savedAppBounds : null;
          if (!t) {
            const W = Math.min(1180, wa.width - 80), H = Math.min(780, wa.height - 80);
            t = { x: Math.round(wa.x + (wa.width - W) / 2), y: Math.round(wa.y + (wa.height - H) / 2), width: W, height: H };
          }
          w.setBounds(t);
          savedAppBounds = null;
        }
        snap('app-' + (small ? 'restore' : 'kept'));
        return { ok: true, mode: 'app', kept: !small, bounds: w.getBounds(), dbg };
      }
      return { ok: false, error: 'bad mode' };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err), dbg };
    }
  });
}

/* ───────────── 插件安装（new44 → new46） ─────────────
   为什么不走 `dsh plugin add`：
     · desktop profile 是 Electron 独占的，CLI 直接拒（profile "desktop" is managed exclusively…）；
     · acp profile 走 pnpm：会把 23 个依赖重解析一遍，连 darwin / linux / arm 的 optional 二进制
       也去下载，本机实测 GET 全部 error (23) 反复重试，15 分钟都收不了尾。
   所以豆芽自己装：npm 装进暂存目录 → 只把 acp/node_modules 里没有的包搬进去 →
   改 acp/package.json 的 dependencies 与 dsh.profile.bundles → 关掉 dsh 引擎，下一轮带新 profile 重启。
   铁律：不覆盖 acp 里已有的任何包；同名不同版本只记 conflicts，绝不覆盖。

   new46（需求方报：「点了一次安装之后再点安装点不动，卡 2 分钟没响应」）三处根因 + 修法：
     ① 同步 fs.cpSync 搬几百个包会把**主进程**冻住（窗口整个点不动）→ 改 fs.promises.cp 异步；
     ② 一次只能跑一个安装（其余按钮点了一点反应都没有）→ 改串行队列：可连点，后面的进「排队中」；
        同一插件重复点/关掉重开市场页再点 → 复用在跑的那个 job，不会装第二遍；
     ③ disposeDshEngine 无超时（dsh 服务器退出慢就干等）→ Promise.race 3s 兜底；
     另：npm 加 --no-progress / --prefer-offline / --fetch-retries=2 / --fetch-timeout=60s；
         job 带 phase（找 npm / 下载中 / 复制中 / 登记 / 重启引擎）+ 实时 ms，界面能显示「安装中 12s」。
*/
const ENGINE_PROFILE = 'acp';
const _instJobs = new Map();
const _instQueue = [];
let _instBusy = false;
let _instSeq = 0;

function engineProfileDir() { return path.join(DSH_HOME, 'profiles', ENGINE_PROFILE); }
function pluginStageDir(id) { return path.join(DSH_HOME, 'profiles', id ? ('_douya_plugin_stage_' + id) : '_douya_plugin_stage'); }

function findNodeExe() {
  const cands = [];
  if (process.env.DOUYA_NODE_EXE) cands.push(process.env.DOUYA_NODE_EXE);
  cands.push(path.join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node.exe'));
  cands.push(path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'nodejs', 'node.exe'));
  try {
    const root = path.join(os.homedir(), '.workbuddy', 'binaries', 'node', 'versions');
    for (const v of fs.readdirSync(root)) cands.push(path.join(root, v, 'node.exe'));
  } catch { /* ignore */ }
  for (const c of cands) { try { if (c && fs.existsSync(c)) return c; } catch { /* ignore */ } }
  return '';
}
function findNpmCli(nodeExe) {
  const cands = [];
  if (nodeExe) cands.push(path.join(path.dirname(nodeExe), 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  if (process.env.APPDATA) cands.push(path.join(process.env.APPDATA, 'npm', 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  for (const c of cands) { try { if (c && fs.existsSync(c)) return c; } catch { /* ignore */ } }
  return '';
}
function spawnCollect(exe, args, opts) {
  const o = opts || {};
  return new Promise((resolve) => {
    let out = '', err = '', done = false;
    let child;
    try {
      child = require('child_process').spawn(exe, args, { cwd: o.cwd, env: Object.assign({}, process.env, o.env || {}), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (e) {
      resolve({ code: -1, out: '', err: String((e && e.message) || e) });
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      if (!done) { done = true; resolve({ code: -2, out, err: err + '\n[超时]' }); }
    }, o.timeoutMs || 300000);
    child.stdout.on('data', (d) => { out += d.toString(); if (out.length > 60000) out = out.slice(-40000); });
    child.stderr.on('data', (d) => { err += d.toString(); if (err.length > 60000) err = err.slice(-40000); });
    child.on('error', (e) => { if (done) return; done = true; clearTimeout(timer); resolve({ code: -1, out, err: String((e && e.message) || e) }); });
    child.on('close', (code) => { if (done) return; done = true; clearTimeout(timer); resolve({ code, out, err }); });
  });
}
function npmErrReadable(name, r) {
  const all = String((r.err || '') + '\n' + (r.out || '')).trim();
  if (r.code === -2) return '装插件超时（5 分钟还没装完，多半是网络卡住了），过会儿再点一次。';
  if (/E404|404 Not Found/i.test(all)) return 'npm 上没有 ' + name + ' 这个包（404），目录里的名字可能已经过期。';
  if (/ETARGET|No matching version/i.test(all)) return name + ' 没有目录标的那个版本（ETARGET）。';
  if (/ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET/i.test(all)) return '连不上 npm 源（' + (/ENOTFOUND|EAI_AGAIN/.test(all) ? '域名解析失败' : '网络错误') + '），看一下网络或代理再点一次。';
  if (!all) {
    const extra = r.code === 5 ? '（退出码 5、没有任何输出——多数是运行环境不让它启动子进程，或被安全软件拦了）' : '';
    return 'npm 装插件进程没跑起来：退出码 ' + r.code + extra + '。关掉豆芽重新打开，或换个时间再点一次。';
  }
  const lines = all.split(/\r?\n/).filter((x) => /npm (ERR|error)|Error:/i.test(x));
  const first = lines[0] || all.split(/\r?\n/)[0] || '';
  return 'npm 安装失败（退出码 ' + r.code + '）：' + String(first).slice(0, 220);
}

function listTopPackages(nmDir) {
  const out = [];
  let ents = [];
  try { ents = fs.readdirSync(nmDir, { withFileTypes: true }); } catch { return out; }
  for (const d of ents) {
    if (!d.isDirectory() || d.name === '.bin') continue;
    if (d.name.startsWith('@')) {
      let subs = [];
      try { subs = fs.readdirSync(path.join(nmDir, d.name), { withFileTypes: true }); } catch { /* ignore */ }
      for (const s of subs) if (s.isDirectory()) out.push(path.join(nmDir, d.name, s.name));
    } else out.push(path.join(nmDir, d.name));
  }
  return out;
}

async function runPluginInstall(name, version, job) {
  const setPhase = (p) => { try { if (job) job.phase = p; } catch { /* ignore */ } };
  const stage = pluginStageDir(job && job.id);
  try {
    return await runPluginInstallInner(name, version, setPhase, stage);
  } finally {
    try { fs.rmSync(stage, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

async function runPluginInstallInner(name, version, setPhase, stage) {
  setPhase('找 npm');
  const nodeExe = findNodeExe();
  const npmCli = nodeExe ? findNpmCli(nodeExe) : '';
  if (!nodeExe || !npmCli) return { ok: false, error: '这台机器上找不到 node / npm——装 dsh 插件得靠它。装个 Node.js LTS 再回来点安装。' };
  const acp = engineProfileDir();
  const acpPkgPath = path.join(acp, 'package.json');
  if (!readJson(acpPkgPath, null)) return { ok: false, error: '读不到 dsh 的 ' + ENGINE_PROFILE + ' profile：' + acpPkgPath };
  try { fs.rmSync(stage, { recursive: true, force: true }); } catch { /* ignore */ }
  fs.mkdirSync(stage, { recursive: true });
  fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify({ name: 'douya-plugin-stage', private: true }, null, 2));
  const spec = version ? name + '@' + version : name;
  setPhase('下载中');
  const r = await spawnCollect(nodeExe, [npmCli, 'install', spec, '--no-audit', '--no-fund', '--omit=dev', '--ignore-scripts', '--no-package-lock', '--no-progress', '--prefer-offline', '--fetch-retries=2', '--fetch-timeout=60000', '--loglevel=error'], { cwd: stage, timeoutMs: 300000 });
  if (r.code !== 0) return { ok: false, error: npmErrReadable(name, r) };
  const stageNm = path.join(stage, 'node_modules');
  const mainDir = path.join(stageNm, ...name.split('/'));
  const mainMeta = readJson(path.join(mainDir, 'package.json'), null);
  if (!mainMeta) return { ok: false, error: 'npm 说装完了，但暂存目录里找不到 ' + name + '，没敢往下动。' };
  const acpNm = path.join(acp, 'node_modules');
  const moved = [], skipped = [], conflicts = [], failed = [];
  const fsp = fs.promises;
  const cpOne = async (full, target) => {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (typeof fsp.cp === 'function') await fsp.cp(full, target, { recursive: true, dereference: true, force: true });
    else fs.cpSync(full, target, { recursive: true, dereference: true, force: true });
  };
  const tops = listTopPackages(stageNm);
  setPhase('复制中');
  for (const full of tops) {
    const meta = readJson(path.join(full, 'package.json'), null);
    const pkName = (meta && meta.name) || path.basename(full);
    const target = path.join(acpNm, ...pkName.split('/'));
    const tMeta = readJson(path.join(target, 'package.json'), null);
    if (tMeta) {
      if (String(tMeta.version) === String((meta && meta.version) || '')) skipped.push(pkName + '@' + tMeta.version);
      else conflicts.push(pkName + '（acp 里是 ' + tMeta.version + '，插件要 ' + (meta && meta.version) + '，没覆盖）');
      continue;
    }
    try {
      await cpOne(full, target);
      moved.push(pkName + '@' + String((meta && meta.version) || '?'));
    } catch (e) {
      failed.push(pkName + '：' + String((e && e.message) || e));
    }
  }
  if (failed.length) return { ok: false, error: '有包没搬进去：' + failed.join('；'), moved, skipped, conflicts };
  setPhase('登记');
  // 重读一次（排队时可能上一个 job 刚改过 package.json）
  const acpPkg = readJson(acpPkgPath, null) || {};
  if (!acpPkg.dependencies) acpPkg.dependencies = {};
  if (!acpPkg.dependencies[name]) acpPkg.dependencies[name] = String(mainMeta.version || '');
  if (!acpPkg.dsh) acpPkg.dsh = {};
  if (!acpPkg.dsh.profile) acpPkg.dsh.profile = {};
  if (!Array.isArray(acpPkg.dsh.profile.bundles)) acpPkg.dsh.profile.bundles = [];
  if (acpPkg.dsh.profile.bundles.indexOf(name) < 0) acpPkg.dsh.profile.bundles.push(name);
  try {
    fs.writeFileSync(acpPkgPath, JSON.stringify(acpPkg, null, 2) + '\n');
  } catch (e) {
    return { ok: false, error: '包已经搬进去了，但写不回 ' + acpPkgPath + '：' + String((e && e.message) || e) };
  }
  setPhase('重启引擎');
  try {
    const eng = require('./agentEngineDsh');
    if (eng && typeof eng.disposeDshEngine === 'function') {
      await Promise.race([
        eng.disposeDshEngine(),
        new Promise((res) => { const t = setTimeout(res, 3000); if (t.unref) t.unref(); }),
      ]);
    }
  } catch (e) { console.warn('[dsh-hub] 安装后关引擎失败（不影响安装结果）:', e && e.message); }
  return {
    ok: true, name, version: String(mainMeta.version || ''),
    moved, skipped, conflicts,
    note: '已登记到 acp profile 并加进 bundles；下一轮对话自动用新 profile 重启 dsh（首轮慢几秒）。',
  };
}

function pluginInstallStart(arg) {
  const name = String((arg && arg.name) || '').trim();
  const version = String((arg && arg.version) || '').trim();
  if (!/^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i.test(name)) return { ok: false, error: '插件名不合法：' + name };
  if (version && !/^[0-9A-Za-z][0-9A-Za-z.+-]*$/.test(version)) return { ok: false, error: '版本号不合法：' + version };
  // new46：同一插件已在排队 / 安装中 → 复用那个 job（重复点、关掉重开市场页再点，都不会装第二遍）
  for (const j of _instJobs.values()) {
    if ((j.state === 'queued' || j.state === 'running') && j.name === name) return { ok: true, id: j.id, dup: true };
  }
  const id = 'pj' + (++_instSeq) + '_' + Date.now();
  const job = { id, name, version, state: 'queued', t0: Date.now(), result: null, phase: '' };
  _instJobs.set(id, job);
  if (_instJobs.size > 40) { const old = _instJobs.keys().next().value; _instJobs.delete(old); }
  _instQueue.push(job);
  pumpInstallQueue();
  return { ok: true, id };
}

function pumpInstallQueue() {
  if (_instBusy) return;
  const job = _instQueue.shift();
  if (!job) return;
  _instBusy = true;
  job.state = 'running';
  job.t0 = Date.now();
  runPluginInstall(job.name, job.version, job).then((res) => {
    job.result = res;
    job.state = (res && res.ok) ? 'done' : 'error';
    job.ms = Date.now() - job.t0;
    job.doneAt = Date.now();
  }).catch((e) => {
    job.result = { ok: false, error: String((e && e.message) || e) };
    job.state = 'error';
    job.ms = Date.now() - job.t0;
    job.doneAt = Date.now();
  }).then(() => {
    _instBusy = false;
    setTimeout(pumpInstallQueue, 0);
  });
}

function pluginInstallStatus(arg) {
  const id = String((arg && arg.id) || '');
  const j = _instJobs.get(id);
  if (!j) return { ok: false, error: '找不到这个安装任务（豆芽可能重启过）' };
  return {
    ok: true, id: j.id, name: j.name, state: j.state, phase: j.phase || '',
    ms: j.ms || (Date.now() - j.t0),
    result: j.result || null,
  };
}

function pluginInstallList() {
  const now = Date.now();
  const out = [];
  for (const j of _instJobs.values()) {
    const fin = (j.state === 'done' || j.state === 'error');
    if (fin && now - Number(j.doneAt || j.t0 || 0) > 10 * 60 * 1000) continue; // 10 分钟前的旧任务不再返回
    out.push({
      id: j.id, name: j.name, state: j.state, phase: j.phase || '',
      ms: fin ? (j.ms || 0) : (Date.now() - j.t0),
      version: (j.result && j.result.version) || j.version || '',
      error: (j.state === 'error' && j.result && j.result.error) || '',
      note: (j.state === 'done' && j.result && j.result.note) || '',
    });
  }
  out.sort((a, b) => (a.ms - b.ms));
  return { ok: true, jobs: out };
}

function register(ipcMain) {
  ipcMain.handle('dsh:plugins', () => listPlugins());
  ipcMain.handle('dsh:im', () => imStatus());
  ipcMain.handle('dsh:contextList', () => contextList());
  ipcMain.handle('dsh:contextOne', (_e, sid) => contextOne(sid));
  ipcMain.handle('dsh:ctxOverview', () => ctxOverview());
  ipcMain.handle('dsh:market', (_e, q) => market(q));
  ipcMain.handle('dsh:pluginInstall', (_e, a) => pluginInstallStart(a));
  ipcMain.handle('dsh:pluginInstallStatus', (_e, a) => pluginInstallStatus(a));
  ipcMain.handle('dsh:pluginInstallList', () => pluginInstallList());
  ipcMain.handle('dsh:openDsh', () => openDshDesktop());
  winMode(ipcMain);
  try { require('./imHub').register(ipcMain); } catch (e) { console.error('[imHub] register failed:', e && e.message); }
}

module.exports = { register, listPlugins, imStatus, contextList, contextOne, ctxOverview, market, openDshDesktop, DSH_HOME, runPluginInstall, pluginInstallStart, pluginInstallStatus, pluginInstallList, ENGINE_PROFILE };
