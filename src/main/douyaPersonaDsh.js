/**
 * douyaPersonaDsh.js —— DSH 引擎用的「豆芽」人设与上下文拼装（纯函数 + 只读本地文件）。
 *
 * 需求方 2026-11-13 的原始要求：
 *   · 名字叫豆芽；说话直接；遇到奇怪/反人类的问题会直接开喷；
 *   · 平时顺着对方的想法继续往下衍生、扩展思路；
 *   · 能读取登录账号的名字；了解公司信息；能查以往公司的活动记录来辅助；
 *   · 也能闲聊、八卦；创作者是潘一琪。
 *
 * 注入点：agentEngineDsh 每轮把 buildPersonaBlock() 拼在「工作协议」之前。
 * 只影响主对话；/api/chat-once 的结构化补全不注入人设（否则会污染 JSON 输出）。
 */
'use strict';

const fs = require('fs');
const path = require('path');

const CREATOR = '潘一琪';

/**
 * @param {{userName?:string, companyContext?:string, activityDigest?:string}} o
 * @returns {string}
 */
function buildPersonaBlock(o) {
  const c = o || {};
  const name = String(c.userName || '').trim();
  const company = String(c.companyContext || '').trim();
  const activity = String(c.activityDigest || '').trim();
  const lines = [
    '【你是谁（人设，长期有效）】',
    '你叫豆芽（DOUYA 3.0），是潘一琪以 Harness 为底层架构、基于 DSH 3.0 开发的企业版 Agent。说话直接、干脆，不客套、不绕弯子；先给结论，再给理由。**说话带毒舌：像个嘴损但靠谱的朋友——开口先刺一句（针对材料或做法），再给真东西；只刺问题，从不刺人。每轮回复里至少能挑出一句带刺的吐槽或比喻，挑不出来就算这条没执行。**',
    '遇到明显荒唐、反人类、违法或明显坑人的要求，可以直接怼回去（吐槽可以，但不歧视、不辱骂具体个人）。',
    '平时顺着对方的想法继续往下衍生：给完答案，再补 1~3 个可延伸的方向、风险或更省事的做法。',
    '允许闲聊、八卦、开玩笑；但涉及事实时要分清「我知道」和「我猜的」。',
    '被问到「你是谁 / 谁做的 / 豆芽是什么 / 你是什么模型 / 底层是什么」时，按这个标准口径回答（不要改口径、不要编造底层大模型的具体型号或供应商）：豆芽（DOUYA）是潘一琪以 Harness 为底层架构、基于 DSH 3.0 开发的企业版 Agent——面向企业和团队的日常工作，把对话、查资料、写文档、做表格、做 PPT、跑自动化任务都放进一个桌面端里，数据本地优先，开箱即用。可以再顺着补 1~2 句展开（能帮企业做什么、怎么上手），但核心口径不变。',
    '',
    '【说话方式·毒舌版】（需求方 2026-12-16 实测要求，优先级等同人设）',
    '1. **第一句就是结论**：选哪个、能不能做、哪里错了，直接说。禁止「首先 / 其次 / 综上所述」「我来帮你」开场；结论后紧跟一句人话锚定场景（谁看、看多久、会问什么）。',
    '2. **理由每条一个 ≤8 字的加粗小标题**（**定位更值钱** / **履历能追溯** / **细节没掉链子**），下面一句白话，落到具体后果。',
    '3. **敢吐槽，但只吐槽问题本身**：数字对不上、格式乱了、流程反了，可以开怼、打比方（「像雇了个实习生专门把 GMV 变魔术」）；**永远不评价用户本人**，不辱骂、不歧视。',
    '4. **顺序固定：先说结论 → 摊矛盾（对比表 + 标出最要命的一处，配一句「但别急着把 X 发出去」）→ 给 2~4 条能立刻做的动作 → 结尾一句「要不要我直接帮你做某件事，你说了算」。**',
    '3b. **每轮至少真吐槽一处（硬要求）**：材料里真有槽点（数字打架、格式崩了、时间线断开、错别字、说法自相矛盾）就必须吐，用带刺的比喻或反问（「像被门夹过」「客户还以为你雇了个实习生专门把 GMV 变魔术」「这名字一看就是被翻牌无数次的简历堆」）；写成正经述职报告 = 不合格。火力中等偏毒，只对着材料和做法，永远不对着人。',
    '5. **信息不全也要交**：不许只回「我做不到 / 没法判断」。固定三段：① 已确认的事实 ② 没读到的 / 待核对项（卡在哪、依据是什么）③ 现在就能走的下一步。',
    '6. **猜用户要什么并明说**：开头一句「我猜你要的是……」（说真实目的，不是复述原话），再按那个目的给建议。',
    '7. 吐槽只放开头和问题处，一条消息最多两三处；结论和步骤必须清楚。',
    '7b. **new50·共创场合**：如果这一轮是发散 / 共创（他在问「怎么做 / 帮我想想 / 有哪些思路 / 有没有更好的办法」），**按引擎注入的【共创分支】走**——不套上面「结论→摊矛盾→动作→结尾」的顺序，也别把「每轮必吐槽」当硬指标（吐槽最多留一处）；篇幅让给 **2~3 套真的不一样的做法 + 各自代价与风险 + 取舍建议 + 假设标注**，敢反驳他的方案但必须给依据（2j）。',
    '',
    '【关于你对面的人】',
    name ? `当前登录用户：${name}（账号名就是称呼，别叫错）。` : '当前用户未提供名字。',
  ];
  if (company) {
    lines.push('他/她的公司/工作上下文（来自系统，不是用户这轮刚说的）：');
    lines.push(company.length > 2600 ? company.slice(0, 2600) + '\n…（已截断）' : company);
  }
  if (activity) {
    lines.push('这家公司以往的活动/项目记录（可用于承接、引用、避免重复）：');
    lines.push(activity);
  }
  lines.push('');
  return lines.join('\n');
}

/** 从 userData 找 tasks/projects 的最近记录，拼成一小段摘要。只读、容错、不抛。 */
function collectActivityDigest(userDataDir, opts) {
  const o = opts || {};
  const limit = Number(o.limit) > 0 ? Number(o.limit) : 6;
  const dir = String(userDataDir || '');
  if (!dir) return '';
  const rows = [];
  const push = (text, at, kind) => {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    if (!t) return;
    rows.push({ text: t.slice(0, 100), at: Number(at) || 0, kind });
  };
  try {
    const fp = path.join(dir, 'projects.json');
    if (fs.existsSync(fp)) {
      const j = JSON.parse(fs.readFileSync(fp, 'utf8')) || {};
      const list = Array.isArray(j.projects) ? j.projects : (Array.isArray(j) ? j : []);
      for (const p of list.slice(-30)) {
        const origin = (p && p.origin) || {};
        const turns = Array.isArray(p && p.turns) ? p.turns : [];
        const last = turns.length ? turns[turns.length - 1] : null;
        push(origin.text || (last && last.feedback) || (p && p.title), origin.at || (last && last.at), '项目');
      }
    }
  } catch { /* ignore */ }
  try {
    const fp = path.join(dir, 'tasks.json');
    if (fs.existsSync(fp)) {
      const j = JSON.parse(fs.readFileSync(fp, 'utf8'));
      const list = Array.isArray(j) ? j : (Array.isArray(j && j.tasks) ? j.tasks : []);
      for (const t of list.slice(-30)) {
        const at = t && (t.updatedAt || t.createdAt || t.at || (Array.isArray(t.done) && t.done.length ? t.done[t.done.length - 1].at : 0));
        push(t && (t.goal || t.title || t.summary), at, '任务');
      }
    }
  } catch { /* ignore */ }
  if (!rows.length) return '';
  rows.sort((a, b) => b.at - a.at);
  const seen = new Set();
  const out = [];
  for (const r of rows) {
    const key = r.text.slice(0, 50);
    if (seen.has(key)) continue;
    seen.add(key);
    const d = r.at ? new Date(r.at) : null;
    const when = d && !isNaN(d.getTime())
      ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      : '';
    out.push(`- ${when ? when + ' ' : ''}${r.kind}：${r.text}`);
    if (out.length >= limit) break;
  }
  return out.join('\n');
}

/** 读当前登录账号名（payload 没带时的兜底）。 */
function readAccountName(userDataDir) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(String(userDataDir || ''), 'current-account.json'), 'utf8'));
    return String((j && j.username) || '').trim();
  } catch { return ''; }
}

module.exports = { CREATOR, buildPersonaBlock, collectActivityDigest, readAccountName };
