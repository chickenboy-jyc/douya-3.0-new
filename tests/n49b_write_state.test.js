/* new49b 单测：describeWriteState 三态 / describeFailure / isWriteToolTitle
 * 只测纯函数，不启 app。run: node _n49b_unit.js
 */
const path = require('path');
const SRC = path.join(__dirname, '..', 'src', 'main');
const E = require(path.join(SRC, 'agentEngineDsh.js'));

let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  ✓ ' + name); } else { fail++; console.log('  ✗ ' + name + (extra ? ' → ' + extra : '')); } };

console.log('== describeWriteState ==');
let r;
r = E.describeWriteState([], 'C:/tmp', {});
ok('空回执 → none', r.state === 'none' && /没有发生任何文件写入/.test(r.text), JSON.stringify(r));
ok('none 不承诺成功/失败', !/完成|成功写入/.test(r.text));

r = E.describeWriteState([{ id: '1', state: 'pending', title: 'write_file' }], 'C:/tmp', {});
ok('有 pending 无终态 → uncertain', r.state === 'uncertain' && /无法确认/.test(r.text), JSON.stringify(r));
ok('uncertain 说「不能断定写成功，也不能断定没写」', /不能断定写成功/.test(r.text) && /也不能断定没写/.test(r.text));
ok('uncertain 不出现「没有发生任何文件写入」', !/没有发生任何文件写入/.test(r.text));

r = E.describeWriteState([
  { id: '1', state: 'ok', path: 'C:/tmp/a.md', exists: true },
], 'C:/tmp', {}); // allDone 未给（失败分支）
ok('有 ok 回执 + 本轮失败 → partial', r.state === 'partial' && /部分文件已写入/.test(r.text), JSON.stringify(r));
ok('partial 点出磁盘确认文件名 + 不算完成', /a\.md/.test(r.text) && /不算完成/.test(r.text));

r = E.describeWriteState([
  { id: '1', state: 'ok', path: 'C:/tmp/a.md', exists: false },
], 'C:/tmp', {});
ok('ok 回执但磁盘没确认 → 不列 verified', r.state === 'partial' && r.verified.length === 0, JSON.stringify(r));

r = E.describeWriteState([
  { id: '1', state: 'ok', path: 'C:/tmp/a.md', exists: true },
  { id: '2', state: 'pending' },
], 'C:/tmp', {});
ok('已确认写入 + 另有未回执 → uncertain 但说明已成功那个', r.state === 'uncertain' && r.ok === 1 && r.uncertain === 1 && /另有 1 个写回执已成功/.test(r.text) && /a\.md/.test(r.text), JSON.stringify(r));

r = E.describeWriteState([{ id: '1', state: 'failed' }], 'C:/tmp', {});
ok('只有 failed → none（写调用失败）', r.state === 'none' && /失败\/被取消/.test(r.text) && /没有文件写入成功/.test(r.text), JSON.stringify(r));

r = E.describeWriteState([
  { id: '1', state: 'ok', path: 'C:/tmp/a.md', exists: true },
], 'C:/tmp', { allDone: true });
ok('正常结束全 ok → all_ok', r.state === 'all_ok' && r.verified.length === 1, JSON.stringify(r));

console.log('== describeFailure ==');
let f;
f = E.describeFailure({ code: 5, signal: null, stage: 'prepare' }, 'dsh 引擎没起来');
ok('prepare + exit5 → 启动阶段 + exit code=5', f.stage === 'prepare' && f.stageCN === '启动阶段' && /启动阶段/.test(f.text) && /exit code=5/.test(f.text), JSON.stringify(f));

f = E.describeFailure({ code: 5, signal: null, stage: 'turn' }, 'dshClient: 服务器进程退出 code=5 signal=null');
ok('turn 进程退出 → 执行阶段 + 进程退出 + code', f.stageCN === '执行阶段' && /服务器进程退出 exit code=5/.test(f.text), JSON.stringify(f));

f = E.describeFailure({ code: null, stage: 'turn' }, 'dshClient: 工具调用超时（已发出写请求但没拿到回执）');
ok('turn 超时 → 工具调用超时（写入结果丢失）', /工具调用超时（写入结果丢失）/.test(f.text) && /执行阶段/.test(f.text), JSON.stringify(f));

f = E.describeFailure(null, '');
ok('空诊断不崩', !!f.text && f.stage === 'turn', JSON.stringify(f));

console.log('== isWriteToolTitle ==');
const W = ['write_file', 'WriteFile', 'edit', 'create_file', 'new_file', 'apply_patch', 'save_document', '写入文件', '创建 报告.md', '修改文档', '导出结果', 'write'];
const NW = ['read_file', 'search_context', 'acp_status', 'list_dir', 'bash', 'run_command', 'think', 'todo_write'];
W.forEach((t) => ok('写工具: ' + t, E.isWriteToolTitle(t)));
NW.forEach((t) => ok('非写工具: ' + t, !E.isWriteToolTitle(t)));

console.log('== recordDshHealth 文件落盘 ==');
const fs = require('fs'), os = require('os');
const tmpCfg = path.join(os.tmpdir(), 'n49b_health_test_' + Date.now());
fs.mkdirSync(tmpCfg, { recursive: true });
E.recordDshHealth({ userDataDir: tmpCfg }, { engine: 'dsh', event: 'degrade_fallback', code: 5, stage: 'prepare', sessionKey: 'k1', reason: 'sim_exit5', action: 'fallback_legacy' });
const hf = path.join(tmpCfg, 'dsh-health.jsonl');
ok('dsh-health.jsonl 已写', fs.existsSync(hf));
const line = fs.existsSync(hf) ? JSON.parse(fs.readFileSync(hf, 'utf8').trim().split('\n').pop()) : {};
ok('health 行含 ts/code/stage/sessionKey/action', !!line.ts && line.code === 5 && line.stage === 'prepare' && line.sessionKey === 'k1' && line.action === 'fallback_legacy', JSON.stringify(line));
try { fs.rmSync(tmpCfg, { recursive: true, force: true }); } catch { }

console.log('== hintPathFromUp ==');
ok('rawInput.path 优先', E.hintPathFromUp({ rawInput: { path: 'C:/ws/2026-12-17-x/复盘.md' } }) === 'C:/ws/2026-12-17-x/复盘.md');
ok('rawInput.file_path', /周报\.md$/.test(E.hintPathFromUp({ rawInput: { file_path: '周报.md' } })));
ok('rawInput 嵌套', /a\.docx$/.test(E.hintPathFromUp({ rawInput: { args: { target_file: 'dir/a.docx' } } })));
ok('rawOutput 兜底', /b\.md$/.test(E.hintPathFromUp({ rawOutput: { saved: 'b.md' } })));
ok('content 文本兜底', /c\.md$/.test(E.hintPathFromUp({ content: [{ type: 'content', content: { type: 'text', text: '已写入 c.md 完成' } }] })));
ok('非文件字符串不误取', E.hintPathFromUp({ rawInput: { text: '请帮我写一份周报' } }) === '');

console.log('== dshClient.getLastExitInfo ==');
const C = require(path.join(SRC, 'dshClient.js'));
ok('getLastExitInfo 导出且为函数/null', typeof C.getLastExitInfo === 'function' && (C.getLastExitInfo() === null || typeof C.getLastExitInfo() === 'object'));

console.log('\nRESULT pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);
