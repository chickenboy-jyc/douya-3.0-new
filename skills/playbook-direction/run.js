// playbook-direction：经营方案攻略（只读共享数据，不调模型）
// new51b ④（需求方 2026-12-18）：开案前先确认 6 项需求（地点 / 人群 / 预算 / 场地条件 / 目标 / 时间），
//   信息不足不要直接出完整活动方案；只是聊创意可先聊。改后副本：douya-dsb-patch/skills/playbook-direction/run.js
const data = require('../_playbook/data.json');

function j(v){ return String(v == null ? '' : v).trim(); }
function line(s){ return String(s || '').replace(/\r/g, '').trim(); }

const EK = data.ek || {};
const TL = data.templateLabels || {};
function goalBlock(role, goal){
  const pp = (data.pp || {})[role];
  if (!pp) {
    const r = data.roles[role];
    if (!r) return '';
    return ['## ' + r.label + '（' + role + '）', '该身份暂无独立的经营方案目标库；可用目标见：「' + (r.goals || []).map((g) => g.label).join('、') + '」。'].join('\n');
  }
  const keys = Object.keys(pp).filter((k) => !goal || k === goal);
  const lines = ['## ' + ((data.roles[role] && data.roles[role].label) || role) + '（' + role + '）'];
  for (const k of keys) {
    const g = pp[k];
    lines.push('### ' + g.label + '（' + k + '）');
    lines.push('目标：' + (g.desc || ''));
    lines.push('核心 KPI：' + (g.primaryKpi || '-') + '｜默认形式：' + (g.defaultForm || '-'));
    lines.push('推荐活动形式：' + (g.templates || []).map(function (t) { var lab = (TL && TL[t]) || ''; return lab ? (t + '（' + lab + '）') : t; }).join('、'));
    if (g.pitfall) lines.push('最容易犯的错：' + g.pitfall);
    lines.push('');
  }
  if (!keys.length) lines.push('（没有找到目标 ' + goal + '，可选：' + Object.keys(pp).map((k) => pp[k].label + '(' + k + ')').join('、') + '）');
  return lines.join('\n');
}

// new51b ④ 开案前置需求（6 项）
const PRECHECK = [
  '## 开案前必须先确认的 6 项（缺什么就先问，不要替用户猜着出完整方案）',
  '1. 活动地点：哪个城市 / 哪个场馆；线上还是线下？',
  '2. 用户人群：面向医生、诊所需求方、采购人员，还是经销商？',
  '3. 活动预算：总预算多少；各部分预算有没有上限？',
  '4. 场地条件（展馆 / 展位里面有什么）：面积、展台、大屏、舞台、灯光、音响、电源、网络、已有物料与设施——已有的不重复采购，没有的预算和搭建方式完全不同。',
  '5. 活动目标：品牌曝光、客户引流、现场成交，还是产品发布？',
  '6. 活动时间：日期、持续几天、准备周期多长？',
  '怎么用：缺 ≥1 项时，把缺的合成一条清单一次问完（每项给默认值/推荐），并问「先按默认出初稿，还是等你补齐」；用户说「你看着办」→ 按默认假设直接做，并在方案开头写明「以下按假设：…」。',
  '例外：用户只是想聊创意、要几个点子（没说要方案 / 要执行）→ 先聊，不必问齐；一旦要出方案或执行清单，必须过这一关。',
].join('\n');

module.exports.run = async (params) => {
  const role = j(params && params.role).toLowerCase();
  const goal = j(params && params.goal);
  const out = ['# 经营方案 playbook（来自豆芽「经营方案」模块）', ''];
  out.push(PRECHECK, '');
  const rolesWith = Object.keys(data.pp || {});
  if (!role) {
    out.push('可选身份（有目标库的）：' + rolesWith.join(' / '), '');
    for (const r of rolesWith) out.push(goalBlock(r, ''));
  } else {
    out.push(goalBlock(role, goal));
  }
  out.push('## 活动形式框架（策划必须按「现场可落地」的颗粒度写）');
  out.push('线下：' + (Array.isArray(EK.offline) ? EK.offline.join(' ') : String(EK.offline || '')));
  out.push('');
  out.push('线上：' + (Array.isArray(EK.online) ? EK.online.join(' ') : String(EK.online || '')));
  out.push('');
  out.push('用法：先确认上面 6 项（或写明默认假设）→ 定目标（goal）→ 选 1 个活动形式 → 用上面的框架写全案；交付前自查「最容易犯的错」那条有没有踩。');
  return out.join('\n');
};
