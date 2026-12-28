// _n54_memory_scope.test.js —— new54 记忆按账号独立（中文名账号塌桶修复）+ 与产物目录同段
// 用法：node tests/n54_memory_scope.test.js
// 纪律：写盘只到 os.tmpdir() 下的临时目录，跑完删除；不碰真实 userData。
const fs = require('fs');
const os = require('os');
const path = require('path');
const SRC = path.join(__dirname, '..', 'src', 'main');
const M = require(path.join(SRC, 'memoryStore.js'));
const S = require(path.join(SRC, 'memorySummary.js'));
const A = require(path.join(SRC, 'accountScope.js'));
let pass = 0, fail = 0;
function ok(id, name, cond, extra) {
  if (cond) { pass++; console.log('PASS ' + id + ' ' + name); }
  else { fail++; console.log('FAIL ' + id + ' ' + name + (extra !== undefined ? ' | ' + String(extra).slice(0, 260) : '')); }
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'douya_n54_'));

/* ===== ① 段名：可判别、可穿越防护、空 owner 拒绝 ===== */
ok('S1', '空 owner → 空串（未登录不读不写，不回落公共档案）', M.safeOwnerSegment('') === '' && M.safeOwnerSegment(null) === '' && M.safeOwnerSegment('   ') === '');
const segPan = M.safeOwnerSegment('潘一琪');
const segLi = M.safeOwnerSegment('李四');
const segWang = M.safeOwnerSegment('王五');
ok('S2', '两个中文名账号 → 不同段（不再塌进同一个 owner 桶）', segPan !== segLi && segPan !== segWang && segLi !== segWang, segPan + ' / ' + segLi + ' / ' + segWang);
ok('S3', '「潘一琪」与「潘一琪2」也必须不同段', M.safeOwnerSegment('潘一琪') !== M.safeOwnerSegment('潘一琪2'));
ok('S4', '同一账号稳定同段（重复调用结果一致）', M.safeOwnerSegment('潘一琪') === segPan && M.safeOwnerSegment('潘一琪') === segPan);
ok('S5', '段名是单个安全路径段：不含路径分隔符、不是 . / ..、恒以 -<8位hash> 结尾', ['潘一琪', '李四', '..', '.', '../../etc/x', 'a/b\\c', 'a/../b'].every((n) => {
  const g = M.safeOwnerSegment(n);
  return !!g && !/[\\/]/.test(g) && g !== '.' && g !== '..' && /-[0-9a-f]{8}$/.test(g);
}), ['..', '../../etc/x', 'a/../b'].map((n) => n + '→' + M.safeOwnerSegment(n)).join(' '));
ok('S6', '任何账号都不再得到旧字面量 owner（旧共享桶不会被新账号命中）', ['潘一琪', '李四', 'owner', '王五'].every((n) => M.safeOwnerSegment(n) !== 'owner'), ['潘一琪', '李四', 'owner'].map((n) => n + '→' + M.safeOwnerSegment(n)).join(' '));
ok('S7', '与产物目录 accountScope.accountSegment 同段（同账号的产物与记忆同段，不双轨）',
  ['潘一琪', '李四', 'panyiqi', 'pan@x.com'].every((n) => M.safeOwnerSegment(n) === A.accountSegment(n)),
  ['潘一琪', 'panyiqi'].map((n) => M.safeOwnerSegment(n) + ' vs ' + A.accountSegment(n)).join(' | '));

/* ===== ② 目录解析 ===== */
ok('D1', 'resolveOwnerDir 空 owner → 空串', M.resolveOwnerDir('') === '');
ok('D2', '两个账号的档案目录不是同一个目录',
  M.resolveOwnerDir('潘一琪', { dataDir: TMP }) !== M.resolveOwnerDir('李四', { dataDir: TMP }));

/* ===== ③ 真实写读：A 写的记忆，B 读不到 ===== */
const wA = M.updateLayer({
  owner: '潘一琪', layer: 'identity', dataDir: TMP, now: Date.now(),
  mutate: (arr) => arr.concat([{ key: 'user.name', value: '潘一琪', source: 'explicit_user', confidence: 0.98, status: 'active' }]),
});
ok('I1', 'A 账号写入 identity 成功', wA.ok === true && wA.after >= 1, JSON.stringify(wA));
const readA = M.readAllLayers('潘一琪', { dataDir: TMP });
const readB = M.readAllLayers('李四', { dataDir: TMP });
ok('I2', 'A 自己能读到 user.name=潘一琪', readA.total >= 1 && readA.layers.identity.some((e) => e.key === 'user.name' && e.value === '潘一琪'));
ok('I3', 'B 账号（同为中文名）读不到 A 的记忆（total=0）', readB.total === 0, JSON.stringify({ total: readB.total, identity: readB.layers.identity.length }));

/* ===== ④ 注入层：A 的摘要进 A，不进 B ===== */
const sumA = S.buildMemorySummary('潘一琪', { dataDir: TMP });
const sumB = S.buildMemorySummary('李四', { dataDir: TMP });
ok('J1', 'A 的注入摘要含「潘一琪」', sumA.injected === true && /潘一琪/.test(sumA.text), sumA.reason || sumA.text.slice(0, 80));
ok('J2', 'B 的注入摘要为空（不把 A 的记忆当 B 的事实）', sumB.injected === false && !/潘一琪/.test(sumB.text || ''), JSON.stringify({ injected: sumB.injected, reason: sumB.reason }));

/* ===== ⑤ 旧共享桶 owner/ 不会被任何账号命中 ===== */
const legacy = path.join(TMP, 'memory', 'owner', 'identity.json');
fs.mkdirSync(path.dirname(legacy), { recursive: true });
fs.writeFileSync(legacy, JSON.stringify([{ key: 'user.name', value: '旧桶残留', source: 'explicit_user', confidence: 0.5, status: 'active' }]), 'utf8');
const readPanAfter = M.readAllLayers('潘一琪', { dataDir: TMP });
ok('L1', '旧 memory/owner/ 里的残留不会被新账号读到（不猜归属、不串号）', readPanAfter.layers.identity.every((e) => e.value !== '旧桶残留'), JSON.stringify(readPanAfter.layers.identity.map((e) => e.value)));

try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignore */ }
console.log('RESULT pass=' + pass + ' fail=' + fail);
