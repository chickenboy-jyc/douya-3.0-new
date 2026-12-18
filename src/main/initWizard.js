'use strict';
/**
 * initWizard.js —— P0「安装完豆芽就能用」：模型接入 → 本机 dsh 路由 → 验证 → 失败说明。
 *
 * 背景（2026-12-17 需求方裁定）：
 *   设置 → 联网模型 只写 config.json 的 baseURL/apiKey/model，而实际主对话走 dsh 引擎，
 *   路由来自 `~/.dsh/profiles/acp/cordis.patch.yml`（provider 定义 + acp/agent-default-model 默认项）
 *   与 `~/.dsh/.credentials.yaml` 的 refs。用户填了设置、点了测试（直连探活）都通过，
 *   主对话却仍走别的路由 —— 用户不该知道 DSH/ACP/Harness，也不该手改任何文件。
 *
 * 本模块做四件事（都由主进程执行，渲染层只经 IPC 拿结构化结果）：
 *   1) probe()       体检：Harness / 本机配置目录 / acp profile / 豆芽托管路由 / 密钥 / config.json
 *   2) applyRoute()  把「模型地址 + Key + 模型名」写成一份托管路由：
 *                      · cordis.patch.yml 追加/替换带标记的 `douya-llm` 托管块（幂等，先备份）
 *                      · 把 `- id: acp` 与 `- id: agent-default-model` 的 provider/model 指到托管路由
 *                      · `.credentials.yaml` 的 refs 写 `DOUYA_LLM_KEY`（只改这一个键，其余原样）
 *                      · config.json 写 baseURL/apiKey/model + agentEngine=dsh + dshProvider/dshModel
 *                      · 同步 live cfg 并释放旧 dsh 客户端，下一轮即生效（不用重启）
 *   3) testDirect()  直连探活（等价设置页“测试”，只证明地址/Key/模型名可用）
 *   4) testRoute()   真实路由验证：用本机 dsh 起一个会话、发一句「只回复两个字：在线」，
 *                      证明「模型 + Agent 工具链」这条链路真的通
 *   另有 classifyFailure()：把失败（缺 Key / 401 / 地址不对(bad_endpoint/not_found) / 模型名不存在 / 网关连不上 / 执行环境没起来）
 *   翻成用户能懂的原因 + 该怎么办，不让它悄悄降级成普通聊天。
 *   地址入口统一走 normalizeBaseURL()：粘贴完整 endpoint（.../v1/chat/completions）会自动去掉尾巴，不双拼（new50d）。
 *
 * 纪律：所有文件写操作先备份（.bak-douya-llm，只留一份）；任何异常返回 {ok:false, code, error}，
 * 绝不抛到渲染层；不覆盖用户其它内容（只动托管块与 refs 的那一个键）。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const MARK = '# >>> douya-llm route (managed by douya) >>>';
const END = '# <<< douya-llm route <<<';
const PROVIDER_ID = 'douya-llm';
const PROVIDER_DISPLAY = 'Douya LLM Route';
const KEY_ENV = 'DOUYA_LLM_KEY';
const BAK_SUFFIX = '.bak-douya-llm';

/** 本机目录（可注入，供测试用临时目录）。 */
function dirs(opts) {
  const o = opts || {};
  const home = o.homeDir || process.env.DOUYA_INIT_HOME || process.env.USERPROFILE || os.homedir();
  const appData = o.appData || process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const dataDir = o.dataDir || path.join(appData, 'douya-claw');
  const dsh = path.join(home, '.dsh');
  return {
    home,
    dataDir,
    dsh,
    patch: path.join(dsh, 'profiles', 'acp', 'cordis.patch.yml'),
    cred: path.join(dsh, '.credentials.yaml'),
    config: path.join(dataDir, 'config.json'),
  };
}

function readText(p) {
  try { return fs.readFileSync(p, 'utf8'); } catch { return ''; }
}
function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')) || {}; } catch { return {}; }
}
function backupOnce(p) {
  try {
    const bak = p + BAK_SUFFIX;
    if (fs.existsSync(p) && !fs.existsSync(bak)) fs.copyFileSync(p, bak);
  } catch { /* 备份失败不阻断写，但下面写失败会返回错误 */ }
}

/**
 * 归一化模型网关地址（与 backend.js 的 normalizeBaseURL 同一口径；new50d）：
 *   · 去首尾空白；缺协议补 http://
 *   · 剥掉末尾的 /chat/completions（及尾斜杠）
 * 为什么要有它：用户从网关文档里常把完整 endpoint（http://…/v1/chat/completions）整段粘进来，
 * 我们后面再拼一次 '/chat/completions' 就成了 /v1/chat/completions/chat/completions，
 * 网关直接回 404 Invalid URL（2026-12-18 真机踩到）。所以入口先归一化，后面只拼一次。
 */
function normalizeBaseURL(u) {
  let s = String(u == null ? '' : u).trim();
  if (!s) return '';
  // 只有「完全没写协议」才补 http://；写了 ftp:// 之类别的协议就原样留着，让调用方按 bad_base 拒掉
  if (!/^[a-z][a-z0-9+.\-]*:\/\//i.test(s)) s = 'http://' + s;
  s = s.replace(/\/+chat\/completions\/?$/i, '');
  s = s.replace(/\/+$/, '');
  return s;
}

/* ── yaml 小工具（只覆盖本模块用到的两种结构，不引第三方 yaml 依赖） ── */

/** 生成托管路由块（provider 定义 + 模型清单）。 */
function routeBlock(input) {
  const model = String(input.model || '').trim();
  const baseURL = normalizeBaseURL(input.baseURL);
  const name = String(input.displayName || '').trim() || PROVIDER_DISPLAY;
  const models = [model];
  for (const m of (input.extraModels || [])) {
    const s = String(m || '').trim();
    if (s && models.indexOf(s) < 0) models.push(s);
  }
  // 写法用「覆盖主插件 llm-pi-ai 的 providers 字典」而不是「插一个 /provider 行」：
  //   0.2.2-rc.3（豆芽随包安装器装的就是它）只认主插件上的 providers 字典，插 /provider 行
  //   会在 session/new 时报 `no adapter registered for provider "douya-llm"`；
  //   0.3.0-rc.2 两种都认（providers 字典的 Config 还在）。所以这一种写法两个版本通吃。
  //   已在 0.2.2-rc.3 与 0.3.0-rc.2 上各实测一次：model options 里都出现 douya-llm 组且为 currentValue。
  const lines = [
    MARK,
    '- id: llm-pi-ai',
    '  config:',
    '    providers:',
    '      ' + PROVIDER_ID + ':',
    '        displayName: ' + JSON.stringify(name),
    '        apiKeyEnv: ' + KEY_ENV,
    '        api: openai-completions',
    '        baseURL: ' + JSON.stringify(baseURL),
    '        compat:',
    '          thinkingFormat: deepseek',
    // new51b-fix：必须显式要求用 max_tokens 字段发请求。
    //   不写时 pi-ai 按自定义 provider 探测会发 max_completion_tokens；公司网关（one-api 系）在「思考关闭」时
    //   对这个字段只给 8192 输出（实测 2026-12-18：同参改回 max_tokens 可到 16384）。单次工具调用超过 8192
    //   就整块被截断（finish_reason=length、blocks 为空），dsh 以 stopReason=max_tokens 结束，豆芽只能报
    //   「豆芽未正常结束：max_tokens」且文件没写出来。
    '          maxTokensField: max_tokens',
    '        models:',
  ];
  for (const id of models) {
    lines.push('          - id: ' + id);
    lines.push('            name: ' + id);
    lines.push('            contextWindow: 131072');
    // new51b-fix：输出上限 16384 → 32768。
    //   dsh 在 reasoningEffort=high 时「思考 + 正文」共用这一份输出预算；实测 2026-12-18 设计类任务（宽 45k 字符思考）
    //   16384 被思考吃光、正文 0 字、以 stopReason=max_tokens 整轮失败。网关同参实测 max_tokens:32768 可跑到 17.7k 自然 stop。
    lines.push('            maxTokens: 32768');
    lines.push('            reasoningEfforts:');
    lines.push('              off: off');
    lines.push('              high: high');
    lines.push('              max: max');
  }
  lines.push(END);
  return lines.join('\n');
}

/** 移除旧的托管块（幂等；不碰块外任何内容）。 */
function removeManaged(text) {
  const s = String(text || '');
  const i = s.indexOf(MARK);
  if (i < 0) return s;
  const j = s.indexOf(END, i);
  const end = j < 0 ? s.length : j + END.length;
  let next = s.slice(0, i) + s.slice(end);
  next = next.replace(/\n{3,}/g, '\n\n');
  return next.replace(/[ \t]+$/gm, '');
}

/** 把 `- id: <id>` 这一项下的 config.provider / config.model 改成指定值（缺项则补）。 */
function upsertTopEntry(text, id, provider, model) {
  const lines = String(text || '').split(/\r?\n/);
  const headRe = new RegExp('^-\\s*id:\\s*' + id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$');
  const i = lines.findIndex((l) => headRe.test(l));
  if (i < 0) {
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    lines.push('- id: ' + id, '  config:', '    provider: ' + provider, '    model: ' + model);
    return lines.join('\n') + '\n';
  }
  let j = i + 1;
  while (j < lines.length && !/^-\s/.test(lines[j])) j += 1;
  const block = lines.slice(i + 1, j);
  const set = (key, val) => {
    const k = block.findIndex((l) => new RegExp('^\\s*' + key + ':').test(l));
    if (k >= 0) {
      const ind = (block[k].match(/^(\s*)/) || ['', '    '])[1];
      block[k] = ind + key + ': ' + val;
    } else {
      const ci = block.findIndex((l) => /^\s*config:\s*$/.test(l));
      if (ci >= 0) block.splice(ci + 1, 0, '    ' + key + ': ' + val);
      else block.push('  config:', '    ' + key + ': ' + val);
    }
  };
  set('provider', provider);
  set('model', model);
  lines.splice(i + 1, j - i - 1, ...block);
  return lines.join('\n') + '\n';
}

/** 读某个 `- id:` 项的 config.provider / model（只读体检用）。 */
function readTopEntry(text, id) {
  const lines = String(text || '').split(/\r?\n/);
  const headRe = new RegExp('^-\\s*id:\\s*' + id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$');
  const i = lines.findIndex((l) => headRe.test(l));
  if (i < 0) return null;
  let j = i + 1;
  while (j < lines.length && !/^-\s/.test(lines[j])) j += 1;
  const block = lines.slice(i + 1, j).join('\n');
  const pv = (block.match(/^\s*provider:\s*(\S+)\s*$/m) || [])[1] || '';
  const mv = (block.match(/^\s*model:\s*(\S+)\s*$/m) || [])[1] || '';
  return { provider: pv, model: mv };
}

/** 在 .credentials.yaml 的 `refs: { ... }` 里写一个键（只改这一个键）。 */
function upsertRef(credText, key, value) {
  const text = String(credText || '');
  const re = /^refs:[ \t]*\{(.*)\}[ \t]*$/m;
  const m = text.match(re);
  if (!m) return { ok: false, reason: 'refs_not_flow_map' };
  const raw = m[1].trim();
  const parts = raw ? raw.split(',').map((s) => s.trim()).filter(Boolean) : [];
  let found = false;
  const next = parts.map((p) => {
    const mm = p.match(/^([^:]+):\s*(.*)$/);
    if (mm && mm[1].trim() === key) { found = true; return key + ': ' + JSON.stringify(String(value)); }
    return p;
  });
  if (!found) next.push(key + ': ' + JSON.stringify(String(value)));
  return { ok: true, text: text.replace(re, 'refs: { ' + next.join(', ') + ' }') };
}

function hasRef(credText, key) {
  const m = String(credText || '').match(/^refs:[ \t]*\{(.*)\}[ \t]*$/m);
  if (!m) return false;
  return new RegExp('(^|,)\\s*' + key + '\\s*:').test(m[1]);
}

/** 把「harness 自动生成的空数组 `[]`」剥掉：它只是 YAML 空表占位，留着就没法往上加 `- id:` 条目。 */
function stripEmptyArray(text) {
  return String(text || '')
    .split(/\r?\n/)
    .filter((l) => !/^\s*\[\s*\]\s*$/.test(l))
    .join('\n');
}

/**
 * 全新生效前的 acp profile：harness 第一次起会话时会自己在 ~/.dsh/profiles/acp 生成这 4 个文件。
 * 但如果用户还没起过会话（全新电脑 / 先点「保存并初始化」），目录根本不存在 —— 我们就照它的
 * 默认样子先摆好（2026-12-18 在一台全新 HOME 上实测生成物，四个文件逐字对齐），
 * 免得用户卡在「请先让豆芽启动一次运行环境」这种他不是我们用户就没法理解的提示上。
 */
function ensureProfile(d) {
  if (fs.existsSync(d.patch)) return { ok: true, created: false };
  const root = path.dirname(d.patch);
  try {
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, 'cordis.yml'),
      '# dsh profile root — an empty entry list. The tree is composed as patches:\n' +
      '# each bundle in package.json\'s dsh.profile.bundles, then cordis.patch.yml, then any\n' +
      '# --patch overlays. Edit cordis.patch.yml, not this file.\n[]\n', 'utf8');
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({
      name: 'dsh-profile-acp',
      private: true,
      dependencies: {},
      dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-acp-app'] } },
    }, null, 2) + '\n', 'utf8');
    fs.writeFileSync(path.join(root, 'pnpm-workspace.yaml'),
      'packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\n', 'utf8');
    fs.writeFileSync(d.patch,
      '# Your patch layer for this dsh profile, applied after every bundle layer:\n' +
      '# a top-level YAML array of loader patch entries (id-targeted config\n' +
      '# overrides, disables, and insert lists; `!!js` expressions allowed).\n[]\n', 'utf8');
    try { fs.mkdirSync(d.dsh, { recursive: true }); } catch { /* ignore */ }
    return { ok: true, created: true };
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
}

/** 凭据文件不存在时的骨架（与 harness 生成的结构同形：version + records + refs）。 */
const CRED_SKELETON = 'version: 1\nrecords: {}\n';

/* ── 体检 ── */

function probe(opts) {
  const o = opts || {};
  const d = dirs(o);
  const items = [];
  let exe = '';
  try {
    // 与 dshClient 对齐：显式给过 DSH_EXECUTABLE（或 exePath）时它就是引擎会用的那个，
    // 体检不能因为「不在默认安装目录」就报未安装（那会让体检和实际执行互相打脸）。
    const explicit = o.exePath ? String(o.exePath) : (process.env.DSH_EXECUTABLE ? String(process.env.DSH_EXECUTABLE) : '');
    if (explicit && fs.existsSync(explicit)) exe = explicit;
    if (!exe) exe = require('./dshBootstrap').findDshExe() || '';
  } catch { /* ignore */ }
  items.push({
    id: 'harness', label: 'DeepSeek Harness 运行环境', required: true, ok: !!exe,
    detail: exe ? ('已安装：' + exe) : '未安装（点「初始化」自动安装，约 1 分钟）',
  });

  const hasDsh = fs.existsSync(d.dsh);
  items.push({ id: 'dshhome', label: '本机配置目录', required: true, ok: hasDsh, detail: hasDsh ? d.dsh : '未创建（首次运行后自动生成）' });

  const hasPatch = fs.existsSync(d.patch);
  items.push({
    id: 'profile', label: 'Agent 路由配置（acp）', required: true, ok: hasPatch,
    detail: hasPatch ? d.patch : '未生成（点「初始化」自动创建）',
  });

  const ptext = hasPatch ? readText(d.patch) : '';
  const hasBlock = ptext.includes(MARK);
  const acp = readTopEntry(ptext, 'acp');
  const inUse = !!(hasBlock && acp && acp.provider === PROVIDER_ID);
  items.push({
    id: 'route', label: '模型路由（豆芽托管）', required: true, ok: inUse,
    detail: inUse ? ('当前：' + PROVIDER_ID + ' / ' + (acp.model || '（未命名模型）'))
      : (hasBlock ? '托管块存在，但默认路由没指到它（点「初始化」修正）' : '未配置（点「初始化」自动写入）'),
  });

  const cfg = readJson(d.config);
  const credText = fs.existsSync(d.cred) ? readText(d.cred) : '';
  const hasCredKey = hasRef(credText, KEY_ENV);
  const publicGw = /api\.deepseek\.com/i.test(String(cfg.baseURL || ''));
  const needKey = publicGw || !!String(cfg.apiKey || '').trim();
  items.push({
    id: 'cred', label: '密钥已保存到本机凭据', required: needKey, ok: hasCredKey,
    detail: hasCredKey ? (KEY_ENV + ' 已写入 ' + d.cred) : (needKey ? '未写入（点「初始化」自动写入）' : '内网网关免 Key，可不填'),
  });

  const cfgOk = !!(cfg.model && cfg.baseURL && String(cfg.agentEngine || '').toLowerCase() === 'dsh');
  items.push({
    id: 'config', label: '豆芽配置（引擎/模型）', required: true, ok: cfgOk,
    detail: cfgOk ? ('引擎=' + cfg.agentEngine + '，模型=' + cfg.model) : '引擎或模型未配置（点「初始化」自动写入）',
  });

  const ready = items.every((x) => !x.required || x.ok);
  // new50d：显示「实际会用的地址」（已归一化）。若本机配置里存的还是带 /chat/completions 的脏地址，
  //   用 baseURLNeedsSave 标出来，界面提示用户点一次「保存并初始化」把磁盘上的也改干净。
  const rawBase = String(cfg.baseURL || '');
  const cleanBase = normalizeBaseURL(rawBase);
  return {
    ok: true,
    ready,
    items,
    dirs: { dsh: d.dsh, patch: d.patch, cred: d.cred, config: d.config },
    current: {
      engine: String(cfg.agentEngine || 'legacy'),
      dshProvider: String(cfg.dshProvider || ''),
      dshModel: String(cfg.dshModel || ''),
      baseURL: cleanBase,
      baseURLNeedsSave: !!rawBase.trim() && rawBase.trim() !== cleanBase,
      model: String(cfg.model || ''),
      hasKey: !!String(cfg.apiKey || '').trim(),
      routeHasKey: hasCredKey,
      acpProvider: acp ? acp.provider : '',
      acpModel: acp ? acp.model : '',
      managedBlock: hasBlock,
    },
  };
}

/* ── 写入托管路由 ── */

function applyRoute(input, opts) {
  const inp = input || {};
  const o = opts || {};
  const d = dirs(o);
  const rawBase = String(inp.baseURL || '').trim();
  const baseURL = normalizeBaseURL(rawBase);
  const apiKey = String(inp.apiKey || '').trim();
  const model = String(inp.model || '').trim();
  if (!baseURL || !/^https?:\/\//i.test(baseURL)) return { ok: false, code: 'bad_base', error: '模型网关地址必须以 http:// 或 https:// 开头' };
  if (!model) return { ok: false, code: 'bad_model', error: '请填写模型名（例如 deepseek-flash）' };
  if (/api\.deepseek\.com/i.test(baseURL) && !apiKey) {
    return { ok: false, code: 'need_key', error: '公网 DeepSeek 必须填写 API Key（不填会被 401 拒绝）' };
  }
  const notes = [];
  // 全新电脑上 harness 还没起过会话 ⇒ ~/.dsh/profiles/acp 不存在：照它的默认形态摆好再写路由
  if (!fs.existsSync(d.patch)) {
    const mk = ensureProfile(d);
    if (!mk.ok) return { ok: false, code: 'profile_missing', error: '生成 Agent 路由配置失败：' + (mk.error || 'unknown') };
    notes.push('已生成默认 Agent 路由配置（' + d.patch + '）');
  }
  try {
    const before = readText(d.patch);
    backupOnce(d.patch);
    let text = removeManaged(stripEmptyArray(before));
    text = upsertTopEntry(text, 'acp', PROVIDER_ID, model);
    text = upsertTopEntry(text, 'agent-default-model', PROVIDER_ID, model);
    text = text.replace(/\s+$/, '');
    const block = routeBlock({ baseURL, model, displayName: (inp.providerLabel || PROVIDER_DISPLAY) });
    fs.writeFileSync(d.patch, (text ? text + '\n\n' : '') + block + '\n', 'utf8');
  } catch (e) {
    return { ok: false, code: 'patch_write_failed', error: '写路由配置失败：' + ((e && e.message) || e) };
  }

  if (apiKey) {
    let credText = fs.existsSync(d.cred) ? readText(d.cred) : '';
    // 全新电脑上还没有凭据文件：按 harness 的结构先起一个骨架（version + records + refs），
    // 只往里加我们这一个 ref，不碰别的记录。
    if (!credText.trim()) credText = CRED_SKELETON + 'refs: {}\n';
    else if (!/^refs:/m.test(credText)) credText = credText.replace(/\s*$/, '\n') + 'refs: {}\n';
    const r = upsertRef(credText, KEY_ENV, apiKey);
    if (r.ok) {
      try { backupOnce(d.cred); fs.writeFileSync(d.cred, r.text, 'utf8'); } catch (e) {
        return { ok: false, code: 'cred_write_failed', error: '写本机凭据失败：' + ((e && e.message) || e) };
      }
    } else {
      notes.push('本机凭据文件不是预期的 refs 结构，Key 没有自动写入；请检查 ' + d.cred);
    }
  }

  try {
    const cur = readJson(d.config);
    const patch = Object.assign({}, cur, {
      baseURL,
      apiKey: apiKey || cur.apiKey || '',
      model,
      agentEngine: 'dsh',
      dshProvider: PROVIDER_ID,
      dshModel: model,
    });
    fs.mkdirSync(path.dirname(d.config), { recursive: true });
    fs.writeFileSync(d.config, JSON.stringify(patch, null, 2));
  } catch (e) {
    return { ok: false, code: 'config_write_failed', error: '写豆芽配置失败：' + ((e && e.message) || e) };
  }

  // 让当前进程立刻生效：live cfg 合并 + 释放旧 dsh 客户端（下一轮重建）
  if (!o.noLive) {
    try {
      const be = require('./backend');
      const live = be && typeof be.getConfig === 'function' ? be.getConfig() : null;
      if (live) Object.assign(live, { baseURL, apiKey: apiKey || live.apiKey || '', model, agentEngine: 'dsh', dshProvider: PROVIDER_ID, dshModel: model });
    } catch { /* 仅测试环境会没有 backend */ }
    try { require('./agentEngineDsh').disposeDshEngine(); } catch { /* ignore */ }
  }

  const p = probe(o);
  // new50d：normalized=true 表示用户贴的地址被整理过（例如剥掉了末尾的 /chat/completions），
  //   界面会明说「已自动整理为 <baseURL>」，不让它悄悄改。
  return { ok: true, notes, probe: p, baseURL, normalized: rawBase !== baseURL };
}

/* ── 安装运行环境 ── */

async function installHarness(opts) {
  const o = opts || {};
  try {
    const bs = require('./dshBootstrap');
    const exe = bs.findDshExe();
    if (exe) return { ok: true, already: true, exe };
    const r = await bs.ensureDsh({ resourcesPath: o.resourcesPath });
    if (r && r.ok) return { ok: true, installed: true, exe: r.exe };
    return { ok: false, code: 'install_failed', error: '运行环境安装未完成：' + ((r && r.reason) || 'unknown') };
  } catch (e) {
    return { ok: false, code: 'install_failed', error: '运行环境安装失败：' + ((e && e.message) || e) };
  }
}

/* ── 把底层报错翻成用户能懂的话 ── */

function classifyFailure(raw) {
  const s = String(raw || '');
  if (/no API key for provider route|apiKeyEnv|missing api.?key/i.test(s)) {
    return { code: 'route_no_key', title: '模型路由缺少密钥', detail: s.slice(0, 300), fix: '在本页重新填一次 API Key 并点「保存并初始化」。' };
  }
  if (/\b401\b|\b403\b|unauthorized|invalid api key|authentication/i.test(s)) {
    return { code: 'bad_key', title: 'API Key 无效', detail: s.slice(0, 300), fix: '检查 Key 是否复制完整、是否属于这个网关（内网/公网的 Key 不通用）。' };
  }
  if (/unknown reasoning effort/i.test(s)) {
    return { code: 'effort_unsupported', title: '模型不支持所选思考档', detail: s.slice(0, 300), fix: '换用该网关支持的模型名，或把思考档调低。' };
  }
  // new50d：地址被拼重（/chat/completions/chat/completions）或路径写错时，网关回 404 + "Invalid URL (POST …)"。
  //   必须在 bad_model 之前判断：以前 \b404\b 把它吃成「模型名不存在」，给出完全错误的指引（2026-12-18 真机踩到）。
  if (/Invalid URL|chat\/completions\/chat\/completions|Cannot (?:POST|GET) \/|ERR_INVALID_URL/i.test(s)) {
    return { code: 'bad_endpoint', title: '模型网关地址不对（路径重复或写错了）', detail: s.slice(0, 300), fix: '网关地址只填到 /v1 为止（例如 http://llm.example.com:10003/v1），不要带 /chat/completions。新版会在保存时自动去掉末尾多余的 /chat/completions，回本页点一次「保存并初始化」即可。' };
  }
  // new50d：内网网关（one-api 系）对不存在的模型回的是 503 + 「No available channel for model X」而不是 404 ——
  //   真机实测：deepseek-v4-pro-wb 通，随便编个模型名 → 503 No available channel for model …。归到「模型名不存在」。
  if (/model.*not found|unknown model|model_not_exist|model.*does not exist|no such model|no available channel for model/i.test(s)) {
    return { code: 'bad_model', title: '模型名不存在', detail: s.slice(0, 300), fix: '内网网关用 deepseek-v4-pro-wb，公网 DeepSeek 用 deepseek-flash；按网关的模型表填写。' };
  }
  // 光秃秃一个 404（正文没说是模型还是路径）：不猜，把两种可能都摆出来。
  if (/\b404\b/.test(s)) {
    return { code: 'not_found', title: '网关返回 404（找不到）', detail: s.slice(0, 300), fix: '两种可能：地址不对（只填到 /v1 为止，别带 /chat/completions）或模型名不在这个网关的模型表里（内网网关常用 deepseek-v4-pro-wb，公网 DeepSeek 用 deepseek-flash）。' };
  }
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|fetch failed|socket hang up|EAI_AGAIN|网络|超时/i.test(s)) {
    return { code: 'gw_unreachable', title: '连不上模型网关', detail: s.slice(0, 300), fix: '确认地址能在这台电脑上访问（内网地址只有公司网络可达；公网地址要能出网）。' };
  }
  // new50c：code=5 = 子进程「起一下就退，什么都没说」。实测只在「豆芽本身是从某个受管环境（沙箱/宿主工具）里拉起来的」时出现，
  //   正常从桌面启动不会（2026-12-18 对照：独立进程直起连测 3 次全过 / 沙箱树里 2 次全挂）。单独给人话，别和「没装」混在一起。
  if (/服务器进程退出 code=5\b/.test(s)) {
    return { code: 'spawn_denied', title: 'Agent 运行环境被系统拦住了（启动即退出，code=5）', detail: s.slice(0, 300), fix: '先把豆芽彻底关掉、从桌面图标重新打开再试；如果这台电脑装了安全软件，把豆芽加进白名单。若豆芽是从别的工具或命令行里启动的，请改成从桌面启动——那种环境会拦住豆芽拉起子进程。' };
  }
  if (/服务器进程退出|start.*timeout|初始化失败|找不到 DeepSeek Harness 可执行文件|resources\/app\.asar 不存在/i.test(s)) {
    return { code: 'harness_down', title: 'Agent 运行环境没起来', detail: s.slice(0, 300), fix: '在设置 → 模型接入 重新点「初始化运行环境」；若反复失败请把这条错误发给我们。' };
  }
  return { code: 'unknown', title: '验证失败', detail: s.slice(0, 300), fix: '按错误详情检查地址 / Key / 模型名，或把这条信息发给我们。' };
}

/* ── 验证 1：直连探活（等价设置页“测试”） ── */

async function testDirect(input) {
  const inp = input || {};
  // new50d：先归一化（剥掉末尾 /chat/completions），下面只拼一次 '/chat/completions'。
  const baseURL = normalizeBaseURL(inp.baseURL);
  let apiKey = String(inp.apiKey || '').trim();
  const model = String(inp.model || '').trim();
  // 页面上 Key 是密码框、已保存时留空 = 不改：留空就用本机已存的那把 Key 去测，
  // 否则「测一下」会拿空 Key 打网关，出来一个 401 把人吓一跳（真机上就这样踩了一次）。
  if (!apiKey) { try { apiKey = String(readJson(dirs({}).config).apiKey || '').trim(); } catch { /* ignore */ } }
  if (!baseURL || !/^https?:\/\//i.test(baseURL) || !model) return { ok: false, error: '地址或模型名为空' };
  const t0 = Date.now();
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = 'Bearer ' + apiKey;
    // new50d：max_tokens 8 → 64。思考型模型（deepseek-v4-pro-wb）8 个 token 全花在 reasoning 上，
    //   content 是空串、finish_reason=length（真机实测）；64 才能稳定拿到「在线」两个字。
    const up = await fetch(baseURL + '/chat/completions', {
      method: 'POST',
      headers,
      body: JSON.stringify({ model, messages: [{ role: 'user', content: '只回复两个字：在线' }], stream: false, max_tokens: 64 }),
    });
    const text = await up.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* ignore */ }
    if (up.status === 401 || up.status === 403) {
      return { ok: false, status: up.status, error: '鉴权失败（' + up.status + '）：Key 无效或没带上', latencyMs: Date.now() - t0, diag: classifyFailure(up.status + ' unauthorized') };
    }
    if (!up.ok) {
      const msg = json && json.error && json.error.message ? json.error.message : (json && json.message ? json.message : '');
      const errText = '网关返回 HTTP ' + up.status + (msg ? '：' + msg : '');
      // new50d：直连失败也带上分类与「怎么办」，和 Agent 路由那一栏同一套口径。
      return { ok: false, status: up.status, error: errText, latencyMs: Date.now() - t0, diag: classifyFailure(up.status + ' ' + errText) };
    }
    const reply = json && json.choices && json.choices[0] && json.choices[0].message ? json.choices[0].message.content : '';
    return { ok: true, model, reply: String(reply || '').slice(0, 50), latencyMs: Date.now() - t0, baseURL };
  } catch (e) {
    const msg = (e && e.name === 'AbortError' ? '请求超时' : String((e && e.message) || e));
    return { ok: false, error: msg, latencyMs: Date.now() - t0, diag: classifyFailure(msg) };
  }
}

/* ── 验证 2：真实路由（走本机 dsh 起一个会话，证明模型 + Agent 工具链都通） ── */

async function testRoute(opts) {
  const o = opts || {};
  const d = dirs(o);
  const cfg = readJson(d.config);
  const model = String(cfg.dshModel || cfg.model || '').trim();
  const t0 = Date.now();
  let cli = null;
  try {
    const { createDshClient } = require('./dshClient');
    // 引擎可能已经持有自己的 dsh 子进程；同一台机器上同时起两个 dsh 客户端并不安全
    // （实测同一进程里成功起过一个之后，再 spawn 会 11~30ms 就 code=5 退出）。
    // 验证前先释放引擎客户端，验证完由引擎在下一轮按需重建。
    try { require('./agentEngineDsh').disposeDshEngine(); } catch { /* 单测里没有引擎模块 */ }
    const cwd = o.cwd || path.join(os.tmpdir(), 'douya-llm-test');
    try { fs.mkdirSync(cwd, { recursive: true }); } catch { /* ignore */ }
    const logger = { info: () => {}, warn: () => {}, error: () => {} };
    cli = createDshClient({
      cwd,
      promptTimeoutMs: 90000,
      startTimeoutMs: 60000,
      onPermission: 'deny',
      logger,
    });
    await cli.start();
    const route = JSON.stringify([String(cfg.dshProvider || PROVIDER_ID), model]);
    const s = await cli.newSession({ cwd, model: route });
    const r = await cli.prompt(s.sessionId, '只回复两个字：在线', { timeoutMs: 90000 });
    const text = String((r && r.text) || '').trim();
    try { await cli.dispose(); } catch { /* ignore */ }
    if (!/在线/.test(text)) {
      return {
        ok: false, ms: Date.now() - t0, reply: text.slice(0, 120), stopReason: (r && r.stopReason) || '',
        error: '运行环境返回了空结果或异常停止（stopReason=' + ((r && r.stopReason) || 'unknown') + '）',
        diag: classifyFailure('服务器进程退出'),
      };
    }
    return { ok: true, ms: Date.now() - t0, model, reply: text.slice(0, 80), stopReason: r.stopReason };
  } catch (e) {
    try { if (cli) await cli.dispose(); } catch { /* ignore */ }
    const msg = String((e && e.message) || e);
    return { ok: false, ms: Date.now() - t0, error: msg.slice(0, 400), diag: classifyFailure(msg) };
  }
}

/* ── IPC 注册（渲染层只经 window.api.invoke('dsh:init:*') 调用） ── */

function register(ipcMain) {
  ipcMain.handle('dsh:init:probe', () => probe());
  ipcMain.handle('dsh:init:apply', (_e, input) => {
    try { return applyRoute(input || {}); } catch (e) { return { ok: false, code: 'exception', error: String((e && e.message) || e) }; }
  });
  ipcMain.handle('dsh:init:direct', (_e, input) => testDirect(input || {}));
  ipcMain.handle('dsh:init:test', (_e, opts) => testRoute(opts || {}));
  ipcMain.handle('dsh:init:install', (_e, opts) => {
    const o = Object.assign({}, opts || {});
    if (!o.resourcesPath && process.resourcesPath) o.resourcesPath = process.resourcesPath;
    return installHarness(o);
  });
}

module.exports = {
  register,
  probe,
  applyRoute,
  testDirect,
  testRoute,
  installHarness,
  classifyFailure,
  normalizeBaseURL,
  routeBlock,
  removeManaged,
  upsertTopEntry,
  readTopEntry,
  upsertRef,
  hasRef,
  dirs,
  MARK,
  END,
  PROVIDER_ID,
  KEY_ENV,
};
