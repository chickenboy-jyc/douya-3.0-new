// playbook-content：内容创作攻略（只读共享数据，不调模型）
const data = require('../_playbook/data.json');

function j(v){ return String(v == null ? '' : v).trim(); }
function line(s){ return String(s || '').replace(/\r/g, '').trim(); }

const CAP_USAGE = '用法：先用「身份」+「文体」定位，然后按豆芽 2b 协议：先推演→给方案→问一个真问题→再动手写文件。不要把本清单原样贴给用户。';
const COMPLIANCE = [
  '【牙科内容合规底线（写任何对外的内容都要守）】',
  '1. 不承诺疗效 / 治愈率 / 成功率；不写「根治」「永不复发」「无痛」「零风险」「最安全」「第一」「最好」「国家级」等绝对化用语。',
  '2. 价格、参数、认证、临床数据在用户资料里没有的，一律写「待补充」，严禁编造数字。',
  '3. 不用患者术前术后对比、患者证言充当疗效证明（资料里已给合规依据的除外）。',
  '4. 平台规则：小红书标题口语化、短段；抖音/视频号写口播稿并标镜头/画面提示；公众号长文用小标题分段；朋友圈 ≤120 字、一个场景一件事。',
  '5. 不写站外私下交易 / 诱导加微信这类平台禁止的引流话术。',
].join('\n');

function roleBlock(k){
  const r = data.roles[k];
  if (!r) return '';
  const out = ['## 身份：' + r.label + '（' + k + '）', r.desc || '', '核心业务：' + (r.coreBusiness || []).join(' · '), '', '### 经营目标 → 内容任务'];
  for (const g of (r.goals || [])) {
    const tasks = (r.tasks || {})[g.id] || [];
    out.push('• ' + g.label + '（' + g.id + '）');
    for (const t of tasks) out.push('  - ' + t.title + '  [' + t.capability + ']');
  }
  return out.join('\n');
}
function capBlock(id){
  const c = data.capabilities.find((x) => x.id === id);
  if (!c) return '';
  const key = data.mapping[id];
  const t = key && data.texts[key] ? data.texts[key] : '';
  return ['## 文体：' + c.name + '（' + id + '）', c.description || '', '产出物类型：' + (c.assetType || '-'), t ? ('写作指令原文：' + t.trim()) : ''].filter(Boolean).join('\n');
}

module.exports.run = async (params) => {
  const role = j(params && params.role).toLowerCase();
  const cap = j(params && params.capability).toLowerCase();
  const out = ['# 内容创作 playbook（来自豆芽「内容创作」模块）', CAP_USAGE, ''];

  if (!role) {
    out.push('## 一、身份清单（5 类）');
    for (const k of Object.keys(data.roles)) out.push('- ' + data.roles[k].label + '（' + k + '）：' + (data.roles[k].desc || ''));
    out.push('');
  }
  if (!cap && !role) {
    out.push('## 二、文体清单（18 种）');
    for (const c of data.capabilities) out.push('- ' + c.id + ' ' + c.name + '：' + (c.description || ''));
    out.push('');
    out.push('提示：把 role 或 capability 再调一次（如 {role:"clinic",capability:"content"}）可以拿到该身份的完整任务清单和该文体的写作指令原文。');
  }
  if (role) { const b = roleBlock(role); out.push(b || ('未找到身份 ' + role)); out.push(''); }
  if (cap) { const b = capBlock(cap); out.push(b || ('未找到文体 ' + cap)); out.push(''); }
  out.push(COMPLIANCE);
  return out.join('\n');
};
