// _n62_md_table_layout.test.js —— new62 · Markdown 交付不许出宽表让用户左右拖（2026-12-29 老板批准并入 3.0.9）
// 用法：node tests/n62_md_table_layout.test.js
// 纪律：判据先冻结（本文件先写、先跑红，再改代码）；不改旧断言。
//   背景：一份竞品对比调研 md：8 张 4~5 列宽表、单元格 200~350 字 + 长链接，
//   任何 markdown 查看器都撑出横向滚动条。内容没问题，版式必须规则化 —— 协议 3c。
const fs = require('fs');
const path = require('path');
const Module = require('module');

let pass = 0, fail = 0;
function ok(id, name, cond, extra) {
  if (cond) { pass++; console.log('PASS ' + id + ' ' + name); }
  else { fail++; console.log('FAIL ' + id + ' ' + name + (extra !== undefined ? ' | ' + String(extra).slice(0, 300) : '')); }
}

const SRC = path.join(__dirname, '..', 'src', 'main');
const enPath = path.join(SRC, 'agentEngineDsh.js');
const enSrc = fs.readFileSync(enPath, 'utf8');

/* ===== S · 静态（源码形状） ===== */
{
  ok('S1', '协议有 3c 条目：Markdown 报告排版（别让用户左右拖）',
    enSrc.indexOf('3c. 【Markdown 报告排版') >= 0 && enSrc.indexOf('不许要横向滚动') >= 0);
  ok('S2', '3c 在 3b 之后、4.（保存位置）之前（协议正文顺序）',
    (function () {
      const a = enSrc.indexOf('3b. 【正文只用中文');
      const b = enSrc.indexOf('3c. 【Markdown 报告排版');
      const c = enSrc.indexOf('4. 【保存位置】');
      return a > 0 && b > a && c > b;
    })());
  ok('S3', '3c 写清硬约束：表格最多 3 列 / 单元格 >40 字不许进表格', enSrc.indexOf('表格最多 3 列') >= 0 && enSrc.indexOf('超过约 40 字') >= 0);
  ok('S4', '3c 给出替代形态：逐条卡片式（### 小标题 + 要点）且点名 4~5 列总表', enSrc.indexOf('逐条卡片式') >= 0 && enSrc.indexOf('4~5 列') >= 0);
  ok('S5', '3c 禁止单元格放长 URL + 交付前自查「不用左右拖动」', enSrc.indexOf('单元格里不放长 URL') >= 0 && enSrc.indexOf('不用左右拖动') >= 0);
  ok('S6', '3c 留了合法例外：纯数字短表（不是一刀切禁表）', enSrc.indexOf('纯数字短表不受此限') >= 0);
  ok('S7', '3c 是独立一行协议条目（数组元素以 \'3c. 开头），不是塞进 3b 里',
    /^\s*'3c\. 【Markdown 报告排版/m.test(enSrc.replace(/\r\n/g, '\n')));
}

/* ===== A · 行为（假 electron 加载引擎，看 withProtocol 真带出来） ===== */
let E = null;
try {
  const orig = Module._load;
  Module._load = function (req) {
    if (req === 'electron') return { app: { getPath: () => 'C:/tmp', getVersion: () => '31' }, ipcMain: { handle() {}, on() {} }, BrowserWindow: function () {}, dialog: {}, shell: {}, safeStorage: { isEncryptionAvailable: () => false } };
    return orig.apply(this, arguments);
  };
  E = require(enPath);
  Module._load = orig;
} catch (e) { console.log('engine require failed: ' + (e && e.message)); }

if (E && typeof E.withProtocol === 'function') {
  const proto = String(E.withProtocol('帮我做个竞品调研'));
  ok('A1', 'withProtocol 真带出 3c（宽表禁令 + 卡片式 + 自查）',
    proto.indexOf('3c. 【Markdown 报告排版') >= 0 && proto.indexOf('逐条卡片式') >= 0 && proto.indexOf('不用左右拖动') >= 0);
  ok('A2', '带出 3c 的同时 2n/3b 仍在（没被覆盖）',
    proto.indexOf('2n. 【没验证的不当主交付') >= 0 && proto.indexOf('3b. 【正文只用中文') >= 0);
  ok('A3', '用户请求原文仍接在协议后面', proto.trim().endsWith('帮我做个竞品调研'));
  ok('A4', '3c 只有一条（没重复注入）', (proto.match(/3c\. 【Markdown 报告排版/g) || []).length === 1);
} else {
  ['A1', 'A2', 'A3', 'A4'].forEach((id) => ok(id, '引擎未加载到 withProtocol', false));
}

console.log('pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);
