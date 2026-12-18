/**
 * sessionStats.js —— 从 dsh 会话文件里算「Claude 式右侧面板」要的数字。
 *
 * 为什么读会话文件、不读 ACP 流：
 *   ACP 的 `usage_update` 只给 `{used, size}`（上下文占用 / 窗口），
 *   而「未缓存输入 / 缓存读取 / 缓存写入 / 输出 / 费用 / 缓存命中 / 回合步骤用时 / 首 token / 输出速度」
 *   只有会话事件里有：`assistant/message` 带
 *     usage:{inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, totalTokens}
 *     source.model、stream（首块时间 → 首 token / decode 速度）
 *   这正是 dsh 官方 Claude 风面板（dsh-claude-style 的 sessionStats/tokenUsage 投影）用的同一份数据。
 *
 * 为什么走子进程：
 *   会话文件是 zstd 分帧压缩的（session.v4.jsonl.zstd）。
 *   豆芽主进程是 Electron 31（Node 20.18，zlib 里**没有** zstdDecompressSync）。
 *   dsh 自己的 exe 是 Electron 37+（Node 24），用 ELECTRON_RUN_AS_NODE=1 跑本文件即可解压。
 *   所以：主进程 collect() → spawn(dshExe, [__filename, '--child', sessionFile]) → 子进程输出 JSON。
 *
 * 费用：按 deepseek 官方价目表（缓存命中 / 未命中 / 输出 三档，峰谷两价），
 *   默认值内置一份（2026-12 抓取）；若本机有 dsh-claude-style 的缓存 prices.json 会优先用它的，避免价目过期。
 *   峰谷判定与 dsh-claude-style 一致：UTC 周一至周五 01:00-04:00、06:00-10:00 为峰时，节假日按谷时。
 */

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

/* ───────────────────────── 价目表（内置兜底） ───────────────────────── */

const DEFAULT_PRICES = {
  usdToCny: 7.2,
  schedule: {
    timeZone: 'UTC',
    peakDays: [1, 2, 3, 4, 5],
    peakWindows: [
      { start: '01:00', end: '04:00' },
      { start: '06:00', end: '10:00' },
    ],
    holidays: [],
  },
  aliases: {
    'deepseek-v4-flash': 'deepseek-flash',
    'deepseek-v4.1-flash': 'deepseek-flash',
    'deepseek-chat': 'deepseek-flash',
    'deepseek-reasoner': 'deepseek-flash',
    'deepseek-v4-pro-0813': 'deepseek-v4-pro',
  },
  models: {
    'deepseek-flash': {
      CNY: { offPeak: { cacheHit: 0.02, cacheMiss: 1, output: 4 }, peak: { cacheHit: 0.04, cacheMiss: 2, output: 8 } },
    },
    'deepseek-v4-pro': {
      CNY: { offPeak: { cacheHit: 0.15, cacheMiss: 4.5, output: 13.5 }, peak: { cacheHit: 0.3, cacheMiss: 9, output: 27 } },
    },
  },
};

function loadPrices() {
  try {
    const f = path.join(os.homedir(), '.dsh', 'cache', 'dsh-claude-style', 'prices.json');
    if (!fs.existsSync(f)) return DEFAULT_PRICES;
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    const doc = j && j.document ? j.document : j;
    if (!doc || !doc.models || !doc.schedule) return DEFAULT_PRICES;
    return Object.assign({}, DEFAULT_PRICES, doc, {
      aliases: Object.assign({}, DEFAULT_PRICES.aliases, doc.aliases || {}),
      models: Object.assign({}, DEFAULT_PRICES.models, doc.models),
    });
  } catch {
    return DEFAULT_PRICES;
  }
}

function priceFor(prices, model) {
  if (!model) return null;
  const key = prices.aliases[model] || model;
  const m = prices.models[key];
  if (!m) return null;
  return (m.CNY || m.USD) ? m : null;
}

function tierAt(schedule, ms) {
  const d = new Date(ms);
  const sch = schedule || DEFAULT_PRICES.schedule;
  const day = d.getUTCDay();
  if (!(sch.peakDays || [1, 2, 3, 4, 5]).includes(day)) return 'offPeak';
  const ymd = d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
  if ((sch.holidays || []).includes(ymd)) return 'offPeak';
  const mins = d.getUTCHours() * 60 + d.getUTCMinutes();
  const toMin = (hmt) => {
    const p = String(hmt || '0:0').split(':');
    return Number(p[0] || 0) * 60 + Number(p[1] || 0);
  };
  for (const w of sch.peakWindows || []) {
    if (mins >= toMin(w.start) && mins < toMin(w.end)) return 'peak';
  }
  return 'offPeak';
}

/* ───────────────────────── 子进程：解压 + 计算 ───────────────────────── */

const ZMAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

function readZstdFrames(buf, zlib) {
  const idx = [];
  let i = 0;
  while (i <= buf.length - 4) {
    if (buf[i] === ZMAGIC[0] && buf[i + 1] === ZMAGIC[1] && buf[i + 2] === ZMAGIC[2] && buf[i + 3] === ZMAGIC[3]) {
      idx.push(i);
      i += 4;
    } else i++;
  }
  let out = '';
  for (let k = 0; k < idx.length; k++) {
    const s = idx[k];
    const e = k + 1 < idx.length ? idx[k + 1] : buf.length;
    try {
      out += zlib.zstdDecompressSync(buf.subarray(s, e)).toString('utf8');
    } catch {
      /* 单帧坏了不影响其余帧 */
    }
  }
  return out;
}

function cjkEst(s) {
  if (!s) return 0;
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) > 0x2e80) cjk++;
    else other++;
  }
  return cjk * 0.6 + other * 0.28;
}

function blocksText(content) {
  if (!Array.isArray(content)) return '';
  let out = '';
  for (const b of content) {
    if (!b) continue;
    if (typeof b === 'string') out += b;
    else if (b.type === 'text' && b.text) out += b.text;
  }
  return out;
}

const CMD_RE = /^(pwsh|powershell|bash|sh|shell|exec|run_command|terminal|cmd|zsh)$/i;
const SKILL_RE = /(^|_)skill($|_)/i;
const AGENT_RE = /^(agent|subagent|spawn_agent|task|delegate|delegate_task|dispatch_bot|run_bot|create_bot|bot_run)$/i;

function compute(events, prices) {
  const usageRows = [];
  let turns = 0;
  let steps = 0;
  let stepStart = 0;
  let llmMs = 0;
  let toolMs = 0;
  let ttftMs = 0;
  let ttftSteps = 0;
  let decodeMs = 0;
  let decodeTokens = 0;
  let outputTokens = 0;
  const callAt = new Map();
  const toolNames = {};
  let lastCtxWin = 0;
  let lastModel = '';
  let cwd = '';
  let preset = '';
  let used = 0;

  /* 上下文分项估算（字符 → token，再按 used 折算） */

  let lastSysTurn = -1;
  const sysByTurn = new Map();
  const userByTurn = new Map();
  const asstTextAll = [];
  const reasonAll = [];
  const execAll = [];
  const tresAll = [];
  const injectAll = [];
  let toolDefsLast = '';

  for (const o of events) {
    if (!o || !o.type) continue;
    const d = o.data || {};
    switch (o.type) {
      case 'session':
        cwd = o.cwd || d.cwd || cwd;
        preset = o.agentPreset || d.agentPreset || preset;
        break;
      case 'turn/start':
        turns++;
        break;
      case 'step/start':
        steps++;
        stepStart = o.time || 0;
        break;
      case 'tool/call': {
        const nm = String(d.name || '');
        toolNames[nm] = (toolNames[nm] || 0) + 1;
        if (d.callId) callAt.set(d.callId, o.time || 0);
        if (d.arguments) execAll.push(String(d.arguments));
        break;
      }
      case 'tool/result': {
        const mid = d.message && d.message.toolCallId;
        if (mid && callAt.has(mid)) {
          const dt = (o.time || 0) - callAt.get(mid);
          if (dt >= 0 && dt < 3600000) toolMs += dt;
          callAt.delete(mid);
        }
        const t = blocksText(d.message && d.message.content);
        if (t) tresAll.push(t);
        break;
      }
      case 'system/message': {
        const turn = d.turn || 0;
        const txt = blocksText(d.message && d.message.content);
        sysByTurn.set(turn, (sysByTurn.get(turn) || '') + txt);
        lastSysTurn = turn;
        break;
      }
      case 'user/message': {
        const txt = blocksText(d.message && d.message.content);
        if (txt) {
          userByTurn.set(d.turn || 0, (userByTurn.get(d.turn || 0) || '') + txt);
        }
        break;
      }
      case 'agent/inbox/spliced': {
        const ins = d.inserted || [];
        for (const it of ins) {
          const t = blocksText(it && it.content);
          if (t) injectAll.push(t);
        }
        break;
      }
      case 'request/context': {
        if (d.contextWindow) lastCtxWin = d.contextWindow;
        if (d.model) lastModel = d.model;
        break;
      }
      case 'request/header': {
        const h = d.header || {};
        if (Array.isArray(h.tools)) toolDefsLast = JSON.stringify(h.tools);
        if (h.config && h.config.model) lastModel = h.config.model;
        break;
      }
      case 'assistant/message': {
        const msg = d.message || {};
        const u = d.usage;
        const t = o.time || 0;
        if (stepStart && t >= stepStart && t - stepStart < 3600000) llmMs += t - stepStart;
        const model = (d.source && d.source.model) || lastModel || '';
        if (model) lastModel = model;
        if (u) {
          const input = Number(u.inputTokens || 0);
          const cacheRead = Number(u.cacheReadTokens || 0);
          const cacheWrite = Number(u.cacheWriteTokens || 0);
          const output = Number(u.outputTokens || 0);
          const total = Number(u.totalTokens || input + cacheRead + cacheWrite + output);
          outputTokens += output;
          decodeTokens += output;
          used = total;
          usageRows.push({ time: t, model, input, cacheRead, cacheWrite, output, total });
        }
        /* 首 token / decode 用时：stream 里第一块和最后一块的时间 */
        const st = Array.isArray(d.stream) ? d.stream : [];
        const times = [];
        for (const e of st) {
          if (!e) continue;
          if (typeof e.time === 'number') times.push(e.time);
          const tc = e['text-chunks'];
          if (tc && typeof tc.time0 === 'number') {
            let acc = tc.time0;
            const dt = Array.isArray(tc.dt) ? tc.dt : [];
            for (const p of dt) acc += Array.isArray(p) ? Number(p[1] || 0) : Number(p || 0);
            times.push(acc);
          }
        }
        if (times.length) {
          const first = Math.min.apply(null, times);
          const last = Math.max.apply(null, times);
          if (stepStart && first >= stepStart) {
            ttftMs += first - stepStart;
            ttftSteps++;
          }
          if (last > first) decodeMs += last - first;
        }
        /* 文本量 */
        const content = Array.isArray(msg.content) ? msg.content : [];
        for (const b of content) {
          if (!b) continue;
          if (b.type === 'reasoning' && b.text) reasonAll.push(String(b.text));
          else if (b.type === 'text' && b.text) asstTextAll.push(String(b.text));
        }
        break;
      }
      default:
        break;
    }
  }

  /* 只在「最后一轮」里算上下文占用估算 */
  let sysTxt = '';
  const sysOthers = [];
  sysByTurn.forEach((v) => {
    if (v.length > sysTxt.length) {
      if (sysTxt) sysOthers.push(sysTxt);
      sysTxt = v;
    } else if (v) sysOthers.push(v);
  });
  const toolsTxt = toolDefsLast || '';
  const convTxt = asstTextAll.join('') + Array.from(userByTurn.values()).join('');
  const reasonTxt = reasonAll.join('');
  const execTxt = execAll.join('');
  const tresTxt = tresAll.join('');
  const injectTxt = injectAll.join('') + sysOthers.join('');

  const raw = [
    { key: 'tools', label: '工具和技能', raw: Math.round(cjkEst(toolsTxt)) },
    { key: 'exec', label: '执行过程', raw: Math.round(cjkEst(execTxt)) },
    { key: 'reason', label: '推理过程', raw: Math.round(cjkEst(reasonTxt)) },
    { key: 'sys', label: '系统提示', raw: Math.round(cjkEst(sysTxt)) },
    { key: 'inject', label: '上下文注入', raw: Math.round(cjkEst(injectTxt)) },
    { key: 'conv', label: '对话正文', raw: Math.round(cjkEst(convTxt)) },
    { key: 'tres', label: '工具结果', raw: Math.round(cjkEst(tresTxt)) },
  ];
  const rawSum = raw.reduce((a, b) => a + b.raw, 0) || 1;
  const win = lastCtxWin || 1048576;
  const usedTok = used > 0 ? used : rawSum;
  const factor = usedTok / rawSum;
  const items = raw
    .map((x) => ({ key: x.key, label: x.label, tokens: Math.round(x.raw * factor) }))
    .filter((x) => x.tokens > 0);
  const itemSum = items.reduce((a, b) => a + b.tokens, 0);
  const free = Math.max(0, win - usedTok);

  /* 费用 / 缓存 */
  let cost = 0;
  let priced = true;
  let cacheRead = 0;
  let cacheWrite = 0;
  let uncached = 0;
  for (const r of usageRows) {
    uncached += r.input;
    cacheRead += r.cacheRead;
    cacheWrite += r.cacheWrite;
    const m = priceFor(prices, r.model);
    if (!m) {
      priced = false;
      continue;
    }
    const tier = tierAt(prices.schedule, r.time);
    const table = (m.CNY && (m.CNY[tier] || m.CNY.offPeak || m.CNY.peak)) || (m.USD && (m.USD[tier] || m.USD.offPeak));
    if (!table) {
      priced = false;
      continue;
    }
    cost += (r.input * table.cacheMiss + r.cacheRead * table.cacheHit + r.cacheWrite * table.cacheMiss + r.output * table.output) / 1e6;
  }
  const inputAll = uncached + cacheRead + cacheWrite || 1;

  /* 时间线 */
  const names = Object.keys(toolNames);
  const count = (re) => names.filter((n) => re.test(n)).reduce((a, n) => a + toolNames[n], 0);
  const allTools = names.reduce((a, n) => a + toolNames[n], 0);

  return {
    fileTime: Date.now(),
    env: {
      workspace: cwd || '',
      model: lastModel || '',
      mode: preset === 'standard' ? '标准模式' : preset || '标准模式',
    },
    ctx: {
      used: usedTok,
      size: win,
      pct: win > 0 ? Math.min(100, Math.round((usedTok / win) * 1000) / 10) : 0,
      items,
      free,
      estimated: used === 0,
    },
    timeline: {
      tools: allTools,
      commands: count(CMD_RE),
      skills: count(SKILL_RE),
      agents: count(AGENT_RE),
    },
    stats: {
      turns,
      steps,
      llmMs: Math.round(llmMs),
      toolMs: Math.round(toolMs),
      ttftMs: Math.round(ttftMs),
      ttftSteps,
      decodeMs: Math.round(decodeMs),
      decodeTokens,
      outputSpeed: decodeMs > 0 ? Math.round(decodeTokens / (decodeMs / 1000)) : 0,
      firstTokenMs: ttftSteps > 0 ? Math.round(ttftMs / ttftSteps) : 0,
    },
    usage: {
      requests: usageRows.length,
      output: outputTokens,
      uncachedInput: uncached,
      cacheRead,
      cacheWrite,
      cacheHitPct: Math.round((cacheRead / inputAll) * 100),
      cost: Math.round(cost * 10000) / 10000,
      priced,
      currency: '¥',
    },
  };
}

/* ───────────────────────── 主进程入口 ───────────────────────── */

function findSessionFile(sessionId) {
  const root = path.join(os.homedir(), '.dsh', 'sessions');
  let dirs = [];
  try {
    dirs = fs.readdirSync(root);
  } catch {
    return null;
  }
  for (const d of dirs) {
    const f = path.join(root, d, sessionId, 'session.v4.jsonl.zstd');
    try {
      if (fs.existsSync(f)) return f;
    } catch {
      /* ignore */
    }
  }
  return null;
}

function dshExe() {
  try {
    const { resolveDshPaths } = require('./dshClient');
    const p = resolveDshPaths({});
    if (p && p.exe) return p.exe;
  } catch {
    /* ignore */
  }
  return process.env.DSH_EXECUTABLE || null;
}

/**
 * 采集一个会话的统计。
 * @param {{sessionId:string, exe?:string, timeoutMs?:number}} o
 * @returns {Promise<object|null>} 失败返回 null（**不抛**，统计是锦上添花，不能把一轮对话搞挂）
 */
function collect(o) {
  return new Promise((resolve) => {
    try {
      const sid = String((o && o.sessionId) || '');
      if (!sid) return resolve(null);
      const file = findSessionFile(sid);
      if (!file) return resolve(null);
      const exe = (o && o.exe) || dshExe();
      if (!exe) return resolve(null);
      const proc = spawn(exe, [__filename, '--child', file], {
        env: Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' }),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let out = '';
      let err = '';
      const timer = setTimeout(() => {
        try {
          proc.kill();
        } catch {
          /* ignore */
        }
        resolve(null);
      }, Number((o && o.timeoutMs) || 15000));
      proc.stdout.on('data', (b) => {
        out += b.toString('utf8');
      });
      proc.stderr.on('data', (b) => {
        err += b.toString('utf8');
      });
      proc.on('error', () => {
        clearTimeout(timer);
        resolve(null);
      });
      proc.on('exit', (code) => {
        clearTimeout(timer);
        if (code !== 0) {
          try {
            console.warn('[sessionStats] child exit ' + code + ' ' + err.slice(0, 300));
          } catch {
            /* ignore */
          }
          return resolve(null);
        }
        try {
          const i = out.indexOf('{');
          resolve(i >= 0 ? JSON.parse(out.slice(i)) : null);
        } catch {
          resolve(null);
        }
      });
    } catch {
      resolve(null);
    }
  });
}

module.exports = { collect, compute, tierAt, priceFor, loadPrices, findSessionFile };

/* ───────────────────────── 子进程入口 ───────────────────────── */
if (require.main === module && process.argv[2] === '--child') {
  const file = process.argv[3];
  const zlib = require('zlib');
  const buf = fs.readFileSync(file);
  const text = readZstdFrames(buf, zlib);
  const events = text
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  const stats = compute(events, loadPrices());
  process.stdout.write(JSON.stringify(stats));
}
