/**
 * app.asar 的 SHA256 —— 给授权服务做「这个安装包是不是官方构建」的比对。
 *
 * 为什么需要它（2026-11-13 需求方确认「没证书也要做防改」）：
 *   · Electron 的 asar 只是打包，不是加密；Fuses 能挡一部分改包，但在 Windows 上
 *     electron-builder 24.13 没有写入 asar 完整性数据，EnableEmbeddedAsarIntegrityValidation
 *     打不开（详见 scripts/build/fuses.mjs 头注）。
 *   · 所以再加一道**服务端**比对：客户端每次激活 / 续期都把 app.asar 的 SHA256
 *     一起发过去，服务端配置了允许哈希表时，不匹配就拒绝授权。
 *     客户端仍可被改，但改了之后拿不到服务端授权，这一层不依赖客户端自觉。
 *
 * 只读 resources/app.asar。开发模式（`electron .`）没有 app.asar ⇒ 返回空串；
 * 服务端在未配置允许表时接受空串，配置了允许表时明确拒绝空串（不是静默放行）。
 *
 * 读盘是同步的：只在激活 / 续期时调用一次并缓存，90MB 在本机约几十到几百毫秒，
 * 不放在启动路径上（授权校验本身在窗口建好之后才跑）。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let cached = null;

/**
 * @returns {string} 64 位小写 hex；读不到 / 出错返回 ''
 */
function computeAppAsarHash() {
  if (cached !== null) return cached;
  cached = '';
  try {
    const resources = process.resourcesPath ? String(process.resourcesPath) : '';
    if (!resources) return cached;
    const p = path.join(resources, 'app.asar');
    if (!fs.existsSync(p)) return cached;
    const h = crypto.createHash('sha256');
    const fd = fs.openSync(p, 'r');
    try {
      const buf = Buffer.alloc(4 * 1024 * 1024);
      let pos = 0;
      let n = 0;
      while ((n = fs.readSync(fd, buf, 0, buf.length, pos)) > 0) {
        h.update(buf.subarray(0, n));
        pos += n;
      }
    } finally {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
    cached = h.digest('hex');
  } catch {
    cached = '';
  }
  return cached;
}

/** 仅测试用：清缓存。 */
function resetAppAsarHashCache() {
  cached = null;
}

module.exports = { computeAppAsarHash, resetAppAsarHashCache };
