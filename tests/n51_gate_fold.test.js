// _n51 ① 门禁展示改版 · 静态+函数单测（不跑模型）
const fs = require('fs');
const path = require('path');
const SRC = path.join(__dirname, '..', 'src', 'main');
const REN = path.join(__dirname, '..', 'dist', 'renderer', 'assets');
const qg = require(path.join(SRC, 'qualityGate.js'));
const engSrc = fs.readFileSync(path.join(SRC, 'agentEngineDsh.js'), 'utf8');
const patSrc = fs.readFileSync(path.join(REN, 'dsb-patch.js'), 'utf8');
const cssSrc = fs.readFileSync(path.join(REN, 'dsb-patch.css'), 'utf8');
let pass = 0, fail = 0;
function ok(id, name, cond, extra) {
  if (cond) { pass++; console.log('PASS ' + id + ' ' + name); }
  else { fail++; console.log('FAIL ' + id + ' ' + name + (extra ? ' | ' + String(extra).slice(0, 200) : '')); }
}
// 1) gateLabel 口径：交付门禁未通过 · N 类问题
const lab = qg.gateLabel({ blocking: 4, blockingCodes: ['L2_INCOMPLETE', 'L4_FORMAT_CHECKBOX'] });
ok('F1', 'gateLabel = 交付门禁未通过 · N 类问题', lab === '交付门禁未通过 · 4 类问题', lab);
ok('F2', 'gateLabel 无阻断时返回空串', qg.gateLabel({ blocking: 0, blockingCodes: [] }) === '');
// 2) formatGateBlock / formatGatePending 原样保留（证据不丢）
const fakeRes = { level: 'full', blocking: 1, blockingCodes: ['L2_INCOMPLETE'], advisoryCodes: [], items: [{ severity: 'blocking', layer: 'L2', code: 'L2_INCOMPLETE', file: 'a.md', line: 12, msg: '未完成标记', evidence: '- [ ] 待办' }] };
const blk = qg.formatGateBlock(fakeRes);
ok('F3', 'formatGateBlock 仍是完整只读裁判块（含文件+行号+code+证据）', /【交付门禁（未通过 · 只读裁判）】/.test(blk) && /《a\.md》第 12 行/.test(blk) && /L2_INCOMPLETE/.test(blk) && /门禁只读/.test(blk));
ok('F4', 'formatGatePending 仍可独立调用（等待确认 list）', typeof qg.formatGatePending === 'function');
// 3) 引擎：门禁块不再 delta.content 进正文；改 notice 折叠标记
ok("F5", "引擎把门禁块从正文挪走（formatGateBlock 后不再 send delta.content；仅剩交付验收块用 delta）", !/const blk = qg\.formatGateBlock[\s\S]{0,240}delta: \{ content: blk \}/.test(engSrc) && /gateFoldParts\.push\(\{ kind: 'gate', text: blk \}\)/.test(engSrc));
ok('F6', '引擎有 GATE_FOLD_MARK 且拼 parts JSON', /GATE_FOLD_MARK/.test(engSrc) && /parts: gateFoldParts/.test(engSrc));
ok('F7', '引擎旧提示语「已附在正文末尾」已删除', !/已附在正文末尾/.test(engSrc) && !/已逐条列在正文末尾/.test(engSrc));
ok('F8', '提示词 2i 已改为不重复抄写门禁报告', /不要在回复正文里重复抄写门禁报告/.test(engSrc));
// 4) 渲染层：标记一致 + 折叠函数存在 + CSS 存在
ok("F9", "主进程与渲染层折叠标记一致（同一转义字面量）", engSrc.indexOf("\\u27e8DSB_GATE_FOLD\\u27e9") >= 0 && patSrc.indexOf("\\u27e8DSB_GATE_FOLD\\u27e9") >= 0);
ok('F10', 'dsb-patch 有 foldGateNotices 并在 schedule 调用', /function foldGateNotices\(\)/.test(patSrc) && /foldGateNotices\(\);/.test(patSrc));
ok('F11', '折叠后标题为「交付门禁未通过 · N 类问题 · 待确认 M 处」', /交付门禁未通过 · " \+ blocking \+ " 类问题/.test(patSrc) && /待确认 " \+ pending \+ " 处/.test(patSrc));
ok('F12', 'CSS 有 .dsb-fold 样式', /\.dsb-fold \{/.test(cssSrc) && /\.dsb-fold-pre \{/.test(cssSrc));
console.log('RESULT pass=' + pass + ' fail=' + fail);
