'use strict';
/**
 * 跑 tests/ 下全部 *.test.js，汇总断言数。
 * 用法：node tests/run_all.js
 * 退出码：0 全绿；1 有失败。
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const dir = __dirname;
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.test.js')).sort();

let totalPass = 0;
let totalFail = 0;
const bad = [];
const t0 = Date.now();

for (const f of files) {
  const r = spawnSync(process.execPath, [path.join(dir, f)], {
    encoding: 'utf8',
    timeout: 300000,
    maxBuffer: 64 * 1024 * 1024,
  });
  const out = String(r.stdout || '') + String(r.stderr || '');
  // 各测试的汇总行形如 "RESULT pass=96 fail=0" / "结果：pass=56 fail=0" / "TOTAL pass=19 fail=0"
  const mp = [...out.matchAll(/pass\s*=\s*(\d+)/g)];
  const mf = [...out.matchAll(/fail\s*=\s*(\d+)/g)];
  const p = mp.length ? Number(mp[mp.length - 1][1]) : 0;
  const fl = mf.length ? Number(mf[mf.length - 1][1]) : (r.status === 0 ? 0 : 1);
  totalPass += p;
  totalFail += fl;
  if (fl !== 0 || r.status !== 0) bad.push(f + '  (pass=' + p + ' fail=' + fl + ')');
  console.log((fl || r.status ? '✗ ' : '✓ ') + f.padEnd(36) + p + ' pass / ' + fl + ' fail');
}

console.log('─'.repeat(60));
console.log(files.length + ' files · ' + totalPass + ' pass · ' + totalFail + ' fail · ' + ((Date.now() - t0) / 1000).toFixed(1) + 's');
if (bad.length) { console.log('FAILED: ' + bad.join('; ')); process.exit(1); }
