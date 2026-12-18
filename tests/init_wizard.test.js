// _init_unit.js —— new50a（P0 初始化与模型接入）单测：全部在临时目录里跑，不碰真实 ~/.dsh 与 config.json
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const W = require('../src/main/initWizard');

const rows = [];
let pass = 0, fail = 0;
function ok(id, cond, note) {
  if (cond) pass += 1; else fail += 1;
  rows.push({ id, pass: !!cond, note: note || '' });
  console.log((cond ? 'PASS ' : 'FAIL ') + id + (note ? ' | ' + note : ''));
}
function mkTmp(tag) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'douya-init-' + tag + '-'));
  fs.mkdirSync(path.join(d, '.dsh', 'profiles', 'acp'), { recursive: true });
  fs.mkdirSync(path.join(d, 'appdata', 'douya-claw'), { recursive: true });
  return { home: d, appData: path.join(d, 'appdata'), dataDir: path.join(d, 'appdata', 'douya-claw') };
}
const PATCH0 = [
  '# 豆芽接 dsh 的 acp profile 覆盖层。',
  '- id: acp',
  '  config:',
  '    provider: deepseek-account',
  '    model: deepseek-flash',
  '',
  '- id: agent-default-model',
  '  config:',
  '    provider: deepseek-account',
  '    model: deepseek-flash',
  '',
  '# >>> huashu-design auto-mount (managed by douya) >>>',
  '- insert:',
  '    - id: huashu-design-skill',
  "      name: '@deepseek-ai/dsh-skill-filesystem'",
  '      config:',
  '        providerName: huashu-design',
  '        bundledSkillDir: "C:\\\\x\\\\huashu"',
  '# <<< huashu-design auto-mount <<<',
  '',
].join('\n');
const CRED0 = [
  'version: 1',
  'records:',
  '  deepseek-account-platform/default:',
  '    kind: grant',
  '    payload:',
  '      token: abc.def.ghi',
  'refs: { DEEPSEEK_API_KEY: sk-old, DOUYA_GW_KEY: gw-old }',
  '',
].join('\n');

async function run() {
  // 1) 全新用户（零本机配置）：probe not ready；apply 自动摆出默认 acp profile 并写路由
  //    判据变更（new50a）：原来是返回 profile_missing 让用户「先让运行环境启动一次」；
  //    按需求方 P0「全新电脑零本机配置」改成自动生成默认 profile（四个文件逐字对齐 harness 自己生成的样子）。
  {
    const t = mkTmp('fresh');
    const p = W.probe({ homeDir: t.home, appData: t.appData, dataDir: t.dataDir });
    ok('A1 fresh probe not ready', p.ready === false && p.items.find((x) => x.id === 'profile').ok === false, JSON.stringify(p.items.map((x) => x.id + ':' + x.ok)));
    ok('A2 fresh current engine=legacy', p.current.engine === 'legacy');
    const r = W.applyRoute({ baseURL: 'https://api.deepseek.com/v1', apiKey: 'sk-1', model: 'deepseek-flash' }, { homeDir: t.home, appData: t.appData, dataDir: t.dataDir, noLive: true });
    ok('A3 fresh apply auto-creates profile', r.ok === true && (r.notes || []).some((n) => /已生成默认 Agent 路由配置/.test(n)), JSON.stringify(r).slice(0, 160));
    const d = W.dirs({ homeDir: t.home, appData: t.appData, dataDir: t.dataDir });
    const prof = path.dirname(d.patch);
    ok('A4 fresh profile files', fs.existsSync(d.patch) && fs.existsSync(path.join(prof, 'cordis.yml')) && fs.existsSync(path.join(prof, 'package.json')) && fs.existsSync(path.join(prof, 'pnpm-workspace.yaml')));
    ok('A5 fresh profile manifest = harness default', (() => {
      const pkg = JSON.parse(fs.readFileSync(path.join(prof, 'package.json'), 'utf8'));
      return pkg.name === 'dsh-profile-acp' && pkg.private === true && Array.isArray(pkg.dsh.profile.bundles)
        && pkg.dsh.profile.bundles.length === 2 && pkg.dsh.profile.bundles[0] === '@deepseek-ai/dsh-base' && pkg.dsh.profile.bundles[1] === '@deepseek-ai/dsh-acp-app';
    })());
    const pt = fs.readFileSync(d.patch, 'utf8');
    ok('A6 fresh patch has no leftover [] + route entries', !/^\s*\[\s*\]\s*$/m.test(pt) && /- id: acp[\s\S]{0,120}provider: douya-llm/.test(pt) && pt.includes(W.MARK));
    ok('A7 fresh creds skeleton + ref', (() => {
      const ct = fs.readFileSync(d.cred, 'utf8');
      return /^version: 1$/m.test(ct) && /^records: \{\}$/m.test(ct) && /refs:\s*\{[^}]*DOUYA_LLM_KEY:\s*"sk-1"/.test(ct);
    })());
    const p2 = W.probe({ homeDir: t.home, appData: t.appData, dataDir: t.dataDir });
    ok('A8 fresh probe ready after apply', p2.ready === true, JSON.stringify(p2.items.filter((x) => !x.ok)));
    // 已是 harness 生成的 `[]` 空 patch（先起过一次会话的新用户）也要能直接写进去
    const t2 = mkTmp('emptyarr'); const d2 = W.dirs({ homeDir: t2.home, appData: t2.appData, dataDir: t2.dataDir });
    fs.mkdirSync(path.dirname(d2.patch), { recursive: true });
    fs.writeFileSync(d2.patch, '# header\n[]\n', 'utf8');
    const r2 = W.applyRoute({ baseURL: 'http://llm.example.com:10003/v1', apiKey: '', model: 'deepseek-v4-pro-wb' }, { homeDir: t2.home, appData: t2.appData, dataDir: t2.dataDir, noLive: true });
    const pt2 = fs.readFileSync(d2.patch, 'utf8');
    ok('A9 empty-array patch handled', r2.ok === true && !/^\s*\[\s*\]\s*$/m.test(pt2) && /- id: acp[\s\S]{0,120}provider: douya-llm/.test(pt2), JSON.stringify(r2).slice(0, 120));
  }
  // 2) 有 profile：apply 写托管块 + acp/agent-default-model + refs + config
  let t1;
  {
    t1 = mkTmp('apply');
    const d = W.dirs({ homeDir: t1.home, appData: t1.appData, dataDir: t1.dataDir });
    fs.writeFileSync(d.patch, PATCH0, 'utf8');
    fs.writeFileSync(d.cred, CRED0, 'utf8');
    const r = W.applyRoute({ baseURL: 'https://api.deepseek.com/v1', apiKey: 'sk-new-123', model: 'deepseek-flash' }, { homeDir: t1.home, appData: t1.appData, dataDir: t1.dataDir, noLive: true });
    ok('B1 apply ok', r.ok === true, JSON.stringify(r).slice(0, 200));
    const pt = fs.readFileSync(d.patch, 'utf8');
    ok('B2 patch has managed block once', (pt.match(new RegExp(W.MARK.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) || []).length === 1 && pt.includes(W.END));
    ok('B3 acp provider -> douya-llm', /- id: acp[\s\S]{0,120}provider: douya-llm/.test(pt) && /- id: acp[\s\S]{0,160}model: deepseek-flash/.test(pt));
    ok('B4 default-model provider -> douya-llm', /- id: agent-default-model[\s\S]{0,120}provider: douya-llm/.test(pt));
    ok('B5 huashu block intact', pt.includes('huashu-design-skill') && pt.includes('huashu-design auto-mount'));
    ok('B6 baseURL + apiKeyEnv in block', pt.includes('baseURL: "https://api.deepseek.com/v1"') && pt.includes('apiKeyEnv: DOUYA_LLM_KEY'));
    const ct = fs.readFileSync(d.cred, 'utf8');
    ok('B7 refs: new key present, old keys intact', /refs:\s*\{[^}]*DOUYA_LLM_KEY:\s*"sk-new-123"/.test(ct) && ct.includes('DEEPSEEK_API_KEY: sk-old') && ct.includes('DOUYA_GW_KEY: gw-old') && ct.includes('record') === false ? true : (/refs:\s*\{[^}]*DOUYA_LLM_KEY:\s*"sk-new-123"/.test(ct) && ct.includes('DEEPSEEK_API_KEY: sk-old') && ct.includes('DOUYA_GW_KEY: gw-old') && ct.includes('records:')));
    ok('B8 config written', (() => { const c = JSON.parse(fs.readFileSync(d.config, 'utf8')); return c.baseURL === 'https://api.deepseek.com/v1' && c.model === 'deepseek-flash' && c.agentEngine === 'dsh' && c.dshProvider === 'douya-llm' && c.dshModel === 'deepseek-flash' && c.apiKey === 'sk-new-123'; })());
    ok('B9 backup made (only one)', fs.existsSync(d.patch + '.bak-douya-llm') && fs.existsSync(d.cred + '.bak-douya-llm'));
    const p = W.probe({ homeDir: t1.home, appData: t1.appData, dataDir: t1.dataDir });
    ok('B10 probe ready after apply', p.ready === true, JSON.stringify(p.items.filter((x) => !x.ok)));
    ok('B11 probe shows route in use', p.current.acpProvider === 'douya-llm' && p.current.acpModel === 'deepseek-flash' && p.current.routeHasKey === true);
  }
  // 3) 幂等 + 换模型/换地址：不应叠加托管块；acp.model 跟着变
  {
    const d = W.dirs({ homeDir: t1.home, appData: t1.appData, dataDir: t1.dataDir });
    const r = W.applyRoute({ baseURL: 'http://llm.example.com:10003/v1', apiKey: 'gw-2', model: 'deepseek-v4-pro-wb' }, { homeDir: t1.home, appData: t1.appData, dataDir: t1.dataDir, noLive: true });
    ok('C1 re-apply ok', r.ok === true);
    const pt = fs.readFileSync(d.patch, 'utf8');
    const cnt = (pt.match(/douya-llm route \(managed by douya\)/g) || []).length;
    ok('C2 still one managed block', cnt === 1, 'cnt=' + cnt);
    ok('C3 acp model updated', /- id: acp[\s\S]{0,160}model: deepseek-v4-pro-wb/.test(pt));
    ok('C4 block baseURL updated', pt.includes('http://llm.example.com:10003/v1') && !pt.includes('https://api.deepseek.com/v1'));
    const ct = fs.readFileSync(d.cred, 'utf8');
    ok('C5 refs key replaced not duplicated', (ct.match(/DOUYA_LLM_KEY/g) || []).length === 1 && ct.includes('gw-2'));
    ok('C6 huashu still intact', pt.includes('huashu-design-skill'));
    ok('C7 no backup overwrite', fs.readFileSync(d.patch + '.bak-douya-llm', 'utf8').includes('deepseek-account'));
  }
  // 4) 输入校验
  {
    const t = mkTmp('valid'); const d = W.dirs({ homeDir: t.home, appData: t.appData, dataDir: t.dataDir });
    fs.writeFileSync(d.patch, PATCH0, 'utf8'); fs.writeFileSync(d.cred, CRED0, 'utf8');
    const o = { homeDir: t.home, appData: t.appData, dataDir: t.dataDir, noLive: true };
    ok('D1 bad baseURL', W.applyRoute({ baseURL: 'ftp://x', apiKey: 'k', model: 'm' }, o).code === 'bad_base');
    ok('D2 empty model', W.applyRoute({ baseURL: 'http://x/v1', apiKey: 'k', model: '' }, o).code === 'bad_model');
    ok('D3 public without key', W.applyRoute({ baseURL: 'https://api.deepseek.com/v1', apiKey: '', model: 'deepseek-flash' }, o).code === 'need_key');
    ok('D4 intranet without key allowed', (() => { const r = W.applyRoute({ baseURL: 'http://llm.example.com:10003/v1', apiKey: '', model: 'deepseek-v4-pro-wb' }, o); return r.ok === true; })());
  }
  // 5) 没有 acp 项的 patch：自动补上两项
  {
    const t = mkTmp('noentry'); const d = W.dirs({ homeDir: t.home, appData: t.appData, dataDir: t.dataDir });
    fs.writeFileSync(d.patch, '# empty\n', 'utf8'); fs.writeFileSync(d.cred, CRED0, 'utf8');
    const r = W.applyRoute({ baseURL: 'http://llm.example.com:10003/v1', apiKey: 'k', model: 'deepseek-v4-pro-wb' }, { homeDir: t.home, appData: t.appData, dataDir: t.dataDir, noLive: true });
    const pt = fs.readFileSync(d.patch, 'utf8');
    ok('E1 empty patch applied', r.ok === true && /- id: acp[\s\S]{0,120}provider: douya-llm/.test(pt) && /- id: agent-default-model[\s\S]{0,120}provider: douya-llm/.test(pt));
  }
  // 6) 凭据文件结构不是 flow map：不破坏文件，给 note
  {
    const t = mkTmp('cred2'); const d = W.dirs({ homeDir: t.home, appData: t.appData, dataDir: t.dataDir });
    fs.writeFileSync(d.patch, PATCH0, 'utf8');
    fs.writeFileSync(d.cred, 'version: 1\nrefs:\n  A: b\n', 'utf8');
    const r = W.applyRoute({ baseURL: 'https://api.deepseek.com/v1', apiKey: 'sk-x', model: 'deepseek-flash' }, { homeDir: t.home, appData: t.appData, dataDir: t.dataDir, noLive: true });
    ok('F1 block-style refs: apply ok with note', r.ok === true && (r.notes || []).some((n) => /refs/.test(n)) && fs.readFileSync(d.cred, 'utf8') === 'version: 1\nrefs:\n  A: b\n');
  }
  // 7) classifyFailure
  {
    const cases = [
      ['no API key for provider route "x"', 'route_no_key'],
      ['gateway 401 Unauthorized', 'bad_key'],
      ['HTTP 404: model not found', 'bad_model'],
      ['getaddrinfo ENOTFOUND api.deepseek.com', 'gw_unreachable'],
      ['服务器进程退出 code=5', 'spawn_denied'],
      ['服务器进程退出 code=3', 'harness_down'],
      ['unknown reasoning effort for douya-gw/deepseek-v4-pro', 'effort_unsupported'],
      ['something weird', 'unknown'],
    ];
    cases.forEach(([m, want], i) => {
      const r = W.classifyFailure(m);
      ok('G' + (i + 1) + ' classify ' + want, r.code === want && !!r.title && !!r.fix, r.code);
    });
  }
  // 7b) new50d：地址归一化 + 双拼 404 不再被误判成 bad_model（需求方 2026-12-18 真机报障）
  {
    const cases = [
      ['session/prompt → [-32603] Internal error: turn failed: 404: {"message":"Invalid URL (POST /v1/chat/completions/chat/completions)","type":"invalid_request_error","param":"","code":""}', 'bad_endpoint'],
      ['网关返回 HTTP 404：Invalid URL (POST /v1/chat/completions/chat/completions)', 'bad_endpoint'],
      ['HTTP 404: The model `deepseek-x` does not exist', 'bad_model'],
      ['网关返回 HTTP 503：No available channel for model no-such-model-xyz under group default (distributor)', 'bad_model'],
      ['turn failed: 404: ', 'not_found'],
    ];
    cases.forEach(([m, want], i) => {
      const r = W.classifyFailure(m);
      ok('H' + (i + 1) + ' classify ' + want, r.code === want && !!r.title && !!r.fix, r.code);
    });
    ok('H6 normalize strips /chat/completions', W.normalizeBaseURL('http://llm.example.com:10003/v1/chat/completions') === 'http://llm.example.com:10003/v1');
    ok('H7 normalize adds http:// and trims slash', W.normalizeBaseURL(' llm.example.com:10003/v1/ ') === 'http://llm.example.com:10003/v1');
    ok('H8 normalize keeps plain base', W.normalizeBaseURL('https://api.deepseek.com/v1') === 'https://api.deepseek.com/v1');
    const t = mkTmp('norm'); const d = W.dirs({ homeDir: t.home, appData: t.appData, dataDir: t.dataDir });
    fs.writeFileSync(d.patch, PATCH0, 'utf8'); fs.writeFileSync(d.cred, CRED0, 'utf8');
    const r = W.applyRoute({ baseURL: 'http://llm.example.com:10003/v1/chat/completions', apiKey: '', model: 'deepseek-v4-pro-wb' }, { homeDir: t.home, appData: t.appData, dataDir: t.dataDir, noLive: true });
    const pt = fs.readFileSync(d.patch, 'utf8'); const cf = JSON.parse(fs.readFileSync(d.config, 'utf8'));
    ok('H9 apply normalizes full endpoint', r.ok === true && r.normalized === true && r.baseURL === 'http://llm.example.com:10003/v1' && !pt.includes('chat/completions') && cf.baseURL === 'http://llm.example.com:10003/v1', JSON.stringify({ normalized: r.normalized, baseURL: r.baseURL }));
    fs.writeFileSync(d.config, JSON.stringify({ baseURL: 'http://llm.example.com:10003/v1/chat/completions', model: 'deepseek-v4-pro-wb', apiKey: 'k', agentEngine: 'dsh' }));
    const p = W.probe({ homeDir: t.home, appData: t.appData, dataDir: t.dataDir });
    ok('H10 probe normalizes + flags dirty', p.current.baseURL === 'http://llm.example.com:10003/v1' && p.current.baseURLNeedsSave === true, JSON.stringify({ b: p.current.baseURL, dirty: p.current.baseURLNeedsSave }));
  }
  // 8) 当前机器只读体检（不写任何东西）
  {
    const p = W.probe();
    console.log('  [readonly probe] ready=' + p.ready + ' engine=' + p.current.engine + ' acpProvider=' + p.current.acpProvider + ' managedBlock=' + p.current.managedBlock + ' routeHasKey=' + p.current.routeHasKey);
  }
  // 9) new50d：testDirect 端到端（本地假网关，复刻「粘完整 endpoint → /v1/chat/completions/chat/completions」）
  {
    const http = require('http');
    const hits = [];
    const srv = http.createServer((req, res) => {
      req.on('data', () => {});
      req.on('end', () => {
        hits.push(req.method + ' ' + req.url);
        if (req.method === 'POST' && req.url === '/v1/chat/completions') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ choices: [{ message: { content: '在线' } }] }));
        } else {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Invalid URL (POST ' + req.url + ')' } }));
        }
      });
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port;
    const d1 = await W.testDirect({ baseURL: 'http://127.0.0.1:' + port + '/v1/chat/completions', apiKey: 'k', model: 'deepseek-v4-pro-wb' });
    ok('I1 testDirect strips full endpoint (no double /chat/completions)', d1.ok === true && d1.reply === '在线' && hits[0] === 'POST /v1/chat/completions' && !hits.some((h) => /chat\/completions\/chat\/completions/.test(h)), JSON.stringify(hits));
    const d2 = await W.testDirect({ baseURL: 'http://127.0.0.1:' + port + '/v1/chat/completions/chat/completions', apiKey: 'k', model: 'm' });
    ok('I2 double endpoint -> 404 with diag bad_endpoint + fix', d2.ok === false && !!d2.diag && d2.diag.code === 'bad_endpoint' && !!d2.diag.fix, JSON.stringify(d2.diag || {}).slice(0, 120));
    const d3 = await W.testDirect({ baseURL: 'http://127.0.0.1:' + port + '/v1', apiKey: 'k', model: 'm' });
    ok('I3 plain base still works', d3.ok === true);
    srv.close();
  }

  finish();
}

function finish() {
  const out = { at: new Date().toISOString(), pass, fail, rows };
  fs.writeFileSync(path.join(__dirname, '_init_unit.json'), JSON.stringify(out, null, 1));
  console.log('\nRESULT pass=' + pass + ' fail=' + fail);
  process.exit(fail ? 1 : 0);
}
run().catch((e) => { console.error(e); process.exit(1); });
