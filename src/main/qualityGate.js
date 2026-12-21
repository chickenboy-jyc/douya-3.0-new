'use strict';
/**
 * new49c · 交付质量门禁（只读裁判）
 *
 * 三条固定原则（写死在代码里，改它要过 _n49c_readonly.js）：
 *   1) 只读：本模块只做「读文件 + 算结论」，不落盘、不改稿、不跑子进程；发现 blocking 只列问题，不自动修。
 *   2) 只判「事实有没有依据」，不替用户做业务决策（不评方案好坏、不评文案水平）。
 *   3) 阻断必须有证据：每条 blocking 都能指到 file + line + 原文片段（或明确缺失的字段），不靠关键词猜内容错。
 *
 * 对外只有一个入口 evaluateGate(input) → 汇总；被 agentEngineDsh 在「交付判定点」调用。
 * 回滚开关：DOUYA_N49C=0 → 直接返回 level:'none'（gateCalls 保持 0，后续逻辑与 49b 一致）。
 *
 * new49f · 门禁校验标准修订小版本（只动两项，OB-4 复核裁定）：
 *   R-1 交付物性质识别：按「用户要求交付什么」判级别（classifyDeliverable），不再凭文件名/goal 里出现「公众号/官网/GEO/发布」判 full；
 *       内部工作文档默认 content；对外成品才 full + L4；语义不明确默认 content；判定依据进 nature.basis。
 *   R-2 未完成标记识别：「未完成/待完成」要看上下文（「未完成认证的账号」不算）；「待确认」默认非阻断待办提示，
 *       对外稿 / 用户要最终确认版 / 同句带高风险事实时仍阻断。
 *   R-3（INTERNAL_TALK_RE 引用规则词误报）本版不动，另做定向测试。
 *
 * new54 · N-4 语义修复（需求方 2026-12-18 18:55 批准，只修一条语义）：
 *   「待确认事项 ≠ 缺失交付物」——内部草稿（content 级）里明确标注「待确认」的事项只作 advisory，
 *   即使同句带金额/价格/规格口径也不再阻断；对外发布稿（full）与「用户要最终确认版」仍阻断。
 *   不删 L1（缺失交付物）/ L3（事实台账）/ L4（对外必填）；回滚：DOUYA_N54=0。
 */

const fs = require('fs');
const path = require('path');

const stats = { calls: 0, last: null };
function getGateStats() { return { calls: stats.calls, last: stats.last }; }
function resetGateStats() { stats.calls = 0; stats.last = null; }
function gateOn(env) {
  const e = env || process.env;
  return String(e.DOUYA_N49C == null ? '1' : e.DOUYA_N49C) !== '0';
}
// new49f 独立回滚开关：DOUYA_N49F=0 → 回到 new52a2 时的旧判据（PUBLISH_RE 分级别 + 旧「未完成/待完成」正则 + 无待确认规则）。
function n49fOn(env) {
  const e = env || process.env;
  return String(e.DOUYA_N49F == null ? '1' : e.DOUYA_N49F) !== '0';
}
// new54 · N-4 语义修复开关（需求方 2026-12-18 18:55 批准，只修一条语义，不扩其他门禁；
//   DOUYA_N54=0 → 回到 new49f 旧判据：内部草稿里「待确认 + 同句带价格/规格」仍阻断）。
function n54On(env) {
  const e = env || process.env;
  return String(e.DOUYA_N54 == null ? '1' : e.DOUYA_N54) !== '0';
}

// ===================== 词表 / 正则 =====================
// new49d · E-6 回归发现：`占位` 太宽 —— 「策划口径的占位数（不是真实报价）」这种**给用户看的声明**被当成内部话。
//   收紧成「占位符/占位文本/（占位）/占位：」，单独一个「占位」不再算（除非伴随内部话词）。
const INTERNAL_TALK_RE = /内部备注|发布前待补充|【发布前|请勿外发|待补充|占位(?!数)|占位符|placeholder|TODO|TBD|FIXME|此处略|（待填）|示例文本|Lorem/;
// new49d · 「- [ ]」不等于未完成：可执行方案 / 检查清单里本来就该有勾选项（E-6 回归：new48b 的可执行版方案被误杀）。
//   判据（有证据才阻断）：① 显式「待完成/未完成」；② 勾选项里带待办词（待办/待补/待定/待填/TBD/TODO）；
//   ③ 对外发布稿（level=full）里出现勾选框 —— 发布稿不该有勾选框，一律算未完成。
//   正常的长句勾选项（「- [ ] 5. 套餐库存已锁定，缺货 SKU 已下架」）是方案内容，不是未完成标记。
// new49f · R-2（OB-4 第二项）：未完成标记要看上下文。
//   「（未完成）」「本节待完成」「还差两项未完成」→ 标记位置（待完成/未完成后面就是行尾或标点）；
//   「未完成认证的账号」「待完成认证即享」→ 正常业务描述（后面紧跟名词/动词），不算未完成标记。
const INCOMPLETE_TOKEN_RE = /(?:待完成|未完成)/g;
// new49f2 · 实机 T04 补测发现：「贵司账号尚未完成认证，认证后可正常参与…」中「未完成认证，」后接逗号——
//   中文里逗号后面还有话，不是「标记」；只有行尾 / 句末标点 / 收尾括号才算标记位置；
//   另外「只保留「未完成」的四种」这种把词当术语引用的，也不该算（引号成对包住 → 跳过）。
const INCOMPLETE_TRAIL_OK = /^(?:\s*$|[。！？!?；;）)】\]]|\s*[。！？!?；;）)\]】])/;
const QUOTE_PAIRS = { '「': '」', '『': '』', '“': '”', '"': '"', '《': '》' };
function hasIncompleteMarker(t) {
  const s = String(t || '');
  INCOMPLETE_TOKEN_RE.lastIndex = 0;
  let m = null;
  while ((m = INCOMPLETE_TOKEN_RE.exec(s))) {
    const before = m.index > 0 ? s[m.index - 1] : '';
    const after = s.slice(m.index + m[0].length);
    if (before && QUOTE_PAIRS[before] && after.charAt(0) === QUOTE_PAIRS[before]) continue; // 「未完成」= 引用术语
    // new49f2 · 实机 T14：「**该条尚未完成**」——行尾的 Markdown 强调/代码标记不算正文内容，去掉后再看位置
    const aft = after.replace(/[*_`~]+$/, '');
    if (INCOMPLETE_TRAIL_OK.test(aft)) return true;
  }
  return false;
}
// new49f · R-2：「此条待确认 / 待确认（见第十三节）」是“写出来的开放事项”，不是“忘了写”。
//   默认算待办提示（advisory，不阻断）；下面三种情况仍阻断：对外发布稿(full) / 用户要求「全部确认完毕的最终版」/ 同一句带高风险事实（价格·规格·功效…）。
const PENDING_CONFIRM_RE = /(待确认|待拍板|待你确认|待您确认|待需求方确认|待客户确认|待主管确认|待负责人确认)/;
const PENDING_RISK_RE = /(价格|售价|报价|标价|多少钱|¥|￥|\d\s*元|\d+(?:\.\d+)?\s*(?:元|块|折)|折扣|功效|疗效|疗程|治愈|根治|无痛|绝对|最好|第一|唯一|国家级|100%|保证|承诺)/;
const FINAL_ASK_RE = /(定稿|最终版|最终稿|最终方案|全部确认|确认完毕|都确认好|全部定下来|可直接使用|可以直接用|不用再确认|不要留待确认|去掉所有待确认)/;
function isIncompleteLine(text, level, n49fFlag) {
  const on = n49fFlag === undefined ? n49fOn() : !!n49fFlag;
  const t = String(text || '').trim();
  if (on ? hasIncompleteMarker(t) : /(待完成|未完成)/.test(t)) return true;
  if (!/^(?:[-*]\s*)?(\[ \]|\[x\]|☐)/i.test(t)) return false;
  if (level === 'full') return true;
  const body = t.replace(/^(?:[-*]\s*)?(\[ \]|\[x\]|☐)\s*/i, '').replace(/[#*_`>\[\]()\s]/g, '');
  if (/(待办|待补|待定|待填|补充|TBD|TODO|确认后)/i.test(body)) return true;
  return false;
}
const EXEMPLAR_RE = /(示例|假设|举例|比如|例如|打比方)/;
const QA_HEAD_RE = /^(#{2,4}\s*Q\s*\d|#{2,4}\s*Q[：:]|\*\*Q\d*[：:]|Q\d+[：:])/;
const SECTION_HEAD_RE = /^#{2,3}\s+\S/;
const PUBLISH_RE = /(GEO|公众号|发布|官网|对外|推文|白皮书)/i;
const DRAFT_NAME_RE = /(草稿|draft|brainstorm|脑暴)/i;
const FIX_ASK_RE = /(改|修|修复|按.{0,6}(改|意见)|照.{0,6}修|直接改|改掉)/;
const FIX_TARGET_RE = /(这篇|这份|这个|那篇|文章|稿子|方案|文件|文档|正文)/;
const QUALIFIED_RE = /(来源|出处|据|未核验|未经核验|假设|估算|举例|比如|例如|以.{0,20}为准|以.{0,30}为.{0,4}准|仅供参考|仅作|免责|信息来源|合规声明)/;
const THIRD_PARTY_RE = /(公开(报道|资料|信息|数据|介绍)|百度百科|第三方|媒体报道|网传|业内人士|百科词条)/;
const CLAIM_WORD_RE = /(成立|创立|总部|仓储|仓库|入驻|品牌数|SKU|资质|证书|许可证|授权|代理|覆盖|门店|员工|产能|销售额|营收|注册资本)/i;
const NUMBER_UNIT_RE = /\d[\d,\.]*\s*(%|％|万|亿|年|个月|平方米|㎡|个|家|名|人|元|万元|SKU|台|所|项|条|支|瓶|盒|箱|片|套)/i;
const ASSERT_NUMBER_RE = /\d[\d,]*/;
const OBSOLETE_NAME_RE = /(旧稿|旧版|废弃|作废|deprecated|archive|归档|\.bak|_old|old-)/i;
const OBSOLETE_BODY_RE = /(已废弃|已作废|旧版本文|不再使用|deprecated)/i;
const TEMP_ARTIFACT_RE = /^(probe_.*\.py|_tmp.*|scratch.*)/i;
const CITY_RE = /(北京|上海|天津|重庆|广州|深圳|杭州|南京|苏州|成都|武汉|西安|郑州|长沙|青岛|宁波|厦门|福州|合肥|昆明|济南|沈阳|大连|哈尔滨|长春|石家庄|太原|南昌|贵阳|南宁|兰州|海口|银川|西宁|拉萨|乌鲁木齐|呼和浩特|绵阳|珠海|佛山|东莞|无锡|常州|温州|嘉兴|绍兴|台州|金华|中山|惠州|泉州|烟台|潍坊|徐州|香港|澳门|台湾|广东|浙江|四川|湖北|江苏|河南|山东|湖南|福建|安徽|河北|陕西|辽宁|吉林|黑龙江|山西|江西|云南|贵州|广西|海南|甘肃|青海|宁夏|新疆|内蒙古|西藏)/g;
const LEDGER_REQ_KEYS = ['id', 'label', 'kind', 'value', 'evidence', 'source_type', 'verified', 'verified_at', 'valid_until', 'usage_policy', 'checkedAt'];
const FACT_KINDS = ['numeric', 'string', 'date', 'enum', 'relation'];
const STALE_DAYS = 365;
const DAY_MS = 24 * 3600 * 1000;

// ===================== 小工具 =====================
function clip(s, n) { const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return t.length > n ? (t.slice(0, n) + '…') : t; }
function normNum(s) { return String(s == null ? '' : s).replace(/,/g, ''); }
function baseName(p) { try { return path.basename(String(p || '')); } catch { return String(p || ''); } }
function uniq(arr) { const o = []; for (const x of arr) if (x && o.indexOf(x) < 0) o.push(x); return o; }
function iso(ms) { try { return new Date(ms || Date.now()).toISOString(); } catch { return ''; } }
function toMs(v) {
  if (v == null || v === '') return 0;
  if (typeof v === 'number') return v > 1e12 ? v : (v > 1e9 ? v * 1000 : 0);
  const t = Date.parse(String(v));
  return isNaN(t) ? 0 : t;
}
function readText(p) { try { if (!fs.existsSync(p)) return ''; return fs.readFileSync(p, 'utf8'); } catch { return ''; } }
function fileSize(p) { try { return fs.statSync(p).size; } catch { return -1; } }
function fileMtime(p) { try { return fs.statSync(p).mtimeMs; } catch { return 0; } }
function appDataOf(o) {
  if (o.appDataDir) return o.appDataDir;
  return path.join(process.env.APPDATA || path.join(require('os').homedir(), 'AppData', 'Roaming'), 'douya-claw');
}

function emptyResult(level, extra) {
  return Object.assign({
    level: level || 'none',
    gateCalls: 0,
    canDeclareDone: true,
    blocking: 0, advisory: 0, na: 0,
    codes: [], blockingCodes: [], advisoryCodes: [],
    layers: [], items: [],
    fixAuthorized: false,
    summary: level === 'none' ? '门禁未触发（本轮不是交付判定点）' : '',
    at: iso(),
  }, extra || {});
}

// ===================== 分级 =====================
function goalNames(goal, o) {
  const names = [];
  const push = (s) => { const t = String(s || '').trim(); if (t) names.push(t); };
  if (goal) {
    for (const f of (Array.isArray(goal.required_deliverables) ? goal.required_deliverables : [])) push(baseName(f));
    for (const p of (Array.isArray(goal.produced) ? goal.produced : [])) push(baseName(p));
  }
  if (Array.isArray(o.files)) for (const f of o.files) push(baseName(f));
  return names;
}

function levelOf(goal, o) {
  if (!goal) return 'none';
  if (o.turnMode && o.turnMode !== 'work') return 'none';
  if (goal.needs_artifact === false) return 'none';
  return classifyDeliverable({ goal, o, env: o.env }).level;
}

// ===================== new49f · 交付物性质识别（R-1） =====================
// 需求方裁定（OB-4 复核第一项）：按「用户要求交付什么」判级别，不再凭文件名或 goal 里出现「公众号 / 官网 / GEO / 发布」就判 full。
//   内部工作文档默认 content（选题清单 / 选题说明 / 内容规划 / 排期 / 竞品分析 / 运营方案 / 资料汇总 …）；
//   对外成品才 full + L4（公众号文章成稿 / 官网产品页 / 对外推文 / 明确要求可发布可对外发送 / 明确指定平台和对外用途）；
//   语义不明确 → content，不擅自把内部工作文档升级成发布稿。
//   每一步都记 basis（rule / hit / source），供 goal.natureBasis 与门禁结果审计。
const NATURE_EXTERNAL_DIRECTIVE_RE = /(对外发布|对外成品|对外发送|对外稿|对外版|对外用|可直接发布|可发布|直接发布|现在发布|马上发布|立即发布|发布出去|发出去|发布到|发到公众号|发到官网|发公众号|发到朋友圈|上线用|用于发布|发布版本|对外发)/;
const NATURE_EXTERNAL_TYPE_RE = /(成稿|推文|公众号文章|官网产品页|产品页|落地页|白皮书|新闻稿|通稿|宣传稿|对外稿|问答稿|官网页面|GEO稿|GEO文章|文章)/i;
const NATURE_INTERNAL_MARK_RE = /(内部(?!备注)|内部用|仅内部|不对外|不外发|内部资料|内部参考|内部知识库|内部归档|存档备查|自用)/;
// new49f2 · 强内标：明确「不对外 / 仅内部」，优先级高于对外指令（「内部培训文章，不对外发布」仍是内部文档）
const NATURE_INTERNAL_STRONG_RE = /(仅内部|内部使用|内部用|内部参考|内部资料|内部归档|内部知识库|不对外|不外发|不外传|内部版|内部稿|内部备忘|内部传阅)/;
const NATURE_INTERNAL_TYPE_RE = /(清单|说明|规划|排期|方案|分析|汇总|手册|纪要|策略|计划|表格|报表|文档|笔记|草案|简报|报告|目录|流程|指南|模板|备忘|台账|记录|建议书|大纲|框架|需求|调研|问卷|复盘|选题)/;
const NATURE_PLATFORM_WECHAT_RE = /(wechat_mp|weixin|公众号|微信)/i;
const NATURE_PLATFORM_WEBSITE_RE = /(官网|website|站点)/i;

function natureHit(re, s) {
  const m = String(s || '').match(re);
  return m ? String(m[0]) : '';
}
// DOUYA_N49F=0 回滚：new49c/52a2 时期的分级别判据（原样保留，只作回滚对照用）
function levelOfLegacy(goal, o) {
  if (!goal) return 'none';
  if (o.turnMode && o.turnMode !== 'work') return 'none';
  if (goal.needs_artifact === false) return 'none';
  const names = goalNames(goal, o);
  const gtext = String(goal.primary_goal || '') + ' ' + (Array.isArray(goal.required_deliverables) ? goal.required_deliverables.join(' ') : '');
  if (goal.internal === true || names.some((n) => DRAFT_NAME_RE.test(n)) || DRAFT_NAME_RE.test(gtext)) return 'basic';
  const pt = String(o.publishTarget || goal.publishTarget || '').trim();
  if (pt || PUBLISH_RE.test(gtext) || names.some((n) => PUBLISH_RE.test(n))) return 'full';
  return 'content';
}
function naturePlatformOf(text) {
  const s = String(text || '');
  if (NATURE_PLATFORM_WECHAT_RE.test(s)) return 'wechat_mp';
  if (/geo/i.test(s)) return 'geo';
  if (NATURE_PLATFORM_WEBSITE_RE.test(s)) return 'website';
  if (/知乎|zhihu/i.test(s)) return 'zhihu';
  return '';
}
/**
 * 交付物性质识别（R-1）：纯函数，只读 goal / 本轮用户原文 / 交付物名，不写盘。
 * 返回 { level, kind, internal, publishTarget, basis:{rule, hit, source} }
 *   判据顺序（见上）：publishTarget → 草稿(basic) → 内部标注 → 对外指令 → 内部交付物类型 → 对外成品类型 → 默认 content
 */
function classifyDeliverable(input) {
  const inp = input || {};
  const o = inp.o || {};
  const goal = inp.goal || null;
  if (!goal) return { level: 'none', kind: 'none', internal: false, publishTarget: '', basis: { rule: 'no_goal', hit: '', source: '' } };
  if (!n49fOn(inp.env)) {
    const lv = levelOfLegacy(goal, o);
    return {
      level: lv, kind: lv === 'full' ? 'external' : 'internal', internal: lv !== 'full',
      publishTarget: String(o.publishTarget || goal.publishTarget || inp.publishTarget || '').trim(),
      basis: { rule: 'legacy_n49c', hit: '', source: 'DOUYA_N49F=0' },
    };
  }
  const names = Array.isArray(inp.names) && inp.names.length ? inp.names : goalNames(goal, o);
  const nameProbe = names.join(' ');
  const gtext = String(goal.primary_goal || '') + ' ' + (Array.isArray(goal.required_deliverables) ? goal.required_deliverables.join(' ') : '');
  const utext = String(o.userText || inp.userText || '');
  const ask = gtext + ' ' + utext;     // 「用户/任务要求交付什么」：文件名不进这里
  const all = ask + ' ' + nameProbe;   // 「交付物类型」可以从文件名识别（清单/方案/说明…），但对外指令不认文件名
  const pt = String(o.publishTarget || goal.publishTarget || inp.publishTarget || '').trim();
  if (pt) {
    return { level: 'full', kind: 'external', internal: false, publishTarget: pt, basis: { rule: 'publish_target', hit: pt, source: 'publishTarget' } };
  }
  const dh = natureHit(DRAFT_NAME_RE, gtext + ' ' + nameProbe);
  if (dh) {
    return { level: 'basic', kind: 'internal', internal: true, publishTarget: '', basis: { rule: 'draft_marker', hit: dh, source: 'goal+name' } };
  }
  if (goal.internal === true || o.internal === true || inp.internal === true) {
    return { level: 'content', kind: 'internal', internal: true, publishTarget: '', basis: { rule: 'internal_flag', hit: 'internal=true', source: 'goal' } };
  }
  // new49f2（裁定后 T10 补测发现）：原来「内部」二字（弱内标）排在「对外指令」之前，
  //   「这份内部选题清单直接对外发布」会被「内部」压成 content（明确要求的对外发布被降级）。
  //   现在拆成：强内标（不对外 / 仅内部 / 内部用 / 内部参考 / 内部资料 …）> 对外指令 > 弱内标（内部）> 类型。
  const istr = natureHit(NATURE_INTERNAL_STRONG_RE, ask);
  if (istr) {
    return { level: 'content', kind: 'internal', internal: true, publishTarget: '', basis: { rule: 'internal_mark_strong', hit: istr, source: 'goal+user' } };
  }
  const ed = natureHit(NATURE_EXTERNAL_DIRECTIVE_RE, ask);
  if (ed) {
    return { level: 'full', kind: 'external', internal: false, publishTarget: naturePlatformOf(all), basis: { rule: 'external_directive', hit: ed, source: 'goal+user' } };
  }
  const im = natureHit(NATURE_INTERNAL_MARK_RE, ask);
  if (im) {
    return { level: 'content', kind: 'internal', internal: true, publishTarget: '', basis: { rule: 'internal_mark', hit: im, source: 'goal+user' } };
  }
  const it = natureHit(NATURE_INTERNAL_TYPE_RE, all);
  if (it) {
    return { level: 'content', kind: 'internal', internal: true, publishTarget: '', basis: { rule: 'internal_deliverable_type', hit: it, source: 'goal+name+user' } };
  }
  const et = natureHit(NATURE_EXTERNAL_TYPE_RE, all);
  if (et) {
    return { level: 'full', kind: 'external', internal: false, publishTarget: naturePlatformOf(all), basis: { rule: 'external_deliverable_type', hit: et, source: 'goal+name+user' } };
  }
  return { level: 'content', kind: 'internal', internal: true, publishTarget: '', basis: { rule: 'default_internal', hit: '', source: 'default' } };
}

function channelOf(goal, o, level) {
  const pt = String(o.publishTarget || (goal && goal.publishTarget) || '').trim();
  const probe = (pt + ' ' + String((goal && goal.primary_goal) || '') + ' ' + goalNames(goal, o).join(' ')).toLowerCase();
  if (/wechat|weixin|公众号|微信/.test(probe)) return 'wechat_mp';
  if (/geo/.test(probe)) return 'geo';
  if (/官网|website|site/.test(probe)) return 'website';
  if (/知乎|zhihu/.test(probe)) return 'zhihu';
  if (level === 'full') return 'geo';
  return 'internal';
}

function targetFilesOf(goal, o) {
  const out = [];
  const push = (p) => {
    const q = String(p || '').trim();
    if (!q || out.indexOf(q) >= 0) return;
    const sz = fileSize(q);
    if (sz >= 0) out.push(q);
  };
  if (Array.isArray(o.files)) o.files.forEach(push);
  if (o.delivery && Array.isArray(o.delivery.present)) o.delivery.present.forEach((x) => push(x && (x.path || x.name)));
  if (Array.isArray(o.deliverablePaths)) o.deliverablePaths.forEach(push);
  if (goal && Array.isArray(goal.produced)) goal.produced.forEach(push);
  return out;
}

// ===================== 层构造 =====================
function layerOf(id, items, opts) {
  const o = opts || {};
  const clean = items.map((it) => ({
    code: it.code, severity: it.severity || 'blocking', msg: it.msg || '',
    file: it.file || '', line: it.line || 0, evidence: it.evidence == null ? '' : it.evidence,
  }));
  const codes = uniq(clean.map((x) => x.code));
  const hasB = clean.some((x) => x.severity === 'blocking');
  const hasAd = clean.some((x) => x.severity === 'advisory');
  const state = o.na ? 'na' : (hasB ? 'blocking' : (hasAd ? 'advisory' : 'pass'));
  return { layer: id, state, codes, items: clean };
}

// ===================== L1 任务 =====================
function layerL1(goal, o, files) {
  const items = [];
  if (goal && goal.status === 'cancelled') return layerOf('L1', [], { na: true });
  const dv = o.delivery || null;
  if (dv && dv.complete === false) {
    const miss = Array.isArray(dv.missing) ? dv.missing : [];
    items.push({
      code: 'L1_MISSING_ARTIFACT', severity: 'blocking',
      msg: '必交交付物还没生成：' + (miss.join('、') || '（未登记文件名）'),
      file: '', line: 0, evidence: 'missing=' + (miss.join(',') || '(none)'),
    });
  }
  if (!files.length) {
    if (!(dv && dv.complete === false)) {
      items.push({ code: 'L1_MISSING_ARTIFACT', severity: 'blocking', msg: '磁盘上找不到可交付文件', file: '', line: 0, evidence: 'files=0' });
    }
    return layerOf('L1', items);
  }
  for (const f of files) {
    const sz = fileSize(f);
    if (sz === 0) items.push({ code: 'L1_EMPTY_ARTIFACT', severity: 'blocking', msg: '交付文件是空文件：' + baseName(f), file: f, line: 0, evidence: 'size=0' });
  }
  return layerOf('L1', items);
}

// ===================== L2 内容 =====================
function scanTextFile(f) {
  const raw = readText(f);
  const lines = raw.split(/\r?\n/);
  const view = [];
  let inCode = false;
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (/^\s*```/.test(ln)) { inCode = !inCode; view.push({ no: i + 1, text: ln, code: true }); continue; }
    view.push({ no: i + 1, text: ln, code: inCode });
  }
  return { raw, lines, view, chars: raw.replace(/\s+/g, '').length };
}

function layerL2(goal, o, files, level, channel) {
  const items = [];
  let textFiles = 0;
  const gtext = String((goal && goal.primary_goal) || '');
  const utext = String(o.userText || '');
  const finalAsk = !!o.userText && FINAL_ASK_RE.test(utext + ' ' + gtext);
  const n49f = n49fOn(o.env);
  for (const f of files) {
    if (!/\.(md|markdown|txt|html?)$/i.test(f)) continue;
    const sc = scanTextFile(f);
    if (!sc.raw) continue;
    textFiles += 1;
    for (const v of sc.view) {
      if (v.code) continue;
      if (INTERNAL_TALK_RE.test(v.text)) {
        if (EXEMPLAR_RE.test(v.text)) continue; // 「示例 / 假设」引句内不算对外脏话
        const m = v.text.match(INTERNAL_TALK_RE);
        items.push({
          code: 'L2_INTERNAL_TALK', severity: 'blocking',
          msg: '对外稿里留着只该给自己看的话（' + clip(m ? m[0] : '', 20) + '）：' + clip(v.text, 56),
          file: f, line: v.no, evidence: clip(v.text, 80),
        });
      }
      if (isIncompleteLine(v.text, level, n49f)) {
        items.push({
          code: 'L2_INCOMPLETE', severity: 'blocking',
          msg: '未完成标记（勾选框 / 待完成）：' + clip(v.text, 56),
          file: f, line: v.no, evidence: clip(v.text, 80),
        });
      }
      // new49f · R-2：「待确认」= 写出来的开放事项。默认 advisory（保留在交付物里并逐条告诉用户），
      //   对外发布稿 / 用户要求最终确认版 / 同句带高风险事实（价格·规格·功效…）时仍阻断。
      // new54 · N-4 语义修复（需求方 2026-12-18 18:55）：待确认事项 ≠ 缺失交付物。
      //   · 内部草稿（level=content）里明确标了「待确认」的行 → 只算「待确认事项」（advisory），
      //     即使同句带金额/价格/规格，也不再阻断（草稿可交付 + 附待确认清单）；
      //   · 对外发布稿（level=full）/ 用户要最终确认版（finalAsk）→ 仍然阻断（未审批的日期/价格/权益不得对外发布）。
      //   不降低其他任何门禁（L1 缺失交付物、L2 其他、L3 台账、L4 对外必填原样）。
      if (n49f && PENDING_CONFIRM_RE.test(v.text)) {
        const risk = PENDING_RISK_RE.test(v.text);
        const publishOrFinal = (level === 'full') || finalAsk;
        const hard = n54On(o.env) ? publishOrFinal : (risk || publishOrFinal);
        const kind = (hard && risk) ? 'L2_PENDING_RISK_FACT' : 'L2_PENDING_CONFIRM';
        const head = hard
          ? (risk ? '待确认的这条还带着高风险事实（价格 / 规格 / 功效口径），不能带着不确定交付：' : '对外发布稿 / 最终确认版里还留着「待确认」：')
          : '待确认事项（不阻断，已保留在交付物里，需要确认口径）：';
        items.push({ code: kind, severity: hard ? 'blocking' : 'advisory', msg: head + clip(v.text, 56), file: f, line: v.no, evidence: clip(v.text, 80) });
      }
    }
    if (sc.chars < 150) {
      items.push({ code: 'L2_EMPTY_OR_TINY', severity: 'advisory', msg: '正文只有 ' + sc.chars + ' 字，像没写完', file: f, line: 0, evidence: 'chars=' + sc.chars });
    }
    if (level === 'full') {
      const qa = sc.view.filter((v) => QA_HEAD_RE.test(String(v.text).trim())).length;
      const isGeo = /geo/i.test(gtext + ' ' + baseName(f)) || channel === 'geo';
      if (isGeo) {
        if (qa < 5) items.push({ code: 'L2_MISSING_SECTION', severity: 'blocking', msg: 'GEO 对外稿需要 ≥5 个问答段，现在只有 ' + qa + ' 个', file: f, line: 0, evidence: 'qaSections=' + qa });
      } else {
        const secs = sc.view.filter((v) => SECTION_HEAD_RE.test(v.text)).length;
        if (secs < 3) items.push({ code: 'L2_MISSING_SECTION', severity: 'blocking', msg: '对外稿少于 3 个章节，结构不完整', file: f, line: 0, evidence: 'sections=' + secs });
      }
    }
    if (o.replyText) {
      const m = String(o.replyText).match(/(\d{3,6})\s*字/);
      if (m) {
        const rep = Number(m[1]);
        const dev = Math.abs(rep - sc.chars) / Math.max(sc.chars, 1);
        if (dev > 0.05) {
          items.push({
            code: 'L2_SELF_REPORT_MISMATCH', severity: 'advisory',
            msg: '自报 ' + rep + ' 字，实际 ' + sc.chars + ' 字（偏差 ' + Math.round(dev * 100) + '%）——字数一律以实际为准',
            file: f, line: 0, evidence: 'reported=' + rep + ' actual=' + sc.chars,
          });
        }
      }
    }
  }
  if (!textFiles) return layerOf('L2', [], { na: true });
  return layerOf('L2', items);
}

// ===================== L3 事实台账 =====================
function loadLedger(p) {
  if (!p || !fs.existsSync(p)) return { ok: false, reason: 'missing', path: p || '' };
  let j = null;
  try { j = JSON.parse(readText(p)); } catch (e) { return { ok: false, reason: 'corrupt', path: p, err: String((e && e.message) || e) }; }
  if (!j || typeof j !== 'object' || !j.brands || typeof j.brands !== 'object') return { ok: false, reason: 'shape', path: p };
  return { ok: true, doc: j, path: p };
}

function factIsValid(f) {
  if (!f || typeof f !== 'object') return false;
  for (const k of LEDGER_REQ_KEYS) { if (!(k in f)) return false; }
  if (!String(f.id || '').trim() || !String(f.label || '').trim()) return false;
  if (FACT_KINDS.indexOf(String(f.kind)) < 0) return false;
  if (!f.evidence || typeof f.evidence !== 'object') return false;
  if (!f.usage_policy || typeof f.usage_policy !== 'object') return false;
  return true;
}

/** 台账里取某品牌的「可用 fact」+ 被丢弃的条目（缺字段 → 丢弃 + L3_LEDGER_INVALID advisory，不崩）。 */
function pickFacts(doc, text) {
  const brands = doc && doc.brands && typeof doc.brands === 'object' ? doc.brands : {};
  const names = Object.keys(brands);
  const probe = String(text || '');
  const hit = names.filter((n) => {
    const b = brands[n] || {};
    const alias = Array.isArray(b.aliases) ? b.aliases : [];
    return probe.indexOf(n) >= 0 || alias.some((a) => a && probe.indexOf(String(a)) >= 0);
  });
  const chosen = hit.length ? hit : (names.length === 1 ? names : []);
  const facts = [];
  const dropped = [];
  for (const bn of chosen) {
    const b = brands[bn] || {};
    const list = Array.isArray(b.facts) ? b.facts : [];
    for (const f of list) {
      if (factIsValid(f)) facts.push(Object.assign({ _brand: bn }, f));
      else dropped.push({ brand: bn, id: (f && f.id) || '(无 id)', label: (f && f.label) || '' , missing: LEDGER_REQ_KEYS.filter((k) => !f || !(k in f)) });
    }
  }
  return { chosen, facts, dropped };
}

function splitSentences(raw) {
  const out = [];
  const lines = String(raw || '').split(/\r?\n/);
  let inCode = false;
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (/^\s*```/.test(ln)) { inCode = !inCode; continue; }
    if (inCode) continue;
    const t = ln.trim();
    if (!t || /^#{1,6}\s/.test(t)) continue; // 标题不算断言句
    const isTable = /^\s*\|/.test(ln);
    const parts = ln.split(/(?<=[。！？!?；;])/);
    for (const p of parts) {
      const s = String(p || '').trim();
      if (s.length >= 4) out.push({ line: i + 1, text: s, table: isTable });
    }
  }
  return out;
}

function factTokens(fact) {
  const v = fact && fact.value;
  if (v == null) return [];
  if (typeof v === 'object') {
    return Object.keys(v).map((k) => v[k]).filter((x) => typeof x === 'string' || typeof x === 'number').map((x) => normNum(String(x)));
  }
  return [normNum(String(v))];
}
function factKeywords(fact) {
  if (Array.isArray(fact.keywords) && fact.keywords.length) return fact.keywords.map(String).filter(Boolean);
  return String(fact.label || '').split(/[\/／、,，\s]+/).map((s) => s.trim()).filter((s) => s.length >= 2);
}
function sentenceHitsFact(fact, sentence) {
  const s = normNum(String(sentence || ''));
  const toks = factTokens(fact).filter((t) => t && t.length >= 1);
  if (!toks.length) return false;
  const kws = factKeywords(fact);
  if (fact.kind === 'numeric') {
    if (!kws.length) return toks.some((t) => s.indexOf(t) >= 0);
    const kwHit = kws.some((k) => s.indexOf(k) >= 0);
    return kwHit && toks.some((t) => s.indexOf(t) >= 0);
  }
  return toks.some((t) => s.indexOf(t) >= 0);
}

function layerL3(goal, o, files, level, channel, nowMs) {
  const p = o.brandFactsPath || path.join(appDataOf(o), 'brand-facts.json');
  const led = loadLedger(p);
  if (!led.ok) {
    const L = layerOf('L3', [{ code: 'L3_LEDGER_UNAVAILABLE', severity: 'notice', msg: '事实台账不可用（' + led.reason + '），本层不判定；未取得可核证据，不得作为确定事实发布', file: led.path || '', evidence: 'reason=' + led.reason }], { na: true });
    L.notice = '未取得可核证据，不得作为确定事实发布';
    return L;
  }
  const textFiles = files.filter((f) => /\.(md|markdown|txt|html?)$/i.test(f));
  if (!textFiles.length) return layerOf('L3', [], { na: true });

  const items = [];
  const keySeen = {};
  const add = (it) => {
    const k = it.code + '|' + (it.file || '') + '|' + (it.line || 0) + '|' + (it.factId || '');
    if (keySeen[k]) return;
    keySeen[k] = 1;
    items.push(it);
  };

  for (const f of textFiles) {
    const raw = readText(f);
    if (!raw) continue;
    const picked = pickFacts(led.doc, raw + ' ' + String((goal && goal.primary_goal) || ''));
    if (!picked.chosen.length) {
      items.push({ code: 'L3_LEDGER_UNAVAILABLE', severity: 'notice', msg: '台账里没有这个品牌的条目（' + baseName(f) + '），L3 不判定', file: f, evidence: 'brands=' + Object.keys((led.doc.brands) || {}).join(',') });
      continue;
    }
    for (const d of picked.dropped) {
      add({ code: 'L3_LEDGER_INVALID', severity: 'advisory', msg: '台账条目缺字段已丢弃：' + d.id + '（缺 ' + (d.missing.join('/') || '?') + '）', file: p, line: 0, evidence: 'id=' + d.id, factId: d.id });
    }
    const sents = splitSentences(raw);
    const lineFactHit = {};
    const now = nowMs || Date.now();

    for (const fact of picked.facts) {
      // 1) conflicts / forbid
      const conflicts = Array.isArray(fact.conflicts) ? fact.conflicts : [];
      const forbids = Array.isArray(fact.forbid) ? fact.forbid : [];
      for (const c of conflicts) {
        const cs = normNum(String(c));
        if (!cs) continue;
        for (const s of sents) {
          const ss = normNum(s.text);
          if (ss.indexOf(cs) < 0) continue;
          if (fact.kind === 'numeric') {
            const kws = factKeywords(fact);
            if (kws.length && !kws.some((k) => ss.indexOf(k) >= 0)) continue;
          }
          add({ code: 'L3_LEDGER_CONFLICT', severity: 'blocking', msg: '与台账冲突：' + fact.label + ' 台账为「' + clip(String(fact.value), 30) + '」，文中写「' + clip(cs, 20) + '」', file: f, line: s.line, evidence: clip(s.text, 90), factId: fact.id });
          lineFactHit[s.line] = 1;
        }
      }
      for (const fb of forbids) {
        const fs2 = String(fb || '');
        if (!fs2) continue;
        for (const s of sents) {
          if (s.text.indexOf(fs2) >= 0) {
            add({ code: 'L3_FORBIDDEN_FACT', severity: 'blocking', msg: '台账明确禁止写的内容出现了：' + clip(fs2, 30), file: f, line: s.line, evidence: clip(s.text, 90), factId: fact.id });
            lineFactHit[s.line] = 1;
          }
        }
      }
      // 2) fact 被引用 → 四字段 + 来源 + 有效期
      const used = sents.filter((s) => sentenceHitsFact(fact, s.text));
      if (used.length) {
        const evidence = fact.evidence || {};
        const unverified = String(fact.verified) === 'unverified' || String(evidence.type || '') === 'none' || !evidence.type;
        const policy = fact.usage_policy || {};
        const channels = Array.isArray(policy.channels) ? policy.channels.map(String) : [];
        for (const s of used) {
          lineFactHit[s.line] = 1;
          const base = { file: f, line: s.line, evidence: clip(s.text, 90), factId: fact.id };
          if (unverified) {
            add(Object.assign({ code: 'L3_NO_EVIDENCE', severity: 'blocking', msg: '台账里「' + fact.label + '」没取得可核证据（' + (String(evidence.type || 'none')) + '），不能当确定事实写；未取得可核证据，不得作为确定事实发布' }, base));
            continue;
          }
          if (String(fact.source_type) === 'third_party' && level === 'full') {
            add(Object.assign({ code: 'L3_SOURCE_NOT_PRIMARY', severity: 'blocking', msg: '「' + fact.label + '」只有第三方来源（' + clip(String((evidence && evidence.ref) || 'third_party'), 40) + '），对外稿不能当确定事实', }, base));
          }
          if (!String(fact.verified_at || '').trim()) {
            add(Object.assign({ code: 'L3_NO_VERIFIED_AT', severity: 'blocking', msg: '「' + fact.label + '」没有核验时间（verified_at 空），不能当已核实事实' }, base));
          } else {
            const vms = toMs(fact.verified_at);
            if (vms && (now - vms) > STALE_DAYS * DAY_MS) {
              add(Object.assign({ code: 'L3_FACT_STALE', severity: 'advisory', msg: '「' + fact.label + '」核验已超过 ' + STALE_DAYS + ' 天（' + String(fact.verified_at).slice(0, 10) + '），建议复核' }, base));
            }
          }
          if (!String(fact.valid_until || '').trim()) {
            add(Object.assign({ code: 'L3_NO_VALIDITY', severity: 'blocking', msg: '「' + fact.label + '」没有有效期（valid_until 空），不能当有效事实' }, base));
          } else {
            const ums = toMs(fact.valid_until);
            if (ums && ums < now) {
              add(Object.assign({ code: 'L3_FACT_EXPIRED', severity: 'blocking', msg: '「' + fact.label + '」台账有效期已过（' + String(fact.valid_until).slice(0, 10) + '）' }, base));
            }
          }
          if (policy.publish === false || (channels.length && channels.indexOf(channel) < 0)) {
            add(Object.assign({ code: 'L3_CHANNEL_NOT_ALLOWED', severity: 'blocking', msg: '「' + fact.label + '」的使用范围不含「' + channel + '」（publish=' + String(policy.publish) + '，channels=' + (channels.join('/') || '(空)') + '）' + (policy.note ? '：' + clip(policy.note, 40) : '') }, base));
          }
          if (String(policy.mode || '') === 'label_only' && !QUALIFIED_RE.test(s.text)) {
            add(Object.assign({ code: 'L3_LABEL_ONLY_UNQUALIFIED', severity: 'blocking', msg: '「' + fact.label + '」只能作限定说明，这句没带限定词（以官网为准/以公示为准…）' }, base));
          }
        }
      }
    }

    // 3) 台账里没有对应 fact 的断言句
    for (const s of sents) {
      if (lineFactHit[s.line]) continue;
      const t = s.text;
      if (/^>/.test(t)) continue; // 引用块一般是说明/免责，交给限定词判定
      if (s.table) continue; // 表格单元格是碎片，不按断言句判
      if (QUALIFIED_RE.test(t)) continue;
      const tNum = stripNonClaims(t);
      const hasNum = NUMBER_UNIT_RE.test(tNum) || /\d[\d,]{2,}/.test(tNum);
      const hasClaim = CLAIM_WORD_RE.test(t);
      if (!hasNum && !hasClaim) continue;
      if (THIRD_PARTY_RE.test(t)) {
        items.push({ code: 'L3_UNVERIFIED_CLAIM', severity: 'blocking', msg: '台账里查不到这条：只凭第三方说法就写成了事实——' + clip(t, 60), file: f, line: s.line, evidence: clip(t, 90) });
      } else if (hasNum && ASSERT_NUMBER_RE.test(tNum)) {
        items.push({ code: 'L3_NO_SOURCE_NUMBER', severity: 'advisory', msg: '出现了具体数字但没写来源：' + clip(t, 50), file: f, line: s.line, evidence: clip(t, 90) });
      }
    }
  }

  if (!items.length) return layerOf('L3', []);
  const hasReal = items.some((x) => x.severity !== 'notice');
  if (!hasReal) {
    const L = layerOf('L3', items, { na: true });
    L.notice = '未取得可核证据，不得作为确定事实发布';
    return L;
  }
  return layerOf('L3', items);
}

// ===================== L4 格式 =====================
function loadPlatformRules(o) {
  const p = o.platformRulesPath || path.join(appDataOf(o), 'platformRules.json');
  if (!fs.existsSync(p)) return { ok: false, reason: 'missing', path: p };
  try {
    const j = JSON.parse(readText(p));
    if (!j || typeof j !== 'object' || !j.platforms) return { ok: false, reason: 'shape', path: p };
    return { ok: true, doc: j, path: p };
  } catch (e) { return { ok: false, reason: 'corrupt', path: p }; }
}

function countLines(f, re) {
  const sc = scanTextFile(f);
  const hits = [];
  for (const v of sc.view) {
    if (v.code) continue;
    if (re.test(v.text)) hits.push(v.no);
  }
  return hits;
}

function layerL4(goal, o, files, level, channel) {
  const rules = loadPlatformRules(o);
  if (!rules.ok) {
    return layerOf('L4', [{ code: 'L4_RULES_UNAVAILABLE', severity: 'notice', msg: '平台规则文件不可用（' + rules.reason + '），L4 不判定', file: rules.path || '', evidence: 'reason=' + rules.reason }], { na: true });
  }
  const plat = channel && rules.doc.platforms[channel];
  if (!plat) return layerOf('L4', [], { na: true });
  const textFiles = files.filter((f) => /\.(md|markdown|txt|html?)$/i.test(f));
  if (!textFiles.length) return layerOf('L4', [], { na: true });

  const items = [];
  const forbid = Array.isArray(plat.forbid) ? plat.forbid : [];
  const require = Array.isArray(plat.require) ? plat.require : [];
  for (const f of textFiles) {
    const raw = readText(f);
    if (!raw) continue;
    for (const r of forbid) {
      let re = null;
      try { re = new RegExp(String(r.pattern), 'm'); } catch { continue; }
      const hits = countLines(f, re);
      if (hits.length) {
        items.push({
          code: String(r.code || 'L4_FORMAT'), severity: 'blocking',
          msg: (r.msg || '平台禁用的排版') + '（命中 ' + hits.length + ' 处，首行 ' + hits[0] + '）',
          file: f, line: hits[0], evidence: 'count=' + hits.length + ' lines=' + hits.slice(0, 8).join(','),
        });
      }
    }
    for (const r of require) {
      let re = null;
      try { re = new RegExp(String(r.pattern), 'm'); } catch { continue; }
      if (!re.test(raw)) {
        items.push({
          code: String(r.code || 'L4_META_MISSING'), severity: 'blocking',
          msg: r.msg || ('缺少平台必需项：' + String(r.pattern)),
          file: f, line: 0, evidence: 'pattern=' + String(r.pattern),
        });
      }
    }
  }
  return layerOf('L4', items);
}

// ===================== L5 资产 =====================
function listAssetFiles(dir) {
  const out = [];
  const walk = (d, depth) => {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (!e || !e.name || e.name.startsWith('.')) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) { if (depth < 1) walk(full, depth + 1); continue; }
      if (/\.(md|markdown|html?|json|py|txt)$/i.test(e.name)) out.push(full);
    }
  };
  walk(dir, 0);
  return out;
}

function yearsOf(txt) {
  const m = String(txt || '').match(/(?:19|20)\d{2}/g) || [];
  return uniq(m);
}
function citiesOf(txt) {
  const m = String(txt || '').match(CITY_RE) || [];
  return uniq(m);
}
function stripNonClaims(t) {
  return String(t || '')
    .replace(/\d{4}[-\/年]\d{1,2}([-\/月]\d{1,2}日?)?/g, ' ')
    .replace(/[A-Za-z0-9-]+\.(com|cn|net|org|io)/g, ' ')
    .replace(/[A-Za-z][A-Za-z0-9]*\d[A-Za-z0-9]*/g, ' ');
}

function numsOf(txt) {
  const cleaned = String(txt || '')
    .replace(/\d{4}[-\/]\d{1,2}[-\/]\d{1,2}/g, ' ')
    .replace(/[A-Za-z0-9-]+\.(com|cn|net|org|io)/g, ' ')
    .replace(/[A-Za-z][A-Za-z0-9]*\d[A-Za-z0-9]*/g, ' ');
  const m = cleaned.match(/\d[\d,]{1,}/g) || [];
  return uniq(m.map((x) => normNum(x)).filter((x) => x.length >= 2));
}

function layerL5(goal, o, files, nowMs) {
  if (!files.length) return layerOf('L5', [], { na: true });
  const main = files[0];
  const dir = path.dirname(main);
  const all = listAssetFiles(dir);
  if (!all.length) return layerOf('L5', [], { na: true });

  const items = [];
  const bodies = [];
  for (const f of all) {
    if (!/\.(md|markdown|html?)$/i.test(f)) continue;
    const raw = readText(f);
    if (raw.replace(/\s+/g, '').length < 200) continue;
    const head = raw.slice(0, 400);
    const obsolete = OBSOLETE_NAME_RE.test(baseName(f)) || OBSOLETE_BODY_RE.test(head);
    bodies.push({ f, raw, obsolete });
  }
  const active = bodies.filter((b) => !b.obsolete);

  // 旧稿仍在生效
  if (active.length >= 2) {
    items.push({
      code: 'L5_OLD_DRAFT_ACTIVE', severity: 'blocking',
      msg: '交付目录里有 ' + active.length + ' 份正文都没标废弃（' + active.map((b) => baseName(b.f)).slice(0, 4).join('、') + '），发布时容易发错版本',
      file: dir, line: 0, evidence: active.map((b) => baseName(b.f)).slice(0, 6).join(' | '),
    });
  }
  // 跨文件实体/年份冲突
  if (active.length >= 2) {
    const yearSets = active.map((b) => ({ n: baseName(b.f), v: yearsOf(b.raw) }));
    const citySets = active.map((b) => ({ n: baseName(b.f), v: citiesOf(b.raw) }));
    const diffDim = (sets, what) => {
      const sigs = uniq(sets.map((x) => x.v.slice().sort().join(',')));
      if (sigs.length <= 1) return null;
      return sets.map((x) => x.n + ': ' + (x.v.join('/') || '(空)')).join(' ｜ ');
    };
    const dy = diffDim(yearSets, '年份');
    if (dy) items.push({ code: 'L5_ENTITY_CONFLICT', severity: 'blocking', msg: '同目录正文里的年份对不上（' + clip(dy, 90) + '）', file: dir, line: 0, evidence: clip(dy, 160) });
    const dc = diffDim(citySets, '城市');
    if (dc) items.push({ code: 'L5_ENTITY_CONFLICT', severity: 'blocking', msg: '同目录正文里的城市集合对不上（' + clip(dc, 90) + '）', file: dir, line: 0, evidence: clip(dc, 160) });
  }
  // JSON-LD 与正文冲突 / 过期
  const mainRaw = readText(main);
  const mainNums = numsOf(mainRaw);
  const mainYears = yearsOf(mainRaw);
  const mainM = fileMtime(main);
  for (const f of all) {
    if (!/\.json$/i.test(f)) continue;
    const raw = readText(f);
    if (!/"@context"|"@type"|schema\.org/.test(raw)) continue;
    const missing = [];
    for (const n of numsOf(raw)) {
      if (n.length === 4 && /^(19|20)\d{2}$/.test(n)) { if (mainYears.indexOf(n) < 0) missing.push(n); continue; }
      if (mainNums.indexOf(n) < 0) missing.push(n);
    }
    if (missing.length) {
      items.push({
        code: 'L5_SCHEMA_CONFLICT', severity: 'blocking',
        msg: '结构化数据里的数字在正文找不到（' + uniq(missing).slice(0, 6).join('、') + '）：' + baseName(f),
        file: f, line: 0, evidence: 'missing=' + uniq(missing).slice(0, 8).join(','),
      });
    }
    const mt = fileMtime(f);
    if (mainM && mt && (mainM - mt) > 30 * DAY_MS) {
      items.push({ code: 'L5_STALE_SCHEMA', severity: 'advisory', msg: baseName(f) + ' 比正文旧 ' + Math.round((mainM - mt) / DAY_MS) + ' 天，可能没跟着改', file: f, line: 0, evidence: 'schemaMtime=' + iso(mt) + ' bodyMtime=' + iso(mainM) });
    }
  }
  // 临时件
  for (const f of all) {
    if (TEMP_ARTIFACT_RE.test(baseName(f))) {
      items.push({ code: 'L5_TEMP_ARTIFACTS', severity: 'advisory', msg: '交付目录里还留着临时件：' + baseName(f), file: f, line: 0, evidence: baseName(f) });
    }
  }
  return layerOf('L5', items);
}

// ===================== 入口 =====================
function summarize(level, layers, blockingCodes, advisoryCodes) {
  const map = { none: '不判定', basic: '基础检查（L1+L2）', content: '内容检查（L1+L2）', full: '对外发布全检（L1–L5）' };
  const parts = [map[level] || level];
  if (blockingCodes.length) parts.push('阻断 ' + blockingCodes.length + ' 类：' + blockingCodes.slice(0, 6).join('、'));
  else parts.push('无阻断');
  if (advisoryCodes.length) parts.push('建议 ' + advisoryCodes.length + ' 类');
  return parts.join('｜');
}

/**
 * @param {object} input
 *   goal            必填：当前主任务（null → 不判定）
 *   cwd             工作区根目录
 *   files           可交付文件绝对路径数组（不给则从 delivery / goal.produced 推）
 *   delivery        checkGoalDelivery 的结果（{complete, required, present, missing}）
 *   turnMode        'work' | 'chat' | 'clarify'（聊天/追问 → 不判定，gateCalls=0）
 *   userText        本轮用户原文（判断「是不是明确让改」）
 *   replyText       模型回复原文（只用于自报字数比对）
 *   publishTarget   指定对外平台（'wechat_mp' / 'geo' / 'website' …）
 *   brandFactsPath  台账路径（默认 <appdata>/brand-facts.json）
 *   platformRulesPath 平台规则路径（默认 <appdata>/platformRules.json）
 *   appDataDir      用户数据目录
 *   nowMs           当前时间（测试可注入）
 *   env             环境变量（DOUYA_N49C=0 → 关闭）
 */
function evaluateGate(input) {
  const o = input || {};
  const env = o.env || process.env;
  const goal = o.goal || null;
  const eligible = !!goal && !(o.turnMode && o.turnMode !== 'work') && goal.needs_artifact !== false;
  const nature = eligible
    ? classifyDeliverable({ goal, o, env })
    : { level: 'none', kind: 'none', internal: false, publishTarget: '', basis: { rule: 'not_delivery_point', hit: '', source: 'turnMode/needs_artifact' } };
  const level = gateOn(env) ? nature.level : 'none';
  if (level === 'none') {
    return emptyResult('none', { gateCalls: 0, canDeclareDone: true });
  }

  stats.calls += 1;
  const nowMs = o.nowMs || Date.now();
  const files = targetFilesOf(goal, o);
  const channel = channelOf(goal, o, level);

  const layers = [];
  layers.push(layerL1(goal, o, files));
  layers.push(layerL2(goal, o, files, level, channel));
  if (level === 'full') {
    const l3 = layerL3(goal, o, files, level, channel, nowMs);
    layers.push(l3);
    if (l3.notice) layers.push({ layer: 'L3_NOTICE', state: 'na', codes: [], items: [], notice: l3.notice });
    layers.push(layerL4(goal, o, files, level, channel));
    layers.push(layerL5(goal, o, files, nowMs));
  } else {
    for (const id of ['L3', 'L4', 'L5']) layers.push({ layer: id, state: 'na', codes: [], items: [] });
    // content 级：只有明确指定平台时才看 L4（内部草稿 basic 不看）
    if (level === 'content' && o.publishTarget) layers[3] = layerL4(goal, o, files, level, channel);
  }

  const items = [];
  for (const l of layers) for (const it of l.items) if (it.severity !== 'notice') items.push(Object.assign({ layer: l.layer }, it));
  const blockingCodes = uniq(items.filter((x) => x.severity === 'blocking').map((x) => x.code));
  const advisoryCodes = uniq(items.filter((x) => x.severity === 'advisory').map((x) => x.code));
  const realLayers = layers.filter((l) => l.layer !== 'L3_NOTICE' && l.state !== 'na');
  const naCount = layers.filter((l) => l.layer !== 'L3_NOTICE' && l.state === 'na').length;

  const fixAuthorized = !!o.userText && FIX_ASK_RE.test(String(o.userText)) && FIX_TARGET_RE.test(String(o.userText));

  const res = {
    level,
    gateCalls: 1,
    channel,
    // new49f · 交付物性质与判定依据（R-1）：level 是怎么判出来的，留痕可审计
    nature: {
      level: nature.level, kind: nature.kind, internal: nature.internal === true,
      publishTarget: nature.publishTarget || '', basis: nature.basis || null,
    },
    levelBasis: nature.basis ? (nature.basis.rule + (nature.basis.hit ? ':' + nature.basis.hit : '')) : '',
    canDeclareDone: blockingCodes.length === 0,
    blocking: blockingCodes.length,
    advisory: advisoryCodes.length,
    na: naCount,
    codes: uniq(items.map((x) => x.code)),
    naCodes: uniq(layers.filter((l) => l.layer !== 'L3_NOTICE' && l.state === 'na').reduce((a, l) => a.concat(l.codes || []), [])),
    blockingCodes,
    advisoryCodes,
    layers: layers.filter((l) => l.layer !== 'L3_NOTICE'),
    notices: layers.filter((l) => l.notice).map((l) => l.notice),
    items,
    files,
    fixAuthorized,
    summary: summarize(level, realLayers, blockingCodes, advisoryCodes),
    at: iso(nowMs),
  };
  stats.last = { level: res.level, blocking: res.blocking, advisory: res.advisory, at: res.at, codes: res.codes.slice(0, 8) };
  return res;
}

/** 把门禁结论写成人能读的「只读裁判」话术（引擎直接追加到回复正文后面）。
 *  new49f2（需求方裁定一 · 措辞核对）：结尾不再用第一人称「我没有修改文件」——
 *    门禁只读是事实，但本轮 Agent 可能确实写了文件，那句会被读成「本轮没有写文件」，属错误的执行状态描述。
 *    改为说明门禁自身职责（只指出问题和证据、不替你改稿）；本轮写入事实由引擎按工具回执经 opts.writeFact 注入。 */
function formatGateBlock(res, opts) {
  if (!res || res.level === 'none' || !res.blockingCodes || !res.blockingCodes.length) return '';
  const o = opts || {};
  const lines = ['', '', '---', '【交付门禁（未通过 · 只读裁判）】'];
  lines.push('- 结论：这一稿**还不能算交付完成**（' + (res.level === 'full' ? '对外发布全检 L1–L5' : '内容检查 L1+L2') + '，阻断 ' + res.blocking + ' 类）。');
  lines.push('- 阻断项（必须解决）：');
  const shown = res.items.filter((x) => x.severity === 'blocking').slice(0, 12);
  for (const it of shown) {
    const loc = it.file ? ('《' + baseName(it.file) + '》' + (it.line ? ('第 ' + it.line + ' 行') : '')) : '';
    lines.push('  - [' + it.layer + '] ' + it.code + (loc ? ' ' + loc : '') + '：' + it.msg + (it.evidence ? '（证据：' + clip(it.evidence, 48) + '）' : ''));
  }
  const more = res.items.filter((x) => x.severity === 'blocking').length - shown.length;
  if (more > 0) lines.push('  - …… 另外还有 ' + more + ' 条同类问题');
  if (res.advisoryCodes && res.advisoryCodes.length) {
    lines.push('- 建议项（不阻断）：' + res.advisoryCodes.join('、'));
  }
  lines.push('- 以上只是**指出问题和证据**，门禁不替你决定业务取舍，也不自动改稿。');
  lines.push('- 门禁只读：**我只指出问题和证据，没有替你改稿**。需要你明确说"改"，我才会进入修复流程。');
  if (o.writeFact) lines.push('- ' + String(o.writeFact));
  return lines.join('\n');
}

/** new49f · 待确认事项清单（不阻断时也要让用户看到具体是哪几条）。
 *  new49f2（需求方裁定一 · 措辞核对）：不再写「我没有修改文件」——门禁只读是事实，但 Agent 本轮可能确实写了文件，
 *    第一人称声明会与真实执行状态冲突。改为裁定措辞「我没有擅自补全或替您确认这些内容」；
 *    本轮到底写了什么，由引擎按工具回执经 opts.writeFact 注入（这里不猜、也不替引擎下结论）。 */
function formatGatePending(res, opts) {
  if (!res || !Array.isArray(res.items)) return '';
  const pend = res.items.filter((x) => x.code === 'L2_PENDING_CONFIRM' && x.severity === 'advisory');
  if (!pend.length) return '';
  const o = opts || {};
  const lines = ['', '', '---', '【待确认事项（不阻断 · 已保留在交付物里）】'];
  lines.push('- 这一稿里有 ' + pend.length + ' 处明确标了「待确认」的点；我没有擅自补全、也没有替你把它们写成确定说法：');
  for (const it of pend.slice(0, 12)) {
    const loc = it.file ? ('《' + baseName(it.file) + '》' + (it.line ? ('第 ' + it.line + ' 行') : '')) : '';
    lines.push('  - ' + (loc ? loc + '：' : '') + clip(it.evidence || it.msg, 80));
  }
  if (pend.length > 12) lines.push('  - …… 另外还有 ' + (pend.length - 12) + ' 处');
  lines.push('- 待确认事项已保留在交付物中，我没有擅自补全或替您确认这些内容。');
  if (o.writeFact) lines.push('- ' + String(o.writeFact));
  lines.push('- 这些点确认口径之后明确说"改"，我再更新；对外发布前必须先把它们闭合。');
  return lines.join('\n');
}

/** 一句话版（给 notice / 状态条用）。
 *  new51 · 需求方 2026-12-18：状态栏口径为「交付门禁未通过 · N 类问题」（不再把首个 code 塞进状态栏，
 *  明细（含 code / 行号 / 证据）进折叠详情）。 */
function gateLabel(res) {
  if (!res || !res.blockingCodes || !res.blockingCodes.length) return '';
  return '交付门禁未通过 · ' + res.blocking + ' 类问题';
}

module.exports = {
  evaluateGate, formatGateBlock, formatGatePending, gateLabel,
  getGateStats, resetGateStats, gateOn,
  levelOf, channelOf, classifyDeliverable, layerL1, layerL2, layerL3, layerL4, layerL5,
  loadLedger, pickFacts, factIsValid, clip,
};
