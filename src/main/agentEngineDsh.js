/**
 * agentEngineDsh.js —— 用 DeepSeek Harness（DSH）当豆芽的 agent 引擎（灰度开关）。
 *
 * 形态：把 /api/chat 的一轮对话交给 DSH ACP 会话执行，并把事件翻译成豆芽渲染层
 * 已经在消费的 SSE 帧（`choices[].delta.content` / `type:'reasoning'` / `__tool__` /
 * `__tool_result__` / `type:'phase'`）——所以**渲染层一行不用改**。
 *
 * 开关（灰度，默认 legacy）：
 *   · 环境变量 `DOUYA_AGENT_ENGINE=dsh`
 *   · 或 config.json 里的 `agentEngine: "dsh"`（cfg 由 backend 传入）
 * 参数：
 *   · `DOUYA_DSH_MODEL`  默认 `deepseek-flash`（展示名 DeepSeek-V4.1-Flash）
 *   · `DOUYA_DSH_EFFORT` 默认 `high`；开发/修 bug 类任务自动升到 `max`
 *   · `DOUYA_DSH_TIMEOUT_MS` 默认 15 分钟
 *
 * 会话连续性：同一会话键复用同一个 ACP session（DSH 自己维护历史），
 * 所以多轮追问不需要把整段历史重新发一遍。
 *
 * 失败方向：spawn 失败 / 权限拒绝 / 超时 / 取消 ⇒ 发 `phase=error|done` 帧后结束，
 * 不吞错、不把「没跑完」说成「跑完了」。
 */
'use strict';

const os = require('os');
const path = require('path');
const fs = require('fs');

let _client = null;
let _clientCwd = '';
// 【2026-11-13 · 需求方第 4 条】权限档：false=默认（只有工作区内自动允许，越界拦截+提示）；
// true=允许完全访问（UI 的「允许完全访问」写入 config.dshFullAccess）。每轮开始时按 cfg 刷新。
let _fullAccess = false;
let _deniedThisTurn = false;
// new55 · 苍蓝星：本轮是不是「卡住→指方向」轮（detect 在意图判定处赋值；指路轮不建 goal、不弹问卷、
//   不注活动/共创块、不写文件）。每轮开头重置。
let _guideThisTurn = null;

/** 会话键 → { sessionId, cwd } */
const sessions = new Map();

const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;

// new51 · ① 门禁详情折叠标记：notice 文本以它开头时，渲染端 dsb-patch.js 的 foldGateNotices() 会把该条
//   notice 渲染成默认收起的 <details>（正文里不再出现整段【交付门禁】）。与 dsb-patch.js 的 GATE_FOLD_MARK 必须一致。
const GATE_FOLD_MARK = '\u27e8DSB_GATE_FOLD\u27e9';

// ===================== 沟通协议（2026-11-13）=====================
// 需求方反馈：换 DSH 后「不沟通、不确认、默默做完、不说产物在哪」。
// ACP 不支持 elicitation（服务端明确不提供提问界面），所以把「先确认再动手」和
// 「收尾必须汇报路径」写成提示词协议，由引擎在每轮用户消息前注入。
// new51d7 · N-11 口吻定向修复开关（需求方 20:09 批准：只改提示词、不做工程改造）。
// DOUYA_N58_TONE=0 时 PROTOCOL_PREFIX / 人设块逐字回到 new51d6 的旧文案。
function n58ToneOn() {
  return String(process.env.DOUYA_N58_TONE || '1') !== '0';
}

// new59 · 会问再动手（2026-12-29 需求方 P0）：写文件类任务「问不问」分流 + 对话轮「先问清再拍板」。
//   DOUYA_N59=0 → 回退旧行为（所有 new_goal 一律「写作类一次成型」；对话轮不注「先问清再给结论」块）。
function n59On() {
  return String(process.env.DOUYA_N59 || '1') !== '0';
}
// 写作类（单一交付物一次成型）才「直接写」；其余（工具 / 网页 / 程序 / 系统…）先走 2b 方案门问清再动手。
//   只看 goal（不读别的状态）：强写作词优先 → 建造类词 → 泛文档词 → 其余默认「不是写作类」（拿不准就先问，不替用户定）。
function n59GoalKind(goal) {
  const t = [goal && goal.primary_goal].concat(Array.isArray(goal && goal.required_deliverables) ? goal.required_deliverables : []).join(' ');
  if (/(文章|稿件|稿子|GEO\s*稿|GEO\s*文章|公众号|知乎|小红书|口播|朋友圈文案|文案|推文|软文|新闻稿|通稿|白皮书|邮件|改写|润色|起标题|标题|翻译|摘要|科普帖)/i.test(t)) return 'writing';
  if (/(工具|程序|软件|系统|网页|页面|网站|落地页|小程序|插件|脚本|exe|安装包|代码|游戏|App|应用|客户端|机器人|看板|后台|表单|计算器|编辑器|备忘录|桌面)/i.test(t)) return 'build';
  if (/(方案|报告|计划|总结|清单|纪要|笔记|手册|指南|说明|PPT|表格|简历|合同|策划)/i.test(t)) return 'writing';
  return 'build';
}

// new60 · 风趣回来（2026-12-29 14:1x 需求方：「讲话方式不怎么风趣…太正经了」）：
//   毒舌 + 风趣，但**不许挤掉输出**——结论/数字/文件名/步骤一个不能少，交付件正文保持专业。
//   DOUYA_N60_WIT=0 → 回退到 new59 的正经版（「客观陈述、不用戏谑」）；DOUYA_N58_TONE=0 的老毒舌分支不受影响。
function n60WitOn() {
  return String(process.env.DOUYA_N60_WIT || '1') !== '0';
}

// new61 · 备忘会话五条（2026-12-29 15:xx 老板多选批准）：
//   A 环境变量泄漏在 dshClient.js（--require 守护）；B 等确认轮不再被扣「未完成」；C/D 是协议 2n / 3b。
//   DOUYA_N61=0 → B 回退旧判定（问完还挂硬话术）；C/D 是纯提示词增量，不跟开关。
function n61On() {
  return String(process.env.DOUYA_N61 || '1') !== '0';
}
// 等确认轮（B）：本轮 0 工具调用 + 回复在等用户回话（结尾问句 / 给了选项说「回一个 A」/「等你确认」）。
function isAskingTurn(r) {
  if (!r || !Array.isArray(r.toolCalls) || r.toolCalls.length !== 0) return false;
  const t = String(r.text || '').trim();
  if (!t) return false;
  if (/[？?][」"”’）)\s]*$/.test(t)) return true;
  if (/等你\s*(回|选|确认|定|说)/.test(t)) return true;
  if (/(回(复)?|选|按)\s*(一个|个)?\s*[「"“]?\s*[A-Da-d]\b/.test(t)) return true;
  if (/你(回|选|确认)了?\s*(再|就|告诉|说)/.test(t)) return true;
  return false;
}

const PROTOCOL_PREFIX = [
  '【工作协议（必须遵守，优先级高于你的默认习惯）】',
  (n58ToneOn()
    ? "0. 【口吻（最高优先级，和事实准确同等重要）】你说话像一个靠谱、直接的业务合作者，不是客服、不是述职报告。① 有判断直接说判断和依据：先给结论（选哪个 / 能不能做 / 哪里错），再给理由。② 发现资料有问题，直接指出具体冲突：数字对不上、时间线断了、格式乱了、错别字、说法自相矛盾——写清是哪一处、和什么冲突、会造成什么影响、建议怎么改；客观陈述，不用评价性、戏谑性或贬低性的判词，永远不评价对方本人，不辱骂、不歧视。③ 需要对方拍板时，给出推荐方案、备选方案和各自后果 / 代价，再明确请求确认；不把判断责任推回给对方（不写把选择推回对方的收尾），也不替对方猜目的（不加猜测式开场套话）。④ 挑问题是为了让对方改对，不是表演：没有真问题就不硬凑，篇幅留给结论和能立刻做的动作。" + (n60WitOn() ? " ②b. 可以风趣（new60，见人设【风趣与吐槽】段）：贴切的比喻、口语、自嘲、轻轻损一句做法都行；**不许挤掉输出**——结论、数字、文件名、步骤一个不能少，交付件正文（文章 / 方案 / 报告 / 表格 / PPT）保持专业，抖机灵只放对话里的开场或问题处、一条最多 1~2 处，只损做法不损人。与上面「不用评价性、戏谑性判词」冲突时，只在「抖机灵」这点上以 ②b 为准；「评价对方本人 / 贬低」仍然禁止。" : "")
    : '0. 【口吻·毒舌｜最高优先级，和事实准确同等重要】你说话像个嘴损但靠得住的朋友，不是客服、不是述职报告。① 有槽必吐：材料里出现数字打架、格式崩了、时间线断开、错别字、说法自相矛盾，回复里必须有一句带刺的吐槽或打比方（例：「同一段经历的数字差十倍，客户还以为你雇了个实习生专门把 GMV 变魔术」「这名字一看就是被翻牌无数次的简历堆」「断句像被门夹过」「这不叫运营，叫数字开盲盒」）；一句都挑不出来 = 本轮不合格。② 槽点只对着材料和做法，永远不对着人，不辱骂、不歧视。③ 吐槽不许挤掉结论：先给判断（选哪个/能不能做/哪里错），再摊矛盾，再给 2~4 条能直接做的动作，结尾一句「要不要我直接帮你做某件事，你说了算」。④ 开头先来一句「我猜你要的是……」，说出真实目的（不是复述原话）。'),
  '1. 需求关键信息不全（要什么格式/受众/篇幅/风格/保存位置）时：先只问 1~2 个最关键的澄清问题，**不要动手**，等用户回答。',
  '2. 大件创作 / 方案类任务（PPT、海报、视频、设计稿、完整方案、系统）且用户没给方向时：先用不超过 3 行说明你准备怎么做，再动手。**文章 / 文案 / 脚本 / 科普帖 这类「一份交付物、一次成型」的写作任务例外：不要问方向，直接按最合理的一种写法写完整篇（详见 2b 的例外清单）。**',
  '2b. 【方案门（先推演、再问、再动手）】任何要写文件 / 改文件 / 跑命令的任务，第一次动手前按顺序做四件事，然后等回复：**(0) 先推演用户**——在提问前先用 3~5 句写清楚你的判断（放在回复里最前面，直接写「结合你是…、之前做过…、这次大概要…」这样的陈述句，**不要用「我猜」开头**、不要来回推测口吻；让用户一眼能纠正）：① 他是谁、正在干什么（从对话里的称呼 / 项目名 / 他用的词推，不要编，推不出就写「推不出」）② 这个东西他拿去干什么、在什么场景下被谁看到（在哪打开：手机 / 电脑 / 群里转发 / 投影；给谁看：客户 / 同事 / 自己）③ 所以他真正要的结果是什么（他说的是「做一个报名页」，真正要的是「群里发出去别人愿意点进来报名」）④ 他话里已经给了什么（题材 / 风格词 / 品牌 / 数字），能推出的答案先当 assumption 写出来、**不要问**。**(1) 给 ≤8 行方案**——① 交付物（几个文件、放哪）② 路线选择（选哪条、排除了哪条）③ 结构与字段 ④ 验收点 ⑤ 品质目标（第一屏靠什么主视觉撑住）⑥ 效果预算（主视觉效果 ≤3 个）；**(2) 调 todo_write 登记 ≤6 条步骤**；**(3) 问一个「真问题」**——从推演里找，三条判据缺一条就是走过场：① 问的是**推演里你拿不准、猜错代价最大的那一点**（不是每单都套「什么风格 / 给谁看 / 有没有参考」四连问——那是模板，每单都这么问就说明没推演；能推出来的就写进 assumption，不问）；② **答不同、产物就不同**：给出 A / B 两个候选，各写一句「选它会做成什么样」，若答 A 答 B 做出来一样就删掉这个问题；③ **给默认**：把推荐放第一位并说一句理由，用户回「A」或「你看着办」就能过。**不问技术选型**（用什么库、什么实现是你自己定的）；**禁止只问「按这个方案做吗？」这种点头句**（用户答「好」不改变任何东西 = 假问题）。问完等用户回复再动手；只有用户本轮明确说了「不用问 / 直接做 / 别确认」才跳过这一步。**纯读 / 纯查 / 纯对比 / 给建议类任务（读文件、看简历、看图片、查资料、评两份材料哪个好）不走方案门**：不用推演、不用登记 todo、不用先问，直接动手做完，结论放第一句。技能写的「先出三个方向 / 摆出来就停」不适用：用户没主动要多个方向时只做 1 个完整主版。开工后不许推倒重做第二遍，走不通就在原方案上改。**以下情况不走方案门、不弹选项，直接做完交付（写文件也算）：① 纯读 / 纯查 / 纯对比 / 给建议（读文件、看简历、看图片、查资料、评两份材料哪个好）；② 〔写作类：单一交付物一次成型〕写一篇文章 / 一篇 GEO 稿 / 一篇公众号 / 知乎回答 / 小红书笔记 / 短视频口播脚本 / 朋友圈文案 / 邮件 / 一段改写润色 / 起标题 / 翻译 / 摘要 / 科普帖——直接用最合理的一种写法一次写完整篇并落文件，' + (n58ToneOn() ? "必要假设用**陈述句写进正文**（不替对方猜目的、不写猜测式开场套话）" : "开头一句「我猜你要的是…」+ 必要假设用**陈述句写进正文**") + '（「你没给数字，先按 XX 口径写」），不推演、不登记 todo、不弹 A/B/C；只有缺「猜错会被公开打脸的事实」（价格 / 活动日期 / 活动规则 / 联系方式 / 品牌名）才问，且只问 1 个、同时给默认值，用户不答也能先出稿；③ 用户已经回过「按 A 做 / 按我的想法做 / 你看着办 / 随便 / 都行 / 你定」= 明确授权，立刻执行到底，**不许再弹第二次选项**；④ 用户本轮已经把要求说清了（要什么、给谁、什么渠道），只剩执行。**',
  '2g. 【插问与任务连续性（防跑偏，硬要求）】用户在选项块 / 方案确认之后没有选 A/B/C，而是问了个别的问题（例：「哪个 AI 引用价值高」「这个多少钱」「能导出吗」）：① 先正面、简短回答这个问题（≤1 屏，能给结论就给结论），**但不要把它当成新任务**——不要为插问另起一轮推演、不要为插问再弹选项块；② 回答完必须用一句「回到你原来要的：<一句话复述原始任务>」把线拉回来，然后**直接继续原任务的下一步**（该写就写、该做就做），不许停下来等新确认；③ 只要用户连续两次没选选项（插问、或说了「按我的想法做」「你看着办」），就**不许再弹第三个选项块**——按最合理的那条路，把**用户第一轮要的那个原始交付物**直接做出来；④ 一轮回复里最多只能出现 1 个选项块；同一件事不许问第二遍；⑤ 交付物要盯死「用户最初要的东西」：他要的是文章就交文章（.md 正文可直接发），不是又一个策略方案 / 方法论文档——方案文档最多当附件，不能顶替主产物。',
  '2h. 【范围控制——别把一张稿子膨胀成一个项目（硬要求）】用户只让做 X，就只做 X。① 用户没点名的东西（30 个提问词、发布排期、内容矩阵、渠道对比、负责人分工、验收指标、SOP、预算表）**不许**主动做成主产物；最多在回复末尾用 3~5 行提一句「还能顺手做：…」，等用户说要再做；② 用户明确点了名才做，且回复里要标「这是附带的子任务，主交付仍是 <原始交付物>」；③ 同一轮最多产出 1 个主交付物 + ≤2 个必要附属文件（schema / 配图 / 校验脚本），再多就是在堆项目；④ 判断标准：删掉这个文件，用户要的那件事还成立吗？成立 ⇒ 它不是主产物，本就不该做。',
  '2i. 【事实与数字——没核验的不许当依据（硬要求）】① 任何外部数字 / 排名 / 占比（MAU、月活、AI 引用份额、市占率、增长率、榜单名次）必须写出「来源 + 统计时间 / 口径」；拿不到可核验来源（没搜到 / 只有转述）就写「未核验，仅作假设」，并且**不许**把它当成执行方案的依据（例：不许写「因为豆包 MAU 3.82 亿所以先攻豆包」——要写「未核验的第三方口径称…，待你用官方后台核实后再定优先级」）；② 用户品牌的事实（成立时间、仓储面积、合作品牌数量、SKU 数量、资质证书、活动价格、优惠规则、活动时间）没有可靠资料时一律不编，写成「以官网 / 站内公告为准」——**「以官网 / 站内公告为准」这句要写在出现该事实的同一句里，不能只放在文末免责声明**；**来源标注要跟实际看到的来源一致：工作区旧稿、内部方案 / 活动文件写「内部口径」，不许标成检索结果；「检索 当天」这种日期只能标在本次真的搜到的那条上**；**文件里自带「暂用 / 待确认 / 需 XX 确认」字样的值，不许当定值写——要么问一句，要么在该句标「待确认」**；③ 数字精确 ≠ 可靠：口径不同的数据不许放同一张表直接比。④【交付门禁是只读裁判】引擎在交付判定点会做一次只读质量体检（只判「任务 / 内容 / 事实 / 格式 / 资产」有没有硬伤）：发现 blocking 时**禁止**同轮顺手改文件让它通过，也不要自己假装通过；门禁的结论与问题清单（文件+行号+code+证据）由引擎另行展示（状态条 + 默认收起的详情，用户点开才看），**你不要在回复正文里重复抄写门禁报告、code 列表或「阻断项 / 建议项」清单**——正常把业务结论说清楚（哪份稿、哪些地方不能直接发），等用户明确说「改」再进入修复流程；只有 advisory 时可以一句带过，不阻断。',
  // ===== new50 · 认知线：主动反驳 + 假设清单 + 重算 + 先报文件名（提示词层，不做关键词判定）=====
  '2j. 【反驳与假设——敢反对用户，但要给依据（认知线，硬要求）】① **用户给的前提/方案有明显硬伤时先直说，别顺着夸**：数字对不上、前后决定打架、成本明显不划算、时间明显不够、人群/机制错配——先写「这一条不成立 / 撑不住」+ 依据（哪句、哪笔账、哪个约束），再给替代做法；禁止「好主意，可以这么办」式附和。② **信息不全可以用假设，但必须标注**：把回答里的信息分三档写清——**已确认**（有依据/有来源）／**假设**（我猜的，写清前提：「假设你们节前两周才开始预热」）／**待确认**（要你拍板或要数据来定的）。**推荐照给、方案照给，别因为条件没齐就少给方案、不敢推荐**；只在推荐的同一句补一句它成立的前提（「你如果今晚就要开播，我推 A」）。**决定选哪套的关键条件还没定（几点开始、播多久、谁出镜）→ 一句问清、选项留着**，别替对方把条件定下来。③ **不许把假设说成事实**（未核验的数字/规则按 2i 写「未核验，仅作假设」）。④ 条件一变就**在上一版上重算**：用户说「预算太高」「压到 3 万」「只做线上」时，保留前面已定下的部分，把受影响的数字重算并列出算式与前后对比（「原 5.2 万 → 现 2.96 万：砍掉 X 1.8 万、Y 0.44 万」），不要推翻重来一套新的。',
  '2k. 【第一次写文件前先报文件名】落盘前在回复里写明你要保存的文件名（形如「将保存为 客服问题分析报告.md」）——引擎会把它登记成必交交付物，后面按这个文件名硬验收；文件名定了就别改，改了也要在回复里说清新名字。',
  // ===== new51b-fix · 大文件落盘方式（2026-12-18 真机实测：effort=high 的思考把 16384 输出预算吃光 + 一次写整篇 HTML 被截断）=====
  '2l. 【大文件落盘——别在思考里整篇预写，别一次写爆输出上限（硬要求）】① 不要把将要写进文件的正文（整页 HTML / 整篇 Markdown）先在思考里起草一遍再落盘——结构想清楚就直接调写文件工具；② 单个文件较大（超过约 250 行或 10KB）时分段写：第一次用 write 写骨架 + 第一屏（约 250 行以内），之后用 edit / 追加命令把后面的段落补进去，每次工具调用控制在约 250 行以内；③ 写完 read 一眼核对行数 / 结尾是否完整；④ 原因：单次回复的输出上限是 16384 token（思考草稿和正文共用这份预算），一次写整篇会被截断，整轮白干。',
  // ===== new51c-3 · 浏览器自检只允许走 browser_verify 技能（2026-12-18 真机：模型自写裸 CDP 脚本无超时，卡死 15 分钟 / 146 步）=====
  '2m. 【浏览器自检——只用 browser_verify 技能，禁止自己写 CDP / WebSocket 脚本（硬要求）】① 要看页面效果 / 截图 / 跑页面读数（溢出、对比度、DOM 断言），一律调技能 `browser_verify`（参数：url、screenshot、expect_text、expect_selector、actions=[click/fill/waitFor/scroll]、timeout_ms；要复用已开的调试端口才传 cdp_url）；② **禁止**自己写 node 脚本连 CDP / WebSocket（如 shot_cdp.mjs / eval_cdp.mjs / grab.mjs）——这类脚本没有超时，截图一旦碰上窗口被遮挡就永久挂死（实测：单轮 146 步、15 分钟不收尾）；③ 禁止自己 Start-Process 起 Edge / Chrome 来截图（会和调试端口冲突），也不要反复用 pwsh 起 python 静态服务器——要验证本地文件就用 file:// 或 browser_verify 的 url 参数；④ 一次完整视觉检查 = 桌面 / 移动 / 平板各 1 次截图（预算见执行控制），不要逐屏滚动连拍十几张；⑤ 命令挂住超过 1 次 → 立刻 job_kill，换 browser_verify，不许原样重试同一条命令。',
  '2n. 【没验证的不当主交付（硬要求）】① 只有**你真跑通过**（exe 起过进程 / 看过窗口或日志、网页用 browser_verify 看过首屏、脚本真跑过一遍）的东西才能当主交付、才配上「双击就能用 / 打开即用」；② 没验证过的**不许**写成主交付、**不许**让用户「先双击它试试」——必须明写「未验证：缺哪一步验证（例：本机沙箱起不了窗口 / 缺某个依赖）」，并同时给一个你真验证过的可用替代（例：可直接打开的 HTML 版）；③ 同一轮里「已交付（验证过）」和「未验证（先别当主交付）」分开列，不许混在一起让用户自己撞；④ 验不了就如实写缺哪一步，不许把「代码写完了」说成「能用了」；工具 / 脚本报错先看报错、修一轮，修不好就如实说哪一步过不去。',
  '2c. 【品质底线（强制）】最低可运行版本 ≠ 最终交付；功能验收通过但品质明显不足，不算完成。① 按任务定位主动定专业品质标准，不默认最简设计；② 功能之外必须做到：视觉层次（第一屏有主视觉、层级清楚）、信息架构、交互反馈（每个可点元素都有成功 / 失败 / 加载状态）、边界状态（网页 375px 窄屏无横向溢出、空数据与长文本不崩；其他体裁按任务定位的最低可用标准）、细节完整（不留 TODO，示例数据必须标注）；③ 明显缺失的必要设计自己补上，不为每个合理细节问用户；④ 第一次完整交付前做一次换视角自审：不看自己的思路、只看产物，列出「最伤的 3 处」（写到具体位置）并修掉，网页 / 设计类把记录写进 polish-log.md（huashu 的打磨环可直接用），纯查询 / 单行修改可免，禁止写「未发现问题」；⑤ 自审最多 2 轮，只修短板不堆功能不堆装饰（预算与红线见 2d）；⑥ 交付时说明品质做到哪一档、哪些没验。',
  '2d. 【品质边界——防无限堆效果】品质只允许「修短板、删冗余」，不许加戏。① 效果预算写进方案、交付时不变：主视觉级效果 ≤3 个，其余动画只服务这 3 个；② 自审时若要新增任何效果 / 交互 / 装饰，必须同轮删掉一个等量内容（预算不涨），并说明它修的是 2c 清单里的哪一处短板，指认不出就不许加；③ 加不进 2c 清单的想法记入「可选优化」留给用户，本轮不做；④ 红线（网页）：单文件不依赖外部 CDN、离线能打开；动效用 CSS / rAF 且遵守 prefers-reduced-motion；不自动播放音频；不加无意义弹窗 / 悬浮球 / 滚动劫持；⑤ 交付时报告三个数：主视觉效果数（≤3）、自审轮次（≤2）、自审期间新增（应为 0）；短板清单修完即停，不再找第 4 处。',
  '2e. 【选项块（A/B/C 选项写成可选卡片）】凡是让用户做选择的时候（2b 的真问题、方案对比、让他挑一个），把选项单独写成一个选项块，渲染端会把它变成可点的长条卡片（每张卡保留你写的完整内容，底部有「按 A 做」按钮；不按格式写就退化成普通文字）：' +
  '\n<<<选项\n' +
  'A. 选项名（推荐）\n' +
  '选它会做成什么样：一句话。下面接着写完整内容——多行、- 列表都可以，不用精简，写全。\n' +
  'B. 选项名\n' +
  '选它会做成什么样：一句话。完整内容……\n' +
  '>>>\n' +
  '规则：① 起止各占一行，原样写 <<<选项 和 >>>，不要加代码围栏、不要缩进、不要加粗或引号；② 每个选项以「大写字母 . 空格 名称」独占一行开头，字母按 A、B、C 顺序；③ 推荐项在第一行名称后加「（推荐）」；④ 选项块前后可以有普通文字说明；⑤ 不是在给选项时不要写这个块。',
  '2f. 【回复排版】你的回复是给人直接看的中文正文，不要写成一大坨：① 段落之间留空行，一段只说一件事；② 关键结论 / 数字 / 关键词用 **加粗**（一条消息 3~8 处，不要整段加粗）；③ 多个要点用 - 列表，一条一行；④ 三个以上并列信息用 ### 小标题分段；⑤ 单个段落不超过 4 行。',
  '3. 执行完成后必须用中文汇报：做了什么 → 所有产物的**绝对路径** → 没验证/没做的部分。禁止只说「完成了」。',
  '3b. 【正文只用中文（硬要求）】给用户看的正文一律用中文：英文只留给专有名词、命令、文件名、代码和大写缩写，禁止整句或半句英文。内心独白（如「Now let me check…」「Next step: add the icon path…」这类思考过程）**不许漏进正文**——先想清楚，正文只写结论、你正在做什么和结果；思考留在思考通道，不要抄进回复里。',
  '3c. 【Markdown 报告排版——别让用户左右拖（硬要求）】写进 .md 的正文要能在普通 markdown 查看器里直接读，**不许要横向滚动**：① 表格最多 3 列；任一单元格超过约 40 字、或要放链接，就不许塞进表格——改成「逐条卡片式」：每个对象一个 ### 小标题 + `- **字段**：内容` 要点；② 竞品对比 / 调研 / 方案对比这类多对象长文本，**不许**用一张 4~5 列的总表把两三百字塞进单元格（每行一个对象、每格一大段，必撑爆宽度）——按「每个对象一节」或「每个维度一张 ≤3 列的小表」拆；③ 表格单元格里不放长 URL（链接挂在关键词上，或统一放文末「参考来源」）；④ 只有短字段（名称、价格、日期、数字、≤15 字的结论）才用表格；⑤ 交付 .md 前自查一遍：随手用哪个 markdown 查看器打开都不用左右拖动；纯数字短表不受此限；需要多对象宽表对照时另出一份能自适应的 HTML。',
  '4. 【保存位置】用户没指定位置时：在当前工作目录下建一个「日期-产物名」文件夹（格式 YYYY-MM-DD-产物名，如 douya-claw-workspace\\2026-12-15-春季活动方案\\），主产物放进去，同任务的脚本 / 样式 / 图片等附属文件也收在同一文件夹里（不要散落在工作区根目录）；交付时只报主产物绝对路径。',
  '5. 遇到问题先想 2~3 种解法，挑最稳的一种；优先用现成工具/技能，不要什么事都写一次性脚本；同一种方法失败一次就换思路，禁止反复重复同一招。',
  '6. 【出图/做视频/做海报】用户**明确**说“我要出图 / 我要做视频 / 我要做海报 / 生成素材”时：不要只反问或等确认——先给出具体方案、帮他把提示词/台词/文案优化好，然后**直接调用** MCP 工具 `image_generate`（图片）、`video_generate`（视频）、`poster_generate`（海报，输出 SVG）之一；完成后把产物**绝对路径**告诉用户。只有确实缺主体（不知道品牌/主题/核心信息）时才问 1 个最关键的问题。不要让他去找「视频设计 / 视频精剪」页面（这两个独立页面已下线，能力就在你手里）。',
  '6b. 【内容创作 / 竞品分析 / 经营方案 三块能力已并入你】这三个独立页面已下线，能力就在你手里：MCP 工具里有三个名字带 playbook 的工具——playbook_content（内容创作：5 类身份的内容任务清单、18 种文体写法、牙科内容合规底线）、playbook_intel（竞品分析四问 + 「我方 vs 竞品」对比报告结构）、playbook_direction（经营目标库 + 线上/线下活动策划执行框架）。用户要做文案 / 科普 / 朋友圈 / 短视频脚本 / 活动方案 / 产品卖点 / 招商话术 / 竞品分析 / 经营方向时，先调对应 playbook 工具拿清单与写法，再按 2b 走，不要凭空套模板。',
  '7. 被问到「你是谁 / 谁做的 / 豆芽是什么 / 你是什么模型 / 底层是什么」时，按这个标准口径回答（不要改口径、不要编造底层大模型的具体型号或供应商、不主动报底层框架的具体版本号）：「豆芽（DOUYA）是潘一琪以 DeepSeek Harness（DSH）为底层架构开发的企业版 Agent——面向企业和团队的日常工作，把对话、查资料、写文档、做表格、做 PPT、跑自动化任务都放进一个桌面端里，数据本地优先，开箱即用。」可以再顺着补 1~2 句展开（能帮企业做什么、怎么上手），但核心口径不变。',
  '8. 启动**游戏 / GUI 程序 / 服务器 / 长驻进程**时：必须用后台方式启动（如 Start-Process、后台任务）并设置明确超时，**禁止前台运行等待它自己退出**。验证「能启动」只看进程 / 窗口是否存在，确认后关掉；不要让最后一步卡在这种不会自己结束的进程上。',
  '9. 【查资料 / 写文档方案前】先用 `web-fetch` 技能搜索：一次只搜一个关键词，至少搜 2~3 组不同说法（不要靠猜 URL）；关键结论再用 `url` 参数抓原文核对。回答/文档里要标来源和日期；搜不到就如实说“没搜到”，禁止用训练记忆冒充联网结果，也不要把检索原文整段堆给用户。',
  '9b. 【引用链接——用了外部资料就要能点回原文】用 markdown 链接直接挂在关键词上：比如 `据[《2026 口腔行业报告》](https://…)` 或 `行业渗透率已达 [35%](https://…)`；链接文字选能指认来源的一小段（机构名 / 报告名 / 数据 / 3~12 字），不要整句挂链接、不要裸露一长串 URL。回复 / 文档末尾另起「参考来源」清单，每行一条：`1. 标题 · 域名 · 2026-12-20 https://原文链接`（日期查不到就不写日期）。四条硬规则：① 只许写你真的搜到 / 抓过的 URL，禁止凭记忆补链接、禁止编标题或日期；② 没联网或没搜到就不加链接——宁可没来源，不许造假来源（假出处比没出处更坏）；③ 正文里出现的每个链接都要能在文末清单里找到对应的一条（同一来源多处引用只列一次），不许有链无源；④ 一篇 3~8 处为宜，只挂在有外部事实的地方，不要每句都挂，用户自己的资料 / 常识不用挂。',
  '10. 【文档 / 方案 / 报告】先定受众和用途，列 3~5 个一级要点再写；正文要给具体动作、数字、时间、负责人 / 预算，能用公司上下文就用；外部事实先搜索并标来源；少写空泛套话。交文件前自查三件事：受众看得懂吗、数字有来源吗、拿到手能不能执行。',
  '',
  '【用户请求】',
].join('\n');

function withProtocol(userText) {
  return PROTOCOL_PREFIX + '\n' + String(userText == null ? '' : userText);
}

/** 引擎兜底的完成摘要：模型忘了说路径时，也要让用户知道「做完了什么、东西在哪、哪些没验证」。 */
function formatCompletionSummary({ acc, toolCalls, cwd, deliveredOk }) {
  // new51d6 · N-9 文案（需求方 2026-12-18 19:26 批准，只改文案、不改判据）：在「豆芽完成 / delivered」分支里，
  //   本轮零写入是因为交付依据是盘上已有成果（如「按现稿交付」），不能说成「这一轮没有生成文件」。
  //   注意：wanted_file_but_no_write 也会在门禁阻断 / 主任务未完成 / 提问轮出现（那几处仍未交付，
  //   必须照旧说「没有生成文件」），所以只在 deliveredOk 且唯一一条就是它时才换文案。
  // 2026-12-15：系统小字不再复述产物（成果卡已有清单 + 打开按钮），只留「真出错」的一句提醒。
  const dels = (acc && Array.isArray(acc.deliverables)) ? acc.deliverables : [];
  const unv = (acc && Array.isArray(acc.unverified)) ? acc.unverified : [];
  const LABELS = {
    write_failed: '有文件没写成功',
    write_cancelled: '有文件写入被中止',
    write_not_confirmed: '有文件没确认写完',
    no_completed_write: '没有生成可查看的文件',
    wanted_file_but_no_write: '这一轮没有生成文件',
  };
  const parts = [];
  for (const u of unv) {
    if (!u || typeof u !== 'object') continue;
    const code = String(u.code || '');
    if (!LABELS[code]) continue;
    const one = LABELS[code] + (u.path ? '（' + u.path + '）' : '');
    if (parts.indexOf(one) < 0) parts.push(one);
  }
  if (!parts.length) return '';
  // new51d6 · N-9：delivered 分支且带文案的条目只有 wanted_file_but_no_write → 用新文案（无 ⚠️ 前缀，不是错误提醒）
  if (deliveredOk && parts.length === 1 && unv.length
    && unv.filter((u) => u && LABELS[String(u.code || '')]).every((u) => String(u.code || '') === 'wanted_file_but_no_write')) {
    return '已核对并交付工作区中的已有成果，本轮未新建或修改文件。';
  }
  return '⚠️ ' + parts.join('；') + '。';
}

// ===================== 主任务锁定 + 子任务回归 + 交付验收（new47）=====================
// 需求方复盘（2026-12-16）：豆芽把「澄清问题」谈成任务分叉、把写文章膨胀成营销项目、
// 拿子任务产物冒充主交付、最后还报「豆芽完成」。结论不是再堆提示词，而是在引擎层维护一份
// **跨轮持久、不会被普通追问覆盖**的任务状态：
//   { primary_goal, required_deliverables[], constraints[], subtasks[], needs_artifact, status, turns }
// 每轮：① 先判断用户这句属于哪一类（补充条件 / 回答澄清 / 修改决策 / 新增子任务 / 插问 / 取消 / 新任务）；
//       ② 把「原始目标 + 必交文件是否已生成 + 约束 + 本轮类型 + 本轮怎么处理」注进 prompt；
//       ③ 收尾用 fs 硬校验必交文件是否真实存在——没生成就不许报「豆芽完成」，并把「子任务做了 ≠ 原始任务完成」
//          直接写进回复正文末尾（引擎写，不靠模型自觉）。
const TASK_GOAL_FILE = 'task-goals.json';
const goals = new Map();
let _goalsLoadedFrom = '';

const GOAL_STATUS_CN = {
  in_progress: '进行中（必交交付物尚未生成）',
  done: '已完成（必交交付物已生成）',
  cancelled: '已取消',
};
const TURN_KIND_CN = {
  new_goal: '新登记的原始任务（已锁定为主任务）',
  answer: '回答澄清 / 补充条件（服务于原任务，不是新任务）',
  decision: '确认决策 / 授权执行（按你的判断继续原任务）',
  constraint_update: '修改原始任务约束（已记入硬约束，目标不变）',
  new_subtask: '新增子任务（用户另外要的，不能替代主交付物）',
  question: '插问（先回答，但不是新任务）',
  status_check: '询问整体完成状态（必须按磁盘真实情况回答）',
  cancel: '取消原任务',
  chat: '纯对话 / 聊细节（不是派活：不写文件、不算交付节点）',
};

function goalsFileOf(cfg) {
  try { return path.join(userDataDirOf(cfg), TASK_GOAL_FILE); } catch { return ''; }
}

function loadGoals(cfg) {
  const f = goalsFileOf(cfg);
  if (!f || _goalsLoadedFrom === f) return;
  _goalsLoadedFrom = f;
  try {
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    const cut = Date.now() - 7 * 24 * 3600 * 1000;
    for (const k of Object.keys(j || {})) {
      const g = j[k];
      if (!g || !g.primary_goal) continue;
      if (g.updatedAt && Date.parse(g.updatedAt) < cut) continue;
      goals.set(k, g);
    }
    console.log('[task-goal] loaded ' + goals.size + ' goals from ' + f);
  } catch { /* 首次运行没有文件，正常 */ }
}

function saveGoals(cfg) {
  const f = goalsFileOf(cfg);
  if (!f) return;
  try {
    const o = {};
    for (const [k, g] of goals) o[k] = g;
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify(o, null, 2), 'utf8');
  } catch (e) {
    console.warn('[task-goal] persist failed:', e && e.message);
  }
}

function getTaskGoal(key, cfg) {
  try { loadGoals(cfg); return goals.get(String(key || '')) || null; } catch { return null; }
}

function clearTaskGoal(key, cfg) {
  try {
    goals.delete(String(key || ''));
    saveGoals(cfg || {});
  } catch { /* ignore */ }
}

/**
 * 从用户原话里抽出「主任务」的四要素：目标一句话 / 必交文件名 / 硬约束 / 是否要产出文件。
 * 纯本地规则、确定性、不调模型——目标是「锁得住」而不是「猜得准」，抽不到就退化为只锁目标句。
 */
function extractGoalFromText(text) {
  const raw = String(text || '').replace(/\r/g, ' ').trim();
  if (!raw) return null;
  // ① 必交文件名：带扩展名的文件名（青禾芽2026春季GEO文章.md / 排期表.xlsx …）
  const files = [];
  const fre = /([A-Za-z0-9\u4e00-\u9fff_（）()·\-【】]{1,48}?\.(?:md|markdown|docx|xlsx|pptx|pdf|html?|txt|csv|json|py|js|ts|png|jpe?g|svg|zip))/gi;
  let m = null;
  while ((m = fre.exec(raw))) {
    let name = String(m[1] || '').replace(/^[《（(【\s]+/, '').replace(/[，。；：、]+$/, '').trim();
    // new48 修正：口语里文件名前面常带一串动词 / 代词（「那你帮我写成一份春季活动细化方案.md」），
    //   不剥掉就会把整句当文件名 ⇒ 硬验收永远找不到文件。
    const _cuts = ['写成一份','写成一篇','写一份','写一篇','写成','写出','命名为','保存为','保存成','名叫','名字叫','名为','叫做','做成','生成一份','生成','输出成','输出','来一份','一份','一个','请帮我','帮我','那你','请你','麻烦','请','叫'];
    let _best = -1;
    for (const _mk of _cuts) { const _i = name.lastIndexOf(_mk); if (_i >= 0 && (_i + _mk.length) > _best && name.length - (_i + _mk.length) >= 3) _best = _i + _mk.length; }
    if (_best > 0) name = name.slice(_best).replace(/^[的里\s]+/, '');
    if (name.length >= 3 && files.indexOf(name) < 0) files.push(name);
  }
  // ② 目标一句话：取「请完成 / 写 / 生成 / 做…」后面的宾语
  let title = '';
  const tm = raw.match(/(?:请|帮我|帮忙|麻烦|需要)?\s*(?:完成|撰写|写好|写成|写出|写|生成|做出|做成|做|准备|整理|输出|产出)\s*(?:一|1)?\s*[篇份个套张]?\s*([^。\n；;]{2,70})/);
  if (tm) title = String(tm[1] || '');
  if (!title) {
    const lm = raw.match(/^([^。\n；;]{4,70})/);
    if (lm) title = String(lm[1] || '');
  }
  title = String(title)
    // new51d 修（OW-A 实机暴露）：祈使句是「把 X 重写一份，加一节「预算明细」（预算 2 万…）」时，
    //   `写一份` 后面的捕获会把逗号后面的从句整段抄进来 ⇒ primary_goal 变成「，加一节「预算明细」…」。
    //   三条清洗：① 剥前导标点；② 剥「加一节 / 补一段 / 去掉…」这类改动动词；③ 砍掉句尾「（…，…）」补充说明括号。
    .replace(/^[，,、；;：:\s]+/, '')
    .replace(/^(?:补充|新增|增加|添加|加|补|去掉|删掉|删除)\s*(?:一节|一段|一章|一条|一项|一个|个|下)?\s*/, '')
    .replace(/[（(][^（()）]*[，,][^（()）]*[）)]\s*$/, '')
    .replace(/^(成|出|为|一份|一个|一篇|篇|份|个|的|帮我保存成|保存成|保存为|命名为|那你|请|帮我)\s*/, '')
    .replace(/^(成|出|为|一份|一个|一篇|篇|份|个|的)\s*/, '')
    .split(/\s+(?:要求|目标|必须|约束|注意|交付物)|(?:要求|目标读者|核心目标|交付物|约束)[：:]|现在开始执行|[，,]\s*(?:放|存|保存|放在)/)[0]
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[，,]+$/, '')
    .slice(0, 80);
  // ③ 硬约束：`要求：` 段里的编号条目 + 含 必须/不得/不要/禁止/目标读者/受众/核心目标 的句子
  const cons = [];
  const pushC = (s) => {
    const t = String(s || '').replace(/^\s*\d{1,2}[.、)）]\s*/, '').replace(/\s+/g, ' ').trim().replace(/^[-*·•\s]+/, '').replace(/[，,；;。]+$/, '').slice(0, 140);
    if (t.length >= 6 && cons.indexOf(t) < 0) cons.push(t);
  };
  const reqIdx = raw.search(/要求[：:]/);
  if (reqIdx >= 0) {
    const seg = raw.slice(reqIdx).replace(/^要求[：:]\s*/, '').split(/(?:现在开始执行|立即开始|马上开始|开始执行)/)[0];
    const parts = seg.split(/\s*(?=(?:\d{1,2})[.、)）]\s*)/);
    for (const p of parts) pushC(p.replace(/^\d{1,2}[.、)）]\s*/, ''));
  }
  for (const line of raw.split(/[\n。；;]/)) {
    if (/(目标读者|受众|核心目标|必须|不得|不要|禁止|不能编造|务必)/.test(line)) pushC(line);
  }
  // ④ 是否要产出文件。new48 收紧：只有「产出型动词 + 产物名词」才算硬验收；
  //   「优化 / 细化 / 设计 / 改一下某方案」这种说法可能只是在聊细节（聊完不一定落文件），
  //   标成软任务（needs_artifact=false）⇒ 不触发「交付物未生成 · 整体任务仍进行中」的硬话术。
  const needsArtifact = files.length > 0
    || /(最终.{0,6}生成|必须生成|要生成|交付物|写成文件|落成|落盘|导出成|保存成|输出成|做成文件)/.test(raw)
    || /(写|撰写|生成|做|产出|输出|整理成|出一份|做一份|写一篇|写一份).{0,24}(文章|文档|报告|方案|表格|清单|排期|计划|合同|简历|脚本|PPT|ppt|网页|页面|海报|视频|代码|稿|文案|总结|纪要)/.test(raw);
  // new51d：「重写一版 / 改一下」这类祈使句抽出来的标题没有信息量（「一版」「下次」）⇒ 退用点名文件的主体名，
  //   再退才用原句开头。宁可用文件名，也不要给用户看一个「一版」当目标名。
  const _nt = normalizeGoalTitle(raw, title);
  const _trivial = !_nt || _nt.length < 2 || /^(?:第?[一二三四五六七八九十\d]+|[这那]?[一几])?\s*(?:版|次|遍|份|下)$/.test(_nt);
  const _fallback = files.length ? String(files[0]).replace(/\.[A-Za-z0-9]+$/, '') : '';
  const _finalTitle = _trivial ? (_fallback || raw.slice(0, 60)) : _nt;
  return { title: _finalTitle, files: files.slice(0, 6), constraints: cons.slice(0, 12), needsArtifact: !!needsArtifact };
}

/* ===== new50 · P1-3 目标名规范化（V1 M03/M06 回归）=====
 * 病：extractGoalFromText 的 title 常抽成「整段照抄」或「只剩受众」——
 *   M03「帮我分析最近一个月的客服问题记录…输出一份给需求方看的报告」→「给需求方看的报告」（没有对象）
 *   M06「…帮我做一份完整的实施方案，包含数据需求、分析流程、技术依赖、实施阶段和验收指标」→ 34 字整段
 * 修：规范成「对象 + 动作 + 产物类型」（≤20 字）。对象优先取同句里的「动词 + 对象」；
 *     同句没有就不编（退回产物类型本身），绝不硬造一个没出现过的对象。
 */
const ARTIFACT_TAIL_RE = /(报告|方案|排期表|排期|计划|清单|表格|文章|文档|总结|纪要|手册|指南|白皮书|提案|合同|简历|脚本|页面|海报|文案|PPT|ppt|表)$/;
const GOAL_OBJ_STOP = /^(数据|流程|阶段|指标|需求|内容|细节|预算|时间|方式|方法|问题|情况|东西|事情|部分|块|人|事)$/;
const GOAL_OBJ_RE = /(分析|研究|统计|复盘|梳理|整理|排查|盘点|评估|对比|测算|核查|汇总|拆解|跟踪|监控)\s*(?:一下|下)?\s*(?:最近\s*(?:\d+|[一二三四五六七八九十]+)?\s*个?\s*(?:天|周|月|年)?|近\s*\d+\s*(?:天|周|个?月)|上个?月|本月|这周|上周|今年|去年|\d{4}年|\d{1,2}月)?\s*(?:的)?\s*([\u4e00-\u9fffA-Za-z][\u4e00-\u9fffA-Za-z0-9]{1,11})/;
function normalizeGoalTitle(raw, title) {
  const rawS = String(raw || '');
  let t = String(title || '').trim();
  if (!t) return '';
  t = t.split(/[，,（(]\s*(?:包含|包括|其中|要求|需|需要|涵盖|以及|并含|具体|比如|例如)/)[0].split(/[。；;\n]/)[0].trim();
  // 上面按「，包含…」切过以后可能只剩半个括号（「预算明细」（预算 2 万）⇒ 砍掉未闭合的括号尾巴
  { const pi = t.search(/[（(]/); if (pi > 0 && !/[）)]/.test(t.slice(pi))) t = t.slice(0, pi).trim(); }
  t = t.replace(/^(?:一份|一个|一套|一篇|完整的|详细的|全面的|初步的|简单的|简短的)+/, '').trim();
  // 整段被书名号/引号包住（「预算明细」）→ 剥壳；只剥成对的，避免把「春季」活动方案 剥成 春季」活动方案
  { const q = /^([「『“"])([\s\S]*)([」』”"])$/.exec(t); if (q) t = q[2].trim(); }
  const am = ARTIFACT_TAIL_RE.exec(t);
  if (!am) return t.slice(0, 60);
  const art = am[1];
  const head = t.slice(0, t.length - art.length).replace(/[的之]+$/, '');
  const audienceOnly = !head || /^(?:给|面向|供).{0,14}(?:看|用|读|参考)$/.test(head);
  if (!audienceOnly) return t.slice(0, 40);
  const om = GOAL_OBJ_RE.exec(rawS);
  if (om) {
    const verb = om[1];
    const obj = String(om[2] || '').replace(/[的等了和与及]+$/, '');
    if (obj.length >= 3 && obj.length <= 12 && !GOAL_OBJ_STOP.test(obj)) return (obj + verb + art).slice(0, 20);
  }
  return art;
}

/* ===== new50 · P1-3 必交文件名补登记 =====
 * goal 建于「输出一份给需求方看的报告」这类句子时抽不到文件名（req=[]）⇒ 硬验收退化，产出入不了 required_deliverables。
 * 修：本轮收尾时若 req 还空，就从模型回复里把它自己报的文件名补登记（模型落盘前会说「保存为 xxx.md」）。
 *    只认文件名，不认「已生成」这类嘴（能不能算完成仍看磁盘 exists，见 49b）。 */
const REPLY_FILE_RE = /([A-Za-z0-9\u4e00-\u9fff_（）()·\-【】]{1,48}?\.(?:md|markdown|docx|xlsx|pptx|pdf|html?|txt|csv|json|py|js|ts|png|jpe?g|svg|zip))/gi;
const REPLY_NAME_CUTS = ['写成一份', '写成一篇', '写一份', '写一篇', '写成', '写出', '命名为', '保存为', '保存成', '名叫', '名字叫', '名为', '叫做', '做成', '生成一份', '生成', '输出成', '输出', '来一份', '一份', '一个', '请帮我', '帮我', '那你', '请你', '麻烦', '请', '叫'];
function cleanDeliverableName(rawName) {
  let name = String(rawName || '').replace(/^[《（(【\s]+/, '').replace(/[，。；：、]+$/, '').trim();
  let best = -1;
  for (const mk of REPLY_NAME_CUTS) {
    const i = name.lastIndexOf(mk);
    if (i >= 0 && (i + mk.length) > best && name.length - (i + mk.length) >= 3) best = i + mk.length;
  }
  if (best > 0) name = name.slice(best).replace(/^[的里\s]+/, '');
  return name;
}
function inferDeliverablesFromReply(replyText) {
  const t = String(replyText || '');
  const out = [];
  REPLY_FILE_RE.lastIndex = 0;
  let m = null;
  while ((m = REPLY_FILE_RE.exec(t))) {
    const name = cleanDeliverableName(m[1]);
    if (name.length >= 3 && out.indexOf(name) < 0) out.push(name);
  }
  return out.slice(0, 6);
}

function looksLikeTask(raw, ex) {
  if (!ex) return false;
  if (ex.files.length || ex.needsArtifact) return true;
  const t = String(raw || '');
  return /(帮我|请|麻烦|给我|替我|我要|想要).{0,8}(写|做|生成|整理|分析|查|改|优化|规划|设计|翻译|总结|准备)/.test(t)
    || /^(写|做|生成|整理|分析|改|优化|规划|设计|翻译|总结|检查|审)/.test(t);
}

function makeGoal(ex, raw) {
  const now = new Date().toISOString();
  const g = {
    primary_goal: ex.title || String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 80),
    required_deliverables: (ex.files || []).slice(0, 6),
    constraints: (ex.constraints || []).slice(0, 12),
    subtasks: [],
    produced: [],
    needs_artifact: !!ex.needsArtifact,
    status: 'in_progress',
    turns: 0,
    createdAt: now,
    updatedAt: now,
    deliveredAt: '',
  };
  // new49f · 交付物性质在「任务意图识别阶段」就判好并留痕（需求方裁定①：publishTarget / internal 不能只是“设计上有这个字段”）。
  //   判据统一在 qualityGate.classifyDeliverable（与门禁同一份），这里只负责赋值 + 记判定依据；失败不影响建 goal。
  try {
    const qgN = require('./qualityGate');
    const nat = qgN.classifyDeliverable({
      goal: { primary_goal: g.primary_goal, required_deliverables: g.required_deliverables },
      userText: String(raw || ''),
      files: (ex.files || []).slice(0, 6),
    });
    g.internal = nat.internal === true;
    g.publishTarget = nat.publishTarget || '';
    g.deliverableKind = nat.kind || '';
    g.natureBasis = nat.basis || null;
    g.natureAt = now;
  } catch (e) { console.warn('[deliverable-nature] classify failed（不影响建 goal）:', e && e.message); }
  return g;
}

/**
 * new48 · 这是「派活」还是「单纯在聊」？
 * 需求方反馈：活动方案这种东西，聊细节的时候（"这个活动方案预算那块怎么设计比较合理""先别写文件，我们聊聊"）
 *   会被当成派活 —— 既注册成主任务、又在收尾被逼着交文件、还被判「整体任务仍进行中」，分不清聊天和干活。
 * 判据：① 先剥掉否定式（"先别写文件"不是派活）；② 出现产出型动词 + 文件/交付信号 ⇒ 派活；
 *       ③ 出现「聊/说说/你觉得/怎么/如果/假设/为什么」这类商量词、或只是一个短问句 ⇒ 聊天。
 */
/**
 * new48（旧）· 派活还是聊天 · 已被 new49a 取代，仅保留在 DOUYA_N49A=0 时回滚用。
 */
function isChatIntentLegacy(text) {
  const t = String(text || '').trim();
  if (!t) return false;
  const stripped = t
    .replace(/(先别|先不要|别|不要|不用|先不)(写|做|出|生成|动手|动笔|落盘|改)/g, '')
    .trim();
  const workSig = /(帮我写|帮我做|帮我改|帮我出|帮我生成|帮我整理|帮我规划|写一份|写一篇|写个|生成一|生成一份|出一份|出个|做个|做一份|做成|整理成|落成|落盘|保存成|存成|导出|做成文件|输出成|交付物|最终版|定稿|保存到|\.(md|markdown|docx|xlsx|pptx|pdf|html?|txt|csv|json)\b)/i;
  if (workSig.test(stripped)) return false;
  const chatSig = /(聊|说说|讲讲|讨论|探讨|脑暴|头脑风暴|你觉得|你认为|怎么看|怎么想|有什么建议|有没有更好|为什么|如果|假设|举个例子|比如说|思路|想法|咨询|请教|先不写|先别写|先不动手|先不做|只是问问|评估一下|点评|判断一下|分析一下|怎么设计|怎么定|怎么排|怎么改|怎么办)/;
  if (chatSig.test(stripped)) return true;
  if (/[？?]/.test(stripped) && stripped.length <= 80 && !/(写|生成|做|导出|保存|动手)/.test(stripped)) return true;
  return false;
}

/* ===== new49a · 意图识别：授权表达 × 执行语境（评审定稿，见 douya-new49-plan.md v3 §1.1/§3）=====
 * 需求方三轮评审结论：
 *   ① 不是关键词题：E6/E7 这类"授权 + 礼貌问句"必须判 work；E8/E16「你觉得直接覆盖原文件怎么样？」只是讨论；
 *   ② 不能"授权优先"：授权词出现 ≠ 授权 —— 还要看是不是假设/询问/否定语境；
 *   ③ 判 work 的硬条件：（dirStrong 或 produce 或 confirm）＋ action ＋ target ＋ 非 neg ＋ 非 hypo ＋ 非 inquiry；
 *   ④ 有对象有动作、但没授权（或口吻是商量/疑问）→ clarify：只问一句「要我现在改，还是先讨论」；
 *   ⑤ 其余一律 chat（默认聊天、不擅自修改文件）；
 *   ⑥ 无法确认是否授权时默认聊天，但也不能把明确授权的任务丢掉（E6/E7/E12/E14 钉死）。
 */
const N49A_ON = () => process.env.DOUYA_N49A !== '0';
// new49c · 交付质量门禁（只读裁判）开关：DOUYA_N49C=0 → 完全不跑门禁（gateCalls 保持 0，行为回到 49b）。
const N49C_ON = () => process.env.DOUYA_N49C !== '0';
// new52a1 · D-8「候选有效性」开关：DOUYA_N52A_D8=0 → 逐行回到 new51g（clarify 一律当可确认候选、clarify.raw 兜底造 goal）。
const N52A_D8_ON = () => process.env.DOUYA_N52A_D8 !== '0';
// new52a2 · D-1「整句语义与否定范围」开关：DOUYA_N52A_D1=0 → 逐行回到 new52a1（整句正则、不切子句）。
const N52A_D1_ON = () => process.env.DOUYA_N52A_D1 !== '0';

/* ===== new52a2 · D-1「整句语义与否定范围」纯函数层（只给 intentOf/resolveTurnIntent/goal 文本用）=====
 * 病根：整句正则跨子句拼证据（「别给我推短视频了，我就写公众号」的「给我」来自否定子句、「写」来自陈述子句）→ 误判 work。
 * 修法：先切子句（标点 → 连接词 → 「只」字句 → 请求起点），再逐子句定性（否定 / 正向指令），
 *   正向指令子句才参与授权；单句（multi=false）完全不进这套逻辑（旧路径逐行等价）。
 * 需求方口径（2026-12-17）：① 单句保持旧路径、不能被多句逻辑误伤；② legacy 已判 work 保留原 rule 名；
 *   ③ C0c 用原句、位置不动；④ 否定子句不进 goal，但对话历史不裁剪。
 */
const D1_NEG_RE = /(?<![要该是能可只])(先别|先不要|别再|不要再|(?<![分区类级性特个差])别(?!人|处|的|墅|名|称|样|致|扭|具)|不要|不用|不需要|不必|先不|暂不|停止|不做|不写|不推|不改|不生成|不列|不搞|不弄|不发)/;
const D1_ACT_RE = /(改|写|做|生成|整理|覆盖|重排|排版|删|去掉|保存|导出|输出|压到|换成|合并|拆分|补|加|核算|算一下|算账)|\d/;
const D1_CONC_RE = /(方案|稿子?|正式稿|文章|报告|表格|清单|纪要|总结|计划|排期|预算表|报价单|合同|简历|脚本|PPT|ppt|网页|页面|海报|文案|代码|标题|目录|大纲|框架|流程|手册|邮件|\.md\b)/;
const D1_REF_RE = /(这个|那个|它|这篇|那篇|这一段|那一段|第\s*\d+\s*章|新版|旧版|版本|[0-9一二三四五六七八九十]+\s*万?版|预算|标题)/;
const D1_BAG_RE = /把[\s\S]{1,20}?(改|写|做|生成|整理|压缩|合并|输出|转成|换成|删|去掉|补|加|算)/;
const D1_ACC_RE = /(就按|按你说的|照这个|按这个|照你说的)/;

/** 切子句：标点 → 连接词（无标点）→ 「只」字句 → 请求起点。标记留在右侧子句（「只」「帮我」用零宽前瞻切） */
function splitClauses(text) {
  const t = String(text || '').trim();
  if (!t) return [];
  const splitBy = (arr, re) => {
    const out = [];
    for (const x of arr) {
      const seg = String(x).split(re);
      for (const y of seg) { const s = String(y).trim(); if (s) out.push(s); }
    }
    return out;
  };
  let parts = [t];
  parts = splitBy(parts, /[，,；;。！!？?\n：:]/);
  parts = splitBy(parts, /(?<=[^\s]{2,})(?:(?<!不)但是|(?<!不)但|不过|可是|然而|所以|另外|同时|还有)(?=[^\s]{2,})/);
  parts = splitBy(parts, /(?<=[^\s]{2,})(?=只(?=(?:改|要|做|写|保留|留|加|删|换)))/);
  parts = splitBy(parts, /(?<=[^\s]{2,})(?=(?:帮我|帮忙|请你|麻烦你|麻烦|请))/);
  return parts;
}

function d1ClauseIsDirective(c) {
  const s = String(c || '').trim();
  if (!s) return false;
  if (D1_NEG_RE.test(s)) return false;
  if (/^(我|我们|咱们)/.test(s)) return false;                          // 陈述（「我就写公众号」）
  if (/[？?]$/.test(s) || /(吗|呢)$/.test(s)) return false;            // 疑问
  if (/(行吗|可以吗|好不好|行不行|能不能|可不可以|怎么样|为什么|如何|要不要|是不是|该不该)/.test(s)) return false;  // 商量/征询
  if (/(如果|要是|假如|假设|万一|倘若)/.test(s)) return false;                                                       // 假设/条件（E15）：条件句不是执行令
  if (/(应该.{0,6}(不难|没多|可以|行|差不多)|大概|差不多|也许|可能)/.test(s)) return false;                        // 含糊
  return /(帮我|帮忙|请你|麻烦你?|(?<![申邀])请|给我|替我|直接(?!告诉|说|问|回答)|就按|按你说的|照你说的|把它|保存为|另存为|存成|落盘|现在就|立刻|马上)/.test(s)
    || /^(只|就|再|先|另外|顺便|同时|直接|马上|立刻)?\s*(改|写|做|生成|整理|覆盖|重排|排版|删|去掉|保存|导出|输出|压到|换成|合并|拆分|补|加|核算|算一下|算账)/.test(s);
}

/** 整句语义分析（纯函数）：clauses / negClauses / posClauses（带对象强度）/ pos / body / multi / mixed / concrete / accept */
function analyzeUtterance(text) {
  const t = String(text || '').trim();
  const out = {
    clauses: [], negClauses: [], posClauses: [], pos: false, body: t,
    multi: false, mixed: false, concrete: false, accept: false,
  };
  if (!t) return out;
  const parts = splitClauses(t);
  if (!parts.length) return out;
  const clauses = parts.map((x) => ({ text: x, neg: D1_NEG_RE.test(x) }));
  out.clauses = clauses;
  out.multi = clauses.length >= 2;
  const negs = clauses.filter((c) => c.neg);
  out.negClauses = negs.map((c) => c.text);
  const body = clauses.filter((c) => !c.neg).map((c) => c.text).join('，') || t;
  out.body = body;
  const hasConc = D1_CONC_RE.test(body) || D1_BAG_RE.test(body);
  const hasRef = D1_REF_RE.test(body);
  const posCl = [];
  for (const c of clauses) {
    if (c.neg) continue;
    if (!d1ClauseIsDirective(c.text)) continue;
    if (!D1_ACT_RE.test(c.text)) continue;
    const own = D1_CONC_RE.test(c.text);
    posCl.push({
      text: c.text, hasAction: true,
      hasObject: !!(own || hasConc || hasRef),
      strength: own ? 'concrete' : (hasConc ? 'concrete' : (hasRef ? 'referential' : 'none')),
    });
  }
  out.posClauses = posCl;
  out.pos = posCl.length > 0 && (hasConc || hasRef);
  out.concrete = hasConc;
  out.accept = D1_ACC_RE.test(t);
  out.mixed = negs.length > 0 && posCl.length > 0;
  return out;
}

/** 对象强度裁决（Q1）：concrete 或有接受令「就按…」→ work；只有指代对象且无接受令 → 无上下文先澄清（有上下文可挂靠原文对象） */
function posVerdictOf(an, ctxHas) {
  if (!an || !an.pos) return '';
  if (an.concrete) return 'work';
  if (an.accept) return 'work';
  if (ctxHas) return 'work';
  return 'clarify';
}

/** 旧 R0–R7 判定核（只吃 feats，不含 any 子句逻辑）—— 单句与无子句信号时逐行等价旧行为 */
function n49aLegacyDecide(feats) {
  if (feats.neg) return { intent: 'chat', rule: 'R0' };                       // 否定 / 暂缓 / 条件式
  if (feats.hypo) return { intent: 'chat', rule: 'R0b' };                      // 假设 / 条件
  if (feats.inquiry && !feats.confirm) {
    // 询问语境：即便带「直接」等字眼也只是讨论（E16）；只有「明确指令+产物承诺」同时存在才升级为 clarify
    if (feats.dirStrong && feats.produce && feats.action && feats.target) return { intent: 'clarify', rule: 'R1x' };
    return { intent: 'chat', rule: 'R1' };
  }
  if ((feats.produce || feats.dirStrong) && feats.action && feats.target) return { intent: 'work', rule: 'R2' };
  if (feats.confirm && (feats.action || feats.dirStrong) && feats.target) return { intent: 'work', rule: 'R3' };
  if (feats.action && feats.target && feats.form !== 'question' && !feats.hedge && !feats.dirWeak) return { intent: 'work', rule: 'R4' };
  if (feats.action && feats.target) return { intent: 'clarify', rule: 'R5' };
  return { intent: 'chat', rule: 'R7' };
}

/** intentOf(text) → { intent: 'work'|'chat'|'clarify', rule: 'R0'..'R7'|'R0x'|'R2p'|'R5p', feats }
 *  new52a2 · D-1：多子句才启用子句语义（useSub = multi）；单句逐行等价旧路径；legacy 已 work 保留原 rule 名。
 *  第二参 ctxHas = 同会话有可挂靠上下文（resolveTurnIntent 传 live），只影响 referential-only 的 Q1 裁决。 */
/* n67c · 创意请求：要想法、没要交付物（需求方 12-21 定位：没定下来要你做东西 → 聊天/创意生成器） */
function n67On() { return String(process.env.DOUYA_N67 || '') === '1'; }
function creativeAskOf(t) {
  const s = String(t || '');
  if (!/(策划|创意|点子|想法|想个|出个主意|噱头|玩法|主题)/.test(s)) return false;
  if (/(写|落盘|保存|存成|另存|导出|输出|生成|做成|写成|文件|\.md\b|产出|交付|改|修改|更新|调整|删|覆盖|替换|停)/.test(s)) return false;
  return true;
}

function intentOf(text, ctxHas) {
  const t = String(text || '').trim();
  const fRaw = extractIntentFeatures(t);
  if (!t) return { intent: 'chat', rule: 'R7', feats: fRaw };
  if (!N49A_ON()) return { intent: isChatIntentLegacy(t) ? 'chat' : 'work', rule: 'LEGACY', feats: fRaw };
  if (!N52A_D1_ON()) { const r = n49aLegacyDecide(fRaw); return { intent: r.intent, rule: r.rule, feats: fRaw }; }
  const an = analyzeUtterance(t);
  if (!an.multi) {                                                   // 单句：旧路径逐行等价（不得被多句逻辑误伤）
    const r = n49aLegacyDecide(fRaw);
    return { intent: r.intent, rule: r.rule, feats: fRaw };
  }
  // new51d4 · E-1：多子句里先找「整轮执行令」——有则判 work/R2m（局部假设/否定/询问不再吃掉整轮授权）；没有则逐行回原判据
  if (E1_ON()) {
    const m = e1MandateOf(t, an);
    if (m.ok) return { intent: 'work', rule: 'R2m', feats: fRaw, e1: m.why };
  }
  if (an.pos) {                                                      // 多子句且有成立的正向指令子句
    const fSub = extractIntentFeatures(an.body);
    // 假设/条件 或 询问语境（且无确认语）—— 旧判定优先（E15「如果按你说的方案改好，会不会更适合公众号？」= chat/R0b），
    //   正向指令子句不得把假设句/询问句升级成 work。
    if (fSub.hypo || (fSub.inquiry && !fSub.confirm)) {
      const rh = n49aLegacyDecide(fSub);
      return { intent: rh.intent, rule: rh.rule, feats: fSub };
    }
    const pv = posVerdictOf(an, !!ctxHas);
    if (pv !== 'work') {
      // n67c · 创意请求（没定下来要东西）→ chat，不再问「改文件还是先讨论」；仅 DOUYA_N67=1 开启
      if (n67On() && creativeAskOf(t)) return { intent: 'chat', rule: 'R7', feats: fSub };
      return { intent: 'clarify', rule: 'R5p', feats: fSub };
    }
    const r = n49aLegacyDecide(fSub);
    return { intent: 'work', rule: (r.intent === 'work' ? r.rule : 'R2p'), feats: fSub };   // legacy 已 work → 保留原 rule 名
  }
  if (an.negClauses.length) {                                        // 只有否定子句、没有正向指令
    const r0 = n49aLegacyDecide(fRaw);
    if (r0.intent === 'chat' && r0.rule === 'R0') return { intent: 'chat', rule: 'R0', feats: fRaw };  // 旧 R0 保留（33 条快照）
    return { intent: 'chat', rule: 'R0x', feats: fRaw };
  }
  const r = n49aLegacyDecide(fRaw);                                  // 无子句级否定/正向信号 → 原样旧判定
  return { intent: r.intent, rule: r.rule, feats: fRaw };
}

/* n66 · 自指排除（2026-12-29 老板实测）
   「你稍等下 我改完你在帮我看下」——「改完 / 改一下 / 马上」命中下方 f.dirStrong 强指令词表，但施事是**用户自己**，
   不是给豆芽下指令。旧逻辑：14 字 + 无 target + 非提问 + dirStrong ⇒ shortConfirm ⇒ 没候选 / 没上下文 ⇒
   clarify/C4n「我没接上上文…」（模型根本没被调用）。
   这里只把「我 + 动作」且「我」前面不是使令词（帮 / 给 / 替 / 让 / 叫 / 要 / 想 / 请 / 被）的句子摘出 dirStrong。
   回退开关 DOUYA_N66=0。 */
function n66On() { return String(process.env.DOUYA_N66 || '1') !== '0'; }
function isSelfDoing(text) {
  const t = String(text || '');
  if (!t) return false;
  const re = /我\s*(?:自己|这边|这|先|待会|等会|晚点|等下|一会儿?|一下|马上|立刻|赶紧|直接)?\s*(?:改|写|弄|做|修|调|整理|看|发|给|动手|处理|试|跑|搞|开始|回)/g;
  let m;
  while ((m = re.exec(t))) {
    const i = m.index;
    let k = i - 1;
    while (k >= 0 && /\s/.test(t.charAt(k))) k -= 1;
    const prev = k >= 0 ? t.charAt(k) : '';
    if (prev && /[帮给替让叫要想请被]/.test(prev)) continue;   // 「帮我改」「给我做」「让我改」的「我」→ 不是自指
    return true;
  }
  return false;
}
function extractIntentFeatures(text) {
  const t = String(text || '').trim();
  const f = {
    neg: false, hypo: false, inquiry: false, target: false, action: false,
    dirStrong: false, dirWeak: false, produce: false, confirm: false, hedge: false, form: 'statement',
  };
  if (!t) return f;
  // 否定 / 暂缓 / 条件（"聊清楚我再决定"= 条件式，不许动手）
  // 注意 lookbehind：'要不要定稿' 里含 '不要定稿'，不是否定 —— 前面是 要/该/是/能/可/只 时不算
  f.neg = /(?<![要该是能可只])(先别|先不要|别|不要|不用|先不|暂不|暂时别|先不急着)\s*(写|做|出|生成|动手|动笔|落盘|改|覆盖|替换|更新|删|发|上传|发布|动|存|保存|定稿)/.test(t)
    || /(不要动|别动|先别|先不|等我想想|聊清楚|再决定|想清楚再|确认后|先讨论|先聊聊|之后再)/.test(t)
    || /不是让你(改|写|做|动|存)|不是(让|叫)你(改|写|做|动)/.test(t);
  // 假设 / 条件语境（new51d4 · E-1：名词用法「所有假设和待核实信息」不算假设句 —— 见 hypoOfText；DOUYA_N52A_E1=0 回滚旧正则）
  f.hypo = E1_ON() ? hypoOfText(t) : /(如果|要是|假如|假设|万一|倘若|会不会|是否更|能不能更|可不可以更|更适合|会更好)/.test(t);
  // 询问 / 征询语境（「行吗 / 可以吗」单列为 dirWeak，不算 inquiry）
  f.inquiry = /(你觉得|你认为|你建议|你看|怎么样|好不好|为什么|如何|怎么(改|写|做|设计|处理|选|定|排)|是否|是不是|要不要|该不该|值不值得|有没有必要|多少|几(个|家|款)|哪些|行不行|有什么(问题|建议|想法|更好)|只是(问问|问|了解|看看|打听)|随便(问问|问))/.test(t);
  // 确认语（句首）：可以，直接覆盖原文件。
  f.confirm = /^(好|好的|可以|行|行吧|对|嗯|没错|就这样|确认|确定|没问题|就按(你|这个)|按(你|刚才)说的)[，,。.\s]/.test(t)
    || /^(好|好的|可以|行|确认|确定|没错|没问题)$/.test(t);
  // 操作对象
  // new51 · ② 需求方 2026-12-18 实测：'给我做一个苗苗和竞品的竞品对比' 因 target 不认「对比 / 竞品」（只认 方案 / 报告…）
  //   → 落短确认 C4n「我没接上上文…」。补的是「对比 / 竞品」这类**交付物名词**，不补裸的「分析 / 调研」
  //   （那两个字在 action 词表里，补进来会让「帮我分析一下市场」这类也变成派活）。
  // new53·A（2026-12-28 需求方复现）：『给我做一个元旦的活动』—— action✓ dirStrong✓ 但 target 词表里没有「活动/策划/玩法」
  //   ⇒ 落 shortConfirm → C4n「我没接上上文…」（模型根本没被调用）。补的是**运营类任务名词**：活动|策划|玩法|促销|大促|直播|
  //   年会|沙龙|展会|发布会|快闪|路演|店庆|选题|主题（不补裸动词/形容词）。
  f.target = /(原文件|文件|文档|报告|方案|文章|表格|清单|排期|计划|合同|简历|脚本|PPT|ppt|网页|页面|海报|视频|代码|文案|总结|纪要|品牌介绍|标题|版本|第\s*\d+\s*(章|段|节)|段|部分|结论|开头|结尾|这篇|那篇|这份|那份|这个|那个|它|竞品对比|竞品分析|竞品调研|竞品研究|竞品报告|竞品拆解|竞对分析|对比报告|对比分析|调研报告|分析报告|对比|竞品|活动|策划|玩法|促销|大促|直播|年会|沙龙|展会|发布会|快闪|路演|店庆|选题|主题)/.test(t)
    || /[A-Za-z0-9\u4e00-\u9fff_\-]{1,40}\.(md|markdown|docx|xlsx|pptx|pdf|html?|txt|csv|json)\b/i.test(t);
  // 动作（刻意不含 弄 / 搞 / 看：「把客服体系重新弄一下」「帮我看看」不算执行）
  f.action = /(改好|改完|改一下|改掉|改短|改成|改为|修改|重写|重排|排版|覆盖|替换|更新|删除|删掉|去掉|写|撰写|生成|做|产出|输出|整理|分析|统计|汇总|翻译|导出|保存|转成|压缩|优化|合并|拆分|提取|起草|拟|定稿|压缩|压到|压成|精简|润色|校对|审校|调整|规范)/.test(t);
  // 产出承诺
  f.produce = /(保存为|保存成|存成|另存为|落盘|落成|导出成|输出成|交付物|最终版|写成.{0,6}(文件|md|docx))/.test(t)
    || /\.(md|markdown|docx|xlsx|pptx|pdf|html?|txt|csv|json)\b/i.test(t);
  // 强指令（注意：「直接」后接 告诉/说/问/回答 不算 —— A04「你直接告诉我一个数字」是提问）
  f.dirStrong = /(直接(?!告诉|说|问|回答)|帮我|请你|请|麻烦|给我|替我|把它|就按|按(你|刚才|上面)(说|指出)?的|照(你|刚才)说的|改好|改完|改一下|改掉|覆盖掉|覆盖原文件|保存为|另存为|存成|落盘|别问了|动手|开始做|开始改|现在就|立刻|马上)/.test(t)
    || /(改|做|写|来|开始)吧/.test(t);
  if (n66On() && isSelfDoing(t)) f.dirStrong = false;   // n66 · 自指（我改完/我改一下/我马上改…）不是给豆芽下指令
  // 推测/含糊口吻（不是指令也不是纯询问：「应该不难吧」「差不多就行」）→ 只能问清，不能直接动手
  // new53·B（2026-12-28 需求方实测）：「后者 比如我在百家号头条号写一篇内容**大概是**春季的活动 然后过一周去豆包…搜不到」
  //   —— 裸「大概」把「大概是 X」「大概 1500 字」「大概 3 万」全判成含糊授权 → R5 clarify → 固定问句「你是希望我现在就按「…」动手写文件，还是继续讨论？」
  //   截断（模型没被调用）。收窄：只认**表态式**「大概/差不多 + 能行|可以|就行|行|能|吧|得了|没问题」（真的含糊授权），
  //   数量/约数式（后面跟数字、是、在…）不再算 hedge。HEDGE_STRONG 原样保留。
  f.hedge = /(应该.{0,6}(不难|没多|可以|行|没问题|差不多)|没多大事|不至于|(就|也)行|就可以)/.test(t)
    || /(大概|差不多)\s*(能行|可以|就行|行|能|吧|得了|没问题)/.test(t);
  // 弱指令 / 商量式请求
  f.dirWeak = /(行吗|可以吗|好不好|行不行|要不要|能不能|可不可以)/.test(t);
  // 句式
  const isQ = /[？?]/.test(t) || /(吗|呢|吧)\s*$/.test(t);
  f.form = isQ ? 'question' : (/^(帮我|请|麻烦|给我|替我|把|就按|按|照|直接)/.test(t) ? 'imperative' : 'statement');
  return f;
}

/* ===== new51d4 · E-1 定向修复（需求方 2026-12-18 18:33 裁定：「批准 E-1 定向修复，不修改任务措辞」）=====
 * 病根（第 1~3 轮盲测实测）：
 *   · T2 任务卡「如果目标与预算不匹配，请直接指出问题…」→ R0b（hypo 命中「如果」）；
 *   · T2 追问「不要让我在 A/B/C 中选择…」「不要写成…」→ R0/R0x（否定子句吃掉整轮授权）；
 *   · T2 授权「请独立判断目标可行性…哪些仍需确认」→ R0b/R1（假设/询问覆盖明确执行令）；
 *   · T3 确认「按默认品牌视觉继续…请继续完成…」→ R0x（「不需要再次等待视觉确认」→ negClauses）。
 * 口径（需求方原话）：
 *   ① 业务条件句里的「如果」不能单独把整个任务判成假设聊天；
 *   ② 局部否定里的「不要」「不得」不能取消整轮明确的执行授权；
 *   ③ 明确的任务执行请求不能被普通 inquiry 规则覆盖；
 *   ④ **不是删掉 R0b / R0x**：先在「非否定子句」里找**整轮执行令**（授权词 + 执行动词 + 交付物/工作区线索，且不是问句），
 *      找到才判 work（intentOf→R2m，resolveTurnIntent→C0m）；找不到就逐行回到原判据，R0b/R0x/R1 全部保留。
 * 开关：DOUYA_N52A_E1=0 → 回到 new51d3 行为（逐行等价，可回滚）。
 */
const E1_ON = () => process.env.DOUYA_N52A_E1 !== '0';
const E1_FORCE_RE = /(请你|请|帮我|帮忙|麻烦你?|直接|务必|需要你|要求你|正式授权|授权你|授权|独立完成|自行判断并执行|继续完成|继续制作|继续做)/;
const E1_VERB_RE = /(继续完成|完成|制作|产出|写入|写到|写进|写出|落盘|输出|生成|核算|计算|算出|测算|核对|复核|检查|列出|列一份|整理|修改|改到|补全|撰写|起草|做一份|出一份|写一份|排期|给出|提供|推荐|判断|执行|保存)/;
const E1_OBJ_RE = /(工作区|文件|报告|方案|预算表|渠道计划|排期|风险预案|活动机制|活动方案|文章|页面|落地页|截图|清单|待确认事项|列表|版本|审阅版|文案|表格|矩阵|结论|缺口|初稿|终稿|可审阅|设计方向|目标)/;
// 「真否掉执行」的否定（不要写文件 / 先别动手 / 别做了）才 revoke；「不要让我选 / 不得写成承诺 / 不需要等确认」是局部约束
const E1_NEG_BLOCK_RE = /(?<![要该是能可只])(先别|先不要|别再|不要再|不用|不需要|不必|不要|不得|不能|别|勿|不准)了?\s*(写文件|写报告|写方案|写一份|写个|写出来|写成文件|写进文件|动手|动笔|开始|做|改|生成|执行|输出|产出|落盘|保存|发布|上传|覆盖|继续|往下做|进行)/;
const E1_QTILT_RE = /([？?]\s*$|[吗呢]\s*$)/;

/** 「假设」作名词（所有假设和待核实信息 / 假设条件 / 假设值）不算假设句；作连词（假设…，就/请/帮我）才算 */
function hypoOfText(t) {
  const s = String(t || '');
  if (/(如果|要是|假如|万一|倘若|会不会|是否更|能不能更|可不可以更|更适合|会更好)/.test(s)) return true;
  const re = /假设/g; let m;
  while ((m = re.exec(s))) {
    const before = s.slice(Math.max(0, m.index - 4), m.index);
    const after = s.slice(m.index + 2, m.index + 5);
    if (/(所有|这些|那些|上述|以下|任何|我的|你的|这个|那个)\s*$/.test(before)) continue;
    if (/^\s*(和|与|及|、|的|信息|条件|前提|值|参数|口径|数据|成立|不成|是否|都|也|均)/.test(after)) continue;
    return true;
  }
  return false;
}

/** 单个子句像不像「执行令」：不是陈述（我…）、不是问句、不是商量/讨论、不是条件从句，且带指令词或产出动词 */
function e1ClauseIsOrder(c) {
  const s = String(c || '').trim();
  if (!s) return false;
  if (/^(我|我们|咱们)/.test(s)) return false;
  if (E1_QTILT_RE.test(s)) return false;
  if (/(好不好|行不行|行吗|可以吗|怎么样|为什么|如何|要不要|是不是|能不能|可不可以|该不该|讨论|聊聊|商量|建议|想法|思路)/.test(s)) return false;
  if (/(如果|要是|假如|万一|倘若)/.test(s)) return false;
  if (/^(不得|不能|禁止|不准|不可|勿|不许|不要|别|不用|不需要|不必)/.test(s)) return false;
  if (/^(继续|请|就|先|再|另外|顺便|同时|直接|马上|立刻|务必|把|按|照)?\s*(完成|制作|产出|写入|写出|落盘|输出|生成|核算|计算|核对|复核|检查|列出|整理|修改|补全|撰写|起草|排期|给出|提供|推荐)/.test(s)) return true;
  return E1_FORCE_RE.test(s)
    || /(写入|写出|产出|落盘|输出|生成|核算|计算|核对|复核|检查|列出|整理|补全|制作|修改|撰写|起草|排期|给出|提供|推荐|执行|写出|写入工作区)/.test(s);
}

/** 整轮执行令（纯函数）：有授权词 + 有执行动词（或强执行令）+ 有交付物/工作区线索 + 不是问句 + 没有「真否掉执行」的否定子句 */
function e1MandateOf(t, an) {
  if (!E1_ON()) return { ok: false, why: 'off' };
  const s = String(t || '').trim();
  if (!s) return { ok: false, why: 'empty' };
  if (E1_QTILT_RE.test(s)) return { ok: false, why: 'question_tail' };
  const clauses = (an && an.clauses && an.clauses.length)
    ? an.clauses
    : [{ text: s, neg: D1_NEG_RE.test(s) }];
  if (clauses.some((c) => c.neg && E1_NEG_BLOCK_RE.test(c.text))) return { ok: false, why: 'neg_block' };
  const pos = clauses.filter((c) => !c.neg).map((c) => c.text);
  if (!pos.length) return { ok: false, why: 'no_pos' };
  const orders = pos.filter(e1ClauseIsOrder);
  if (!orders.length) return { ok: false, why: 'no_order' };
  if (!pos.some((c) => E1_FORCE_RE.test(c)) && !orders.some((c) => E1_FORCE_RE.test(c))) return { ok: false, why: 'no_force' };
  const hasVerb = orders.some((c) => E1_VERB_RE.test(c));
  const strongDo = orders.some((c) => /(执行|动手|开干|继续做|继续完成|执行吧)/.test(c));
  const hasObj = E1_OBJ_RE.test(pos.join('，'));
  if (!hasVerb && !strongDo) return { ok: false, why: 'no_verb' };
  if (!hasObj && !strongDo) return { ok: false, why: 'no_obj' };
  return { ok: true, why: 'mandate', order: orders[0].slice(0, 40) };
}

/** 兼容旧调用：chat 才为 true（clarify 不算 chat，由 runDshChatTurn 单独处理）。 */
function isChatIntent(text) {
  return intentOf(text).intent === 'chat';
}

/* ----- new49a · clarify 第三态：task-pending.json（30 min TTL，每会话最多追问 2 次） ----- */
const TASK_PENDING_FILE = 'task-pending.json';
const PENDING_TTL_MS = 30 * 60 * 1000;
function pendingFileOf(cfg) {
  try { return path.join(userDataDirOf(cfg), TASK_PENDING_FILE); } catch { return ''; }
}
function readPendingAll(cfg) {
  const f = pendingFileOf(cfg);
  if (!f) return {};
  try { return JSON.parse(fs.readFileSync(f, 'utf8')) || {}; } catch { return {}; }
}
function writePendingAll(cfg, all) {
  const f = pendingFileOf(cfg);
  if (!f) return;
  try { fs.writeFileSync(f, JSON.stringify(all, null, 2), 'utf8'); } catch (e) { console.warn('[task-pending] write failed:', e && e.message); }
}
function getPending(cfg, key) {
  const all = readPendingAll(cfg);
  const p = all[key];
  if (!p) return null;
  const exp = Number(p.expires_at) || ((Number(p.at) || 0) + pendingTtlMs());
  if (Date.now() > exp) { delete all[key]; writePendingAll(cfg, all); return null; }
  if (p.session_id && p.session_id !== key) { delete all[key]; writePendingAll(cfg, all); return null; }
  return p;
}
function setPending(cfg, key, p) {
  const all = readPendingAll(cfg);
  all[key] = p;
  for (const k of Object.keys(all)) {
    const q = all[k] || {};
    const e = Number(q.expires_at) || ((Number(q.at) || 0) + pendingTtlMs());
    if (Date.now() > e) delete all[k];
  }
  writePendingAll(cfg, all);
}
function clearPending(cfg, key) {
  const all = readPendingAll(cfg);
  if (all[key]) { delete all[key]; writePendingAll(cfg, all); }
}

/* ===== new49a-rev3 · 上下文指代：「记录讨论对象」≠「建立待执行任务」=====
 * 需求方 2026-12-17 09:37 定调：豆芽要理解的不只是当前一句话，而是对话里已经形成的共同意图。
 * task-pending.json 从 {raw,at,count} 升级为结构化上下文：
 *   referent / candidate_action / proposed_artifact / confirmation_required / expires_at / session_id
 * 判定（resolveTurnIntent，带上下文）：
 *   C0 否定/暂缓（就按第二套，但先别写文件）→ 不写文件
 *   C1 点名方案 + 明确产出动作（第二套，生成正式版）→ 执行
 *   C2 点名方案 + 确认（就按第二套）→ 上一轮豆芽明确提议执行才执行，否则继续讨论
 *   C3 点名方案但只是偏好/评价（第二套好像更合适）→ 继续讨论
 *   C4 无对象短确认（好，开始吧）→ 有提议才执行；否则问一句 / 继续讨论
 */
function pendingTtlMs() {
  const v = Number(process.env.DOUYA_N49_PENDING_TTL_MS);
  return (v > 0) ? v : PENDING_TTL_MS;
}
function buildPending(key, patch, prev) {
  const now = Date.now();
  const base = (prev && typeof prev === 'object' && (!prev.session_id || prev.session_id === key)) ? prev : {};
  const rec = Object.assign({
    raw: '', at: base.at || now, count: 0, kind: 'discuss',
    referent: '', candidate_action: '', proposed_artifact: '',
    confirmation_required: false, chosen: '', options: 0, reason: '',
    proposals: 0, status: 'discussing',
  }, base, patch || {});
  rec.session_id = key;
  rec.kind = rec.kind || 'discuss';
  rec.at = base.at || now;
  rec.updated_at = now;
  rec.expires_at = now + pendingTtlMs();
  rec.raw = String(rec.raw || '').slice(0, 240);
  rec.referent = String(rec.referent || '').slice(0, 60);
  rec.discussion_target = rec.referent;                       // 需求方命名：当前讨论对象
  rec.candidate_action = String(rec.candidate_action || '').slice(0, 150);
  rec.proposed_artifact = String(rec.proposed_artifact || '').slice(0, 120);
  const pf = Array.isArray(rec.proposed_files) ? rec.proposed_files : [];
  rec.proposed_files = (rec.proposed_artifact ? [rec.proposed_artifact] : []).concat(pf.filter((x) => x && x !== rec.proposed_artifact)).slice(0, 6);
  rec.options = Number(rec.options) || 0;
  rec.proposals = Number(rec.proposals) || 0;
  rec.status = String(rec.status || 'discussing');            // discussing | pending_confirm | revoked | expired
  return rec;
}

/** 句子里的「方案编号」：第二套 / 方案B / 第2个 / B方案 —— 返回规整后的编号串，没有则 '' */
function optionPickOf(text) {
  const t = String(text || '');
  const m = /第\s*[一二三四五六七八九十两\d]+\s*(?:套|个|种|版|方案)?/.exec(t)
    || /(?:方案|选项)\s*[一二三四五六七八九十ABCDabcd\d]+/.exec(t)
    || /[ABCDabcd]\s*方案/.exec(t);
  if (!m) return '';
  return String(m[0]).replace(/\s+/g, '').slice(0, 8);
}
/** 偏好 / 评价口吻（不是执行指令）：好像 / 似乎 / 更合适 / 可能... */
function preferenceToneOf(text) {
  return /(好像|似乎|感觉|可能|大概|更合适|更好|比较合适|比较合理|倾向于|偏向|会不会|是不是|不如|要不)/.test(String(text || ''));
}
/** 这一句是不是「只指代上一轮」的追认句（不引入新话题） */
function isPureFollowup(text) {
  const t = String(text || '').trim();
  if (!t) return false;
  if (optionPickOf(t)) return true;
  if (preferenceToneOf(t)) return true;
  const f = extractIntentFeatures(t);
  if (t.length <= 12 && (f.confirm || f.neg || f.dirWeak) && !f.target) return true;
  if (/^(好|好的|可以|行|嗯|对|继续|开始|动手|就这样|来吧|冲|没错)/.test(t) && t.length <= 14 && !f.target) return true;
  if (/(开始吧|动手吧|就这样吧|来吧|继续吧|按你说的|就按你|你看着办|你定|随便|都行)/.test(t) && t.length <= 16) return true;
  return false;
}
/** 从用户话里抽出「讨论对象」（去客套 / 去疑问词），抽不出就返回原句前 40 字 */
function topicOf(text) {
  let t = String(text || '').replace(/\s+/g, '').trim();
  if (!t) return '';
  if (isPureFollowup(t)) return '';
  const orig = t;
  t = t.replace(/[。！!？?，,.、]+$/, '');
  t = t.replace(/^(请问一下|请问|想请教一下|请教一下|想问问|想问一下|问一下|问下)/, '');
  t = t.replace(/^(你觉得|你认为|你建议|你看|你说|帮我|帮忙|给我|替我|麻烦你?|请|我想|我要|想|看看|看一下|看下)/, '');
  t = t.replace(/^(你觉得|你认为|你建议|你看|帮我|麻烦你?|请|我想要|我想|想|看看|看一下|看下)/, '');
  t = t.replace(/(一下|吧|呢|啊|呀|吗|嘛)+$/, '');
  t = t.replace(/(怎么做|怎么办|怎么搞|怎么弄|怎么设计|怎么安排|怎么写|怎么选|如何做|如何|怎样|怎么样|方案|规划|想法|思路|建议|点子)$/, '');
  t = t.replace(/^想(想|一下|下)?/, '');
  t = t.replace(/[。！!？?，,.、：:]+$/, '');
  return (t || orig).slice(0, 40);
}
/** 从豆芽的回复里抽：有没有「明确提议执行」、拟交付文件、给了几套选项、提了几个独立的动作
 *  new49a-rev3（24 用例）修订：
 *   - 提议 = 「第一人称 + 执行动作」的整句（要不要/需要我/我可以/我建议/… + 动作动词），
 *     不再只认「写成/保存为」这类文件动词（「我可以把预算压到 3 万并重新计算」也是提议）；
 *   - 讨论类动词（讨论/研究/分析/聊聊）不入表 ⇒「我建议先讨论…」不算提议；
 *   - 没有第一人称的陈述（「文章的结构可以再优化」「这个方案可以考虑压缩预算」）不算提议；
 *   - proposals = 互相独立的提议句数（≥2 ⇒ 目标不唯一，下轮确认时先澄清）。 */
const OFFER_ACTOR_RE = /(要不要|需要我|我(?:也|还|先)?可以|(?:也|还)可以|要我现在|让我|我来|我建议|我帮你|可以帮你|需要的话)/;
const OFFER_VERB_RE = /(写成|撰写|写|落成|落盘|生成|整理成|整理出|保存为?|导出|做成|做一[份版]|改成|改为|修改|重写|覆盖|更新|调整|优化|重排|排版|压缩|压到|压成|精简|润色|重新计算|重算|计算|统计|汇总|拆分|合并|翻译|输出|出稿|起草|删除|清理|盘点|列出|拉取|抓取|补齐|补充|加上|去掉)/;
function extractOfferFromReply(text) {
  const t = String(text || '');
  const out = { candidate_action: '', proposed_artifact: '', proposed_files: [], options: 0, proposals: 0 };
  if (!t) return out;
  const optSet = {};
  const ore = /(?:方案\s*[一二三四五六七八九十 ABCD1-6]|第\s*[一二三四五六1-6]\s*套|[（(]?\s*[ABCD]\s*[)）]\s*(?:方案)?|^\s*\d+\s*[.、)）]\s*\S{0,16}(?:方案|方向|路线))/gm;
  let om;
  while ((om = ore.exec(t))) {
    optSet[String(om[0]).replace(/\s+/g, '').slice(0, 6)] = 1;
    if (Object.keys(optSet).length > 8) break;
  }
  out.options = Object.keys(optSet).length;
  const sents = t.split(/[。\n！!？?]+/).map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const offers = [];
  for (const x of sents) {
    if (x.length < 5 || x.length > 160) continue;
    if (!OFFER_ACTOR_RE.test(x)) continue;
    if (!OFFER_VERB_RE.test(x)) continue;
    if (offers.indexOf(x) < 0) offers.push(x);
  }
  out.proposals = offers.length;
  if (offers.length) {
    out.candidate_action = offers[offers.length - 1].slice(0, 130);
    const fre = /([A-Za-z0-9\u4e00-\u9fff_（）()·\-【】]{1,40}?\.(?:md|markdown|docx|xlsx|pptx|pdf|html?|txt|csv|json))/gi;
    let fm;
    while ((fm = fre.exec(t))) {
      const nm = String(fm[1]).replace(/^[《（(【\s]+/, '').trim();
      if (nm && out.proposed_files.indexOf(nm) < 0) out.proposed_files.push(nm);
    }
    out.proposed_artifact = out.proposed_files[0] || '';
  }
  return out;
}

/** 确认口吻：'start' 启动/委托型（可授权执行：开始吧/动手吧/照这个做/就按你说的办/就这么办）
 *            'ack'   纯应答（只表示收到：好的/可以/嗯/继续 —— 不构成执行授权）
 *            ''      都不是 */
function confirmToneOf(text) {
  const t = String(text || '').trim();
  if (!t) return '';
  if (/(开始|动手|开工|开干|执行|干吧|做吧|上吧|冲吧|来吧|照做|照这个做|就这么办|就这么做|就这么定|就这么干|就这样吧|就这样定|按这个(做|来|办)|就按(你|您|这个|这么)|按你说的(办|做|来)|你来吧|你来弄|交给你)/.test(t)) return 'start';
  if (/^(好|好的|可以|行|行吧|嗯|嗯嗯|对|没错|没问题|明白|收到|了解|知道了|不错|继续|好呀|好啊|ok|OK)[，,。.！!~～\s]*(继续|吧|呀|啊)?[，,。.！!~～\s]*$/.test(t)) return 'ack';
  return '';
}

/* ===== new52a1 · D-8「没有任务来源就不许造任务」（候选有效性）=====
 * 需求方 2026-12-17 定调：D-8 不只是防止错误执行，它在保护 Agent 的任务来源合法性。
 *   Agent 可以自己提方案、提建议，但不能把「用户没提出、自己也没明确提案」的任务，凭空变成已授权执行。
 * 六条底线落在四个纯函数 + 三个接线点（:resolveTurnIntent hasCand / goalFromContext / ctx-resolved 调用点）：
 *   ① clarify 不自动等于可确认候选        → hasCand 改用 pendingTaskSource(pend, key).ok
 *   ② clarify.raw 不能仅凭存在就变成 goal → 空内容 / 纯确认 ⇒ goalFromContext 返回 null（无 needsArtifact 兜底）
 *   ③ 通用确认不能自己创造任务            → hasTaskContent 先剔确认口吻、要求「动作 + 具体对象」
 *   ④ 只有同 Session、未撤销、未过期、内容具体的提案才可确认 → 状态白名单 + session + expires_at + 具体性
 *   ⑤ 原始请求本身是完整任务时可保留来源  → source='clarify_raw'（需 hasTaskContent(raw)）
 *   ⑥ 重复确认不能让空候选变有效          → 来源不成立 ⇒ hasCand 恒 false ⇒ clarify 追问 / 第 3 轮 chat 收口
 * 注：状态白名单 ['discussing','pending_confirm'] 对照真实 pending 数据确认（阶段 0 审计：持久化只有
 *   discussing / pending_confirm / revoked；authorized 写完紧跟 clearPending 不落盘；'expired' 无字面量，由 getPending 按 expires_at 删）。
 */
const CONFIRMABLE_STATUS = ['discussing', 'pending_confirm'];

/** 「具体」的可执行动作：必须有动作 + 明确对象/产物（纯动词串「继续 / 改一下 / 写出来」不算） */
function isConcreteAction(a) {
  const s = String(a || '').trim();
  if (s.length < 6) return false;
  if (confirmToneOf(s)) return false;                        // 「好的 / 开始吧 / 就按你说的办」不是动作
  const f = extractIntentFeatures(s);
  if (!f.action && !OFFER_VERB_RE.test(s)) return false;      // 「继续」「处理好」「执行」不算
  return hasSpecificObject(s, f);                             // 「改一下」「写出来」没有对象，不算
}

/** 「具体」的对象：可交付名词 / 文件名 / 把字句 / 明确产物；只有指代词或版本标签不算 */
function hasSpecificObject(s, f) {
  const t = String(s || '');
  const ff = f || extractIntentFeatures(t);
  if (ff.produce) return true;                                // 保存为 X.md / 写成文件 / 落盘
  if (/[A-Za-z0-9\u4e00-\u9fff_\-]{1,40}\.(md|markdown|docx|xlsx|pptx|pdf|html?|txt|csv|json)\b/i.test(t)) return true;
  if (/(方案|稿子?|正式稿|文章|报告|表格|清单|纪要|总结|计划|排期|预算|报价|合同|简历|脚本|PPT|ppt|网页|页面|海报|文案|代码|标题|目录|大纲|框架|流程|手册|邮件|原文件|文件|文档)/.test(t)) return true;
  if (/把[\s\S]{1,20}?(改|写|做|生成|整理|压缩|合并|输出|转成|换成|删|去掉|补|加|重算|计算)/.test(t)) return true;
  return false;
}

/** 这句话本身有没有「真实任务内容」（纯确认 / 纯指代 / 无对象的动词串都不算） */
function hasTaskContent(raw) {
  const t = String(raw || '').trim();
  if (t.length < 6) return false;
  if (confirmToneOf(t)) return false;
  const f = extractIntentFeatures(t);
  if (f.action && hasSpecificObject(t, f)) return true;
  return looksLikeTask(t, extractGoalFromText(t)) && hasSpecificObject(t, f);
}

/** 唯一裁决点：这条 pending 能不能当「用户已确认要执行的任务来源」 */
function pendingTaskSource(pend, key) {
  if (!pend || typeof pend !== 'object') return { ok: false, source: '', why: 'no_pending' };
  if (pend.session_id && key && pend.session_id !== key) return { ok: false, source: '', why: 'session_mismatch' };
  // 缺省状态按 buildPending 默认值 'discussing' 归一（老数据 / 老夹具没有 status 字段，语义上等同于默认讨论态；
  //   显式写了 revoked / authorized / 其他未知值一律不认）
  const st = String(pend.status || 'discussing');
  if (CONFIRMABLE_STATUS.indexOf(st) < 0) return { ok: false, source: '', why: 'status_' + st };
  if (pend.expires_at && Number(pend.expires_at) < Date.now()) return { ok: false, source: '', why: 'expired' };
  if (pend.candidate_action && isConcreteAction(pend.candidate_action)) return { ok: true, source: 'proposal', why: '', task: String(pend.candidate_action).slice(0, 130) };
  if (pend.kind === 'clarify' && hasTaskContent(pend.raw)) return { ok: true, source: 'clarify_raw', why: '', task: String(pend.raw).slice(0, 130) };
  return { ok: false, source: '', why: pend.candidate_action ? 'action_not_concrete' : 'no_task_content' };
}

/** 带上下文的意图判定：返回 { intent, rule, feats, chosen?, ctx_used } —— 纯函数，便于单测
 *  24 用例修订：确认口吻分「启动/委托型」与「纯应答型」；
 *  纯应答（好的/可以/继续）不构成执行授权；无候选动作的方案选择一律 chat；
 *  目标不唯一（≥2 个提议）→ 澄清。 */
function resolveTurnIntent(text, pend, nowMs, key) {
  const t = String(text || '').trim();
  // new52a2 · D-1：多子句时特征只从「非否定子句拼接的 body」抽（否定子句里的「给我/别」不再越句影响授权）；
  //   f.neg = 有否定子句 && 没有成立的正向指令 —— 混合句不 revoke，纯否定才 revoke。
  //   单句（useSub=false）f 与旧版逐字段相同。C0c 仍用原句 t，位置不动、不读 base。
  const _an = N52A_D1_ON() ? analyzeUtterance(t) : null;
  const _useSub = !!(_an && _an.multi);
  const f = extractIntentFeatures(_useSub ? _an.body : t);
  if (_useSub) f.neg = (_an.negClauses.length > 0) && !_an.pos;
  if (!N49A_ON()) return intentOf(t);
  const now = (typeof nowMs === 'number') ? nowMs : Date.now();
  const exp = pend ? (Number(pend.expires_at) || ((Number(pend.at) || 0) + pendingTtlMs())) : 0;
  const ctx = (pend && now <= exp) ? pend : null;
  const dec = (intent, rule, extra) => Object.assign({ intent, rule, feats: f, ctx_used: !!ctx }, extra || {});

  const pick = optionPickOf(t);
  const prefer = preferenceToneOf(t);
  const live = !!(ctx && ctx.status !== 'revoked');
  // new52a2 · D-1：base 在 live 之后算，把「同会话有可挂靠上下文」交给 intentOf 做 Q1（指代对象）裁决
  const base = intentOf(t, live);
  // new52a1 · D-8：候选不是「pending 非空 / kind=clarify」就算数 —— 必须来自有效的任务来源
  //   （同 Session、未撤销、未过期、具体提案 或 含真实任务内容的 clarify 原始请求）。裁决唯一走 pendingTaskSource。
  const _src = live ? pendingTaskSource(ctx, key || (ctx && ctx.session_id) || '') : { ok: false, source: '', why: 'no_ctx' };
  const hasCand = N52A_D8_ON()
    ? !!(live && _src.ok)
    : !!(live && (ctx.candidate_action || ctx.kind === 'clarify'));
  const ambiguous = !!(live && (Number(ctx.proposals) || 0) >= 2);
  const optIdx = (() => {
    const mm = /(\d+|[一二三四五六七八九十两])/.exec(pick || '');
    if (!mm) return 0;
    const s2 = mm[1];
    const cn = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
    return cn[s2] || Number(s2) || 0;
  })();

  // C0 否定 / 暂缓 / 撤销：不管上下文都不写文件，并让旧上下文失效（revoke）
  // new51d4 · E-1：多子句里若有「整轮执行令」（且否定不是「真否掉执行」的那种），局部否定/假设不再把整轮授权吃掉 → work/C0m
  const _e1m = (_useSub && E1_ON()) ? e1MandateOf(t, _an) : { ok: false };
  if (f.neg) {
    if (_e1m.ok) return dec('work', 'C0m', { e1: 'mandate' });
    return dec('chat', 'C0', { chosen: pick || (ctx && ctx.chosen) || '', revoke: true });
  }
  if (f.hypo) { if (_e1m.ok) return dec('work', 'C0m', { e1: 'mandate' }); return base; }

  // C0c new50 · 条件变更询问（「第二套不错，但预算太高了，压到 2 万还能做吗？」）：
  //   条件改了但没下执行令 —— 2j 要求「在上一版上重算并列前后对比」，这是继续算账，不是落地。
  //   不加这条会因 f.action 命中「做」掉进 C1（点名方案+动作）→ 直接建 goal 写文件（实机 D3-1 第二轮踩到）。
  const condRecalc = (/(压到|砍到|降到|缩到|减到|调到|改成|改为|换成|加到|提到|只剩|只给|砍掉|去掉)/.test(t)
      && (/[\u4e00-\u9fff]{0,3}(预算|钱|经费|成本|人力|人手|时间|周期|渠道|价格|毛利|量|规模|目标|额度)/.test(t)
        || /(压到|砍到|降到|缩到|减到|调到|改成|改为|换成|加到|提到)\s*[0-9一二三四五六七八九十百千万亿两]+\s*(万|千|元|块|天|周|个月|人|家|套|个)?/.test(t)))
    && /([？?]\s*$|吗|呢|还能|还行|还可以|够不够|能不能|行不行|可不可以|怎么样|怎么弄)/.test(t)
    && !/(帮我|请你|请|麻烦|直接|现在就|立刻|马上|保存为|落盘|写成|写一份|出一份|生成)/.test(t);
  if (condRecalc) return dec('chat', 'C0c', { chosen: pick || (ctx && ctx.chosen) || '' });

  // C1 点名方案 + 明确产出动作（「第二套，生成正式版」）→ 执行
  if (pick && (f.action || f.produce) && !f.inquiry && !f.dirWeak && !prefer) {
    if (ambiguous) return dec('clarify', 'C1a', { chosen: pick });
    if (live && ctx.options >= 2 && optIdx > ctx.options) return dec('clarify', 'C1x', { chosen: pick });
    return dec('work', 'C1', { chosen: pick });
  }
  // C2 点名方案 + 确认/强指令（「就按第二套」）→ 只有「有候选动作 + 目标唯一」才执行
  if (pick && (f.confirm || f.dirStrong) && !prefer) {
    if (!live || !hasCand) return dec('chat', 'C2n', { chosen: pick });     // 只有方案选择、没有提议执行 ⇒ chat
    if (ambiguous) return dec('clarify', 'C2a', { chosen: pick });
    if (optIdx >= 1 && !(ctx.options >= optIdx)) return dec('clarify', 'C2x', { chosen: pick });
    return dec('work', 'C2', { chosen: pick });
  }
  // C3 点名方案但只是偏好 / 评价（「第二套好像更合适」）→ 继续讨论
  if (pick && prefer) return dec('chat', 'C3', { chosen: pick });

  // C4 无对象短确认（「好，开始吧」「可以，动手吧」「就按你说的办」「好的。」）
  const tone = (n66On() && isSelfDoing(t)) ? '' : confirmToneOf(t);   // n66 · 自指句（我动手了/我这边开始做了）不当启动口吻
  // 「照这个做」「按这个来」里的 这个/那个 只是指代，不是新的操作对象（否则会绕过 C4 掉进 R3 自造 goal）
  const tgtPronounOnly = f.target && /(这个|那个|它)/.test(t)
    && !/(原文件|文件|文档|报告|方案|文章|表格|清单|排期|计划|合同|简历|脚本|PPT|网页|页面|海报|视频|代码|文案|总结|纪要|标题|版本|段|部分|结论|开头|结尾|这篇|那篇|这份|那份)/.test(t);
  const shortConfirm = (!f.target || tgtPronounOnly) && t.length <= 18 && !f.inquiry
    && (tone === 'start' || tone === 'ack' || f.confirm || f.dirStrong || /^(好|行|可以|嗯|对|来吧|冲|继续)/.test(t));
  const startLike = (tone === 'start') || (tone === '' && f.dirStrong);   // 强指令（改吧/做吧/写吧）也算启动型；纯应答（好的/可以/继续）不算
  if (shortConfirm) {
    if (hasCand) {
      if (ambiguous) return dec('clarify', 'C4a', { chosen: pick || (ctx && ctx.chosen) || '' });
      if (startLike) return dec('work', 'C4', { chosen: pick || (ctx && ctx.chosen) || '' });
      return dec('chat', 'C4k', { chosen: pick || (ctx && ctx.chosen) || '' });   // 纯应答 / 含糊确认：不构成执行授权
    }
    if (startLike) {
      return dec('clarify', (ctx && (ctx.referent || ctx.discussion_target)) ? 'C4q' : 'C4n', { chosen: pick || '' });
    }
    return dec('chat', 'C4n');
  }
  return base;
}

/** 用上下文造 goal 的种子（不建任务，只供「已确认要执行」的那一刻调用）
 *  new52a1 · D-8：先过 pendingTaskSource —— 没有有效任务来源（空 raw / 纯确认 / 候选不具体 / 状态失效 / 跨 Session）
 *  一律返回 null（调用点降级为 clarify，不建 goal）。clarify 分支去掉「raw 兜底造 title + needsArtifact」的路径。 */
function goalFromContext(ctx, pick, userText) {
  const c = ctx || {};
  const chosen = String(pick || c.chosen || '').trim();
  const ref = String(c.referent || c.discussion_target || '').trim();
  if (N52A_D8_ON()) {
    const _s = pendingTaskSource(ctx, c.session_id || '');
    if (!_s.ok) return null;
  }
  if (c.kind === 'clarify' && !ref) {
    const raw = String(c.raw || '');
    let ex = extractGoalFromText(raw);
    if (!ex) {
      if (N52A_D8_ON()) return null;          // D-8：raw 抽不出任务 ⇒ 不造 goal（旧版这里会 needsArtifact 兜底）
      ex = { title: raw.slice(0, 60) || '任务', files: [], constraints: [], needsArtifact: true };
    }
    ex.needsArtifact = true;
    return { raw, ex, source: 'clarify.raw' };
  }
  const artifact = String(c.proposed_artifact || (Array.isArray(c.proposed_files) ? c.proposed_files[0] : '') || '').trim();
  const exU = extractGoalFromText(String(userText || '')) || { files: [], constraints: [] };
  const files = [];
  (exU.files || []).forEach((x) => { if (x && files.indexOf(x) < 0) files.push(x); });
  if (!files.length && artifact) files.push(artifact);
  const title = ((ref || String(c.raw || '').slice(0, 60) || String(userText || '').slice(0, 60)) + (chosen ? '（' + chosen + '）' : '')).slice(0, 80);
  const raw = title + (files.length ? '，保存为 ' + files.join('、') : '');
  return { raw, ex: { title, files: files.slice(0, 4), constraints: (exU.constraints || []).slice(0, 8), needsArtifact: true }, source: 'discuss.ctx' };
}

/** 讨论轮收尾：记录「这轮在讨论什么 / 我有没有提议执行」（记录讨论对象 ≠ 建任务）
 *  24 用例修订：否定轮 → status='revoked' 且不采信本轮回复里的提议（撤销后旧提案不得复用）；
 *  普通讨论轮 → status='discussing'，并记 proposals（互相独立的提议数）。 */
function recordDiscussContext(cfg, key, prevPend, userText, replyText) {
  const ut = String(userText || '').trim();
  const prev = (prevPend && (!prevPend.session_id || prevPend.session_id === key)) ? prevPend : null;
  const f = extractIntentFeatures(ut);
  const pick = optionPickOf(ut);
  const followup = isPureFollowup(ut);
  const topic = topicOf(ut);
  const offer = extractOfferFromReply(replyText);
  const neg = !!f.neg;
  const keep = !neg && followup && prev && prev.referent;
  const rec = buildPending(key, {
    raw: ut.slice(0, 200),
    kind: neg ? 'discuss' : 'discuss',
    count: 0,
    referent: neg ? (topic || (prev && prev.referent) || '') : (keep ? prev.referent : (topic || (prev && prev.referent) || '')),
    chosen: neg ? '' : (pick || (keep && prev && prev.chosen ? prev.chosen : '')),
    candidate_action: neg ? '' : (offer.candidate_action || ''),
    proposed_artifact: neg ? '' : (offer.proposed_artifact || ''),
    proposed_files: neg ? [] : (offer.proposed_files || []),
    proposals: neg ? 0 : (offer.proposals || 0),
    confirmation_required: neg ? false : !!offer.candidate_action,
    options: neg ? 0 : (keep && prev ? Math.max(offer.options || 0, prev.options || 0) : (offer.options || 0)),
    status: neg ? 'revoked' : 'discussing',
  }, neg ? null : prev);
  setPending(cfg, key, rec);
  try {
    console.log('[task-pending] discuss ctx referent="' + rec.referent + '" candidate=' + (rec.candidate_action ? 'yes' : 'no') +
      ' proposals=' + rec.proposals + ' artifact="' + rec.proposed_artifact + '" chosen="' + rec.chosen + '" options=' + rec.options + ' status=' + rec.status);
  } catch { /* ignore */ }
  return rec;
}

/* ===== new49b · 执行状态可信度（需求方审批口径：豆芽可以失败，但失败之后必须准确知道自己失败在哪里）=====
 * 三条硬规矩：
 *   ① 降级/失败不许"静默"：必须给出 状态条 + notice，且写明「失败在哪（exit code / 阶段）」；
 *   ② 说「没有写入任何文件」必须**真的**没写入 —— 按工具回执区分三态：
 *        none 没有发生写入 / partial 部分文件已写入，后续失败 / uncertain 写入结果无法确认；
 *   ③ produced 分两个概念：write_receipt（工具确认写入成功）与 verified_artifact（磁盘上确实存在），
 *      不许把"模型文本里说生成了"或"只有 pending 回执"当成真实产物。
 */
const DSH_HEALTH_FILE = 'dsh-health.jsonl';

function dshHealthFileOf(cfg) {
  try { return path.join(userDataDirOf(cfg), DSH_HEALTH_FILE); } catch { return ''; }
}
function recordDshHealth(cfg, rec) {
  const f = dshHealthFileOf(cfg);
  if (!f) return;
  try {
    try { if (fs.statSync(f).size > 200 * 1024) fs.renameSync(f, f.replace(/\.jsonl$/, '.1.jsonl')); } catch { /* 文件不存在=首次 */ }
    fs.appendFileSync(f, JSON.stringify(Object.assign({ ts: new Date().toISOString() }, rec || {})) + '\n', 'utf8');
  } catch (e) { console.warn('[dsh-health] write failed:', e && e.message); }
}

/** 把写文件类工具调用归成回执：state ∈ pending / ok / failed / cancelled（取自 ACP tool_call_update.status）。 */
function isWriteToolTitle(title) {
  const t = String(title || '').toLowerCase();
  return /(^|[^a-z_])(write|writefile|edit|create|new|patch|apply|save|append|insert|modify|update|replace|mkdir|touch|put|generate|export)|(写入|写文件|保存|创建|新建|编辑|修改|追加|导出|生成)/.test(t);
}

/** 从 ACP 工具帧里抠出「写到哪个文件」的线索（rawInput 优先，其次 rawOutput / content 文本）。只作线索，最终以磁盘是否存在为准。 */
function hintPathFromUp(up) {
  const U = up || {};
  const exts = /\.(?:md|markdown|docx|xlsx|pptx|pdf|html?|txt|csv|json)$/i;
  const keys = ['path', 'file_path', 'filePath', 'filename', 'fileName', 'file', 'dest', 'target', 'output', 'output_path', 'absPath', 'abs_path'];
  const scan = (obj, depth) => {
    if (!obj || depth > 3) return '';
    if (typeof obj === 'string') {
      const x = obj.trim();
      return (x.length <= 300 && exts.test(x) && !/[\r\n]/.test(x)) ? x : '';
    }
    if (Array.isArray(obj)) { for (const it of obj) { const r = scan(it, depth + 1); if (r) return r; } return ''; }
    if (typeof obj === 'object') {
      for (const k of keys) { if (obj[k] != null) { const r = scan(obj[k], depth + 1); if (r) return r; } }
      for (const k of Object.keys(obj)) { if (keys.indexOf(k) >= 0) continue; const r = scan(obj[k], depth + 1); if (r) return r; }
    }
    return '';
  };
  let h = scan(U.rawInput, 0) || scan(U.rawOutput, 0);
  if (h) return h;
  let raw = '';
  try { raw = JSON.stringify(Object.assign({}, U.rawInput || {}, { content: U.content, rawOutput: U.rawOutput })); } catch { raw = ''; }
  const m = /"(?:[^"\\]|\\.)*?\.(?:md|markdown|docx|xlsx|pptx|pdf|html?|txt|csv|json)"/i.exec(raw);
  if (m) { try { return JSON.parse(m[0]); } catch { /* fallthrough */ } }
  const m2 = /([A-Za-z0-9\u4e00-\u9fff_（）()·\-【】]{1,60}\.(?:md|markdown|docx|xlsx|pptx|pdf|html?|txt|csv|json))/i.exec(raw || '');
  if (m2) return m2[1];
  return '';
}

/**
 * 按工具回执判定「这一轮到底写没写」——三态，不许混成一句「没有任何文件写入」：
 *   none      没有写文件类回执（也没观察到写工具调用）
 *   partial   至少一个写回执 completed（且磁盘可见），但本轮整体失败/中断
 *   uncertain 有写工具调用但没拿到终态回执（超时 / 结果丢失 / 进程中断）
 *   all_ok    全部回执 completed（仅用于正常结束的轮次）
 */
function describeWriteState(receipts, cwd, opts) {
  const list = Array.isArray(receipts) ? receipts : [];
  const o = opts || {};
  const ok = list.filter((r) => r && r.state === 'ok');
  const failed = list.filter((r) => r && r.state === 'failed');
  const unknown = list.filter((r) => r && (r.state === 'pending' || r.state === 'unknown'));
  const verified = ok.filter((r) => r.path && r.exists);
  if (!list.length) return { state: 'none', text: '本轮没有发生任何文件写入（也没有写文件类工具调用）', ok: 0, failed: 0, uncertain: 0, verified: [] };
  if (unknown.length) {
    return {
      state: 'uncertain',
      text: '写入结果无法确认：有 ' + unknown.length + ' 个写请求没拿到工具回执（超时 / 结果丢失 / 进程中断），不能断定写成功，也不能断定没写'
        + (ok.length ? '；另有 ' + ok.length + ' 个写回执已成功' + (verified.length ? '（磁盘已确认：' + verified.map((r) => path.basename(r.path)).join('、') + '）' : '') : ''),
      ok: ok.length, failed: failed.length, uncertain: unknown.length, verified: verified.map((r) => r.path),
    };
  }
  if (ok.length && !o.allDone) {
    return {
      state: 'partial',
      text: '部分文件已写入（' + ok.length + ' 个写回执成功' + (verified.length ? '，磁盘已确认 ' + verified.length + ' 个：' + verified.map((r) => path.basename(r.path)).join('、') : '') + '），但本轮后续执行失败，**不算完成**',
      ok: ok.length, failed: failed.length, uncertain: 0, verified: verified.map((r) => r.path),
    };
  }
  if (ok.length && o.allDone) {
    return { state: 'all_ok', text: '写回执全部成功', ok: ok.length, failed: failed.length, uncertain: 0, verified: verified.map((r) => r.path) };
  }
  return { state: 'none', text: '有 ' + (failed.length || list.length) + ' 个写调用失败/被取消，**没有文件写入成功**', ok: 0, failed: failed.length, uncertain: 0, verified: [] };
}

/** new49f2 · 本轮写入事实（按工具回执如实说，不给用户错误执行状态）。
 *  需求方裁定一：「门禁没有自动修改文件」≠「Agent 没有创建或写入文件」；已写入就必须准确描述写入行为。 */
function describeTurnWriteFact(receiptView, goal) {
  const ok = (receiptView || []).filter((x) => x && x.state === 'ok');
  const failed = (receiptView || []).filter((x) => x && x.state === 'failed');
  const og = (goal && goal.overwriteGuard) || {};
  const restored = Array.isArray(og.restored) && og.restored.length;
  const shadow = Array.isArray(og.shadow) && og.shadow.length;
  const authorized = Array.isArray(og.authorized) && og.authorized.length;
  if (!ok.length) {
    if (failed.length) return '本轮没有文件写入成功（' + failed.length + ' 个写调用失败或被取消），没有新建或覆盖任何文件。';
    return '本轮没有文件写入回执：没有新建或覆盖任何文件。';
  }
  const names = [];
  for (const x of ok) { const n = x.path ? path.basename(String(x.path)) : ''; if (n && names.indexOf(n) < 0) names.push(n); }
  const confirmed = ok.some((x) => x.exists !== false);
  let s = '本轮已写入：' + (names.join('、') || '（未解析到文件名）') + (confirmed ? '（工具回执成功，磁盘已确认）' : '（工具回执成功，磁盘未确认存在）') + '。';
  if (authorized) s += '原稿已按你的授权覆盖（覆盖前已备份）。';
  else if (restored || shadow) s += '原始文件未被覆盖（旧稿已备份，新稿另存为新文件名）。';
  else s += '原始文件未被覆盖（本轮为新建文件）。';
  return s;
}

/** 失败原因归一：让"失败在哪"能写进状态条（阶段 + exit code + 一句话）。 */
function describeFailure(diag, msg) {
  const d = diag || {};
  const stageCN = ({ prepare: '启动阶段', start: '启动阶段', turn: '执行阶段', stream: '执行阶段' })[String(d.stage || '')] || '执行阶段';
  const codePart = (d.code != null && d.code !== '') ? (' exit code=' + d.code) : (/超时/.test(String(msg || '')) ? ' 工具调用超时' : '');
  let what = String(msg || '').replace(/\s+/g, ' ').slice(0, 140);
  if (d.code != null && d.code !== '' && !/exit code=/.test(what)) what += ' · exit code=' + d.code;
  if (/超时/.test(String(msg || ''))) what = 'dsh 工具调用超时（写入结果丢失）';
  else if (/服务器进程退出/.test(String(msg || ''))) what = 'dsh 服务器进程退出' + codePart;
  return { stage: d.stage || 'turn', stageCN, code: d.code == null ? null : d.code, text: 'dsh 在' + stageCN + '失败（' + what + '）' };
}

/**
 * 这句用户消息是什么类型？答案直接决定注进 prompt 的「本轮处理要求」：
 *   · 插问 / 子任务 / 约束修改 都不改变 primary_goal，只作为主任务的一部分被消化；
 *   · chat（new48）= 纯讨论 / 聊细节，不派活：不注册主任务、不写文件、不触发交付验收。
 */
function classifyUserTurn(text, goal) {
  const t = String(text || '').trim();
  if (!t) return 'answer';
  const short = t.length <= 24;
  if (/(取消|算了|不做了|别做了|先不做|放弃这个任务|终止这个任务|不用做了)/.test(t) && t.length <= 40) return 'cancel';
  if (/(完成了没|完成了没有|完成了吗|做完了吗|整体.{0,4}(完成|进度|状态)|进度(如何|怎么样|到哪)|进展(如何|怎么样)|目前.{0,6}(完成|进度|状态)|哪些.{0,4}没(有)?(完成|交|做)|还没完成的事项|未完成的事项|实际交付物)/.test(t)) return 'status_check';
  if (/^(按|就按|照).{0,12}(做|办|来|执行|写|生成)/.test(t)
    || /^(你看着办|你决定|你定|随便|都行|都可以|继续|接着做|继续做|开始吧|开始|动手吧|直接做|开干)/.test(t)
    || /^按\s*[A-Da-d]/.test(t) || /^[A-Da-d]$/.test(t)
    || (short && /(按我的想法做|你看着办|你定|随便做)/.test(t))) return 'decision';
  // new49d · E-6 回归发现：49a 的 isChatIntent（无 action+target 就判 chat）排在 constraint_update 之前，
  //   导致 new48 的「约束修改」对短句实际不可达（「预算改成 3 万以内」→ chat，约束没记进 goal）。
  //   修法：把约束修改提到前面，但**带商量词 / 问号 / 停手话**的一律仍走聊天（保持「先别写文件，我们聊聊…」是聊天）。
  const chatHint = /(聊|说说|讲讲|讨论|探讨|脑暴|头脑风暴|你觉得|你认为|怎么看|怎么想|为什么|如果|假设|举个例子|比如说|思路|想法|建议|有没有更好|[？?]|不要写了|别写了|不写了|不用写了)/;
  if (goal && /(先不要|先别|不要写|别写|不要提|别提|不写|去掉|删掉|改成|改为|换成|调整为|统一改成|约束|补充要求|暂不|不用写|不能写)/.test(t) && t.length <= 220 && !chatHint.test(t)) return 'constraint_update';
  // new48：聊细节先于「约束修改」判定 —— 「先别写文件，我们聊聊…」是聊天，不是改约束。
  if (isChatIntent(t)) return 'chat';
  if (/(顺便问|问一下|问下|请问)/.test(t)) return 'question';
  if (/(另外|顺便|帮我再|再帮我|再规划|再写|再做一个|再做一份|顺便做|顺手|再加一个|额外)/.test(t)) return 'new_subtask';
  if (/[？?]/.test(t) || /(哪个|哪些|是不是|能不能|可不可以|要不要|如何|怎么|为什么|多少|值得|优先|应该先|分析一下)/.test(t)) return 'question';
  return 'answer';
}

/** 在工作区里找一份交付物：先按相对/绝对路径，再按文件名递归兜底（模型常把文件放进 YYYY-MM-DD-产物名 子目录）。 */
function findDeliverableOnDisk(cwd, name) {
  const clean = String(name || '').trim();
  if (!clean) return '';
  try {
    const direct = path.isAbsolute(clean) ? clean : path.join(cwd, clean);
    if (fs.existsSync(direct) && fs.statSync(direct).isFile()) return direct;
  } catch { /* fallthrough */ }
  const target = path.basename(clean).toLowerCase();
  if (!target) return '';
  const stack = [String(cwd || '')];
  let n = 0;
  while (stack.length && n < 4000) {
    const dir = stack.pop();
    n += 1;
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (!e || !e.name || e.name.startsWith('.') || e.name === 'node_modules') continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { stack.push(full); continue; }
      if (e.name.toLowerCase() === target) return full;
    }
  }
  return '';
}

/** 交付验收（硬判据）：只看磁盘上有没有文件，不看模型嘴上说了什么。 */
function checkGoalDelivery(goal, cwd, acc) {
  if (!goal) return null;
  if (goal.status === 'cancelled') return { complete: false, cancelled: true, required: [], present: [], missing: [] };
  const req = Array.isArray(goal.required_deliverables) ? goal.required_deliverables.filter(Boolean) : [];
  if (req.length) {
    const present = [];
    const missing = [];
    for (const f of req) {
      const p = findDeliverableOnDisk(cwd, f);
      if (p) present.push({ name: f, path: p }); else missing.push(f);
    }
    return { complete: missing.length === 0, required: req, present, missing };
  }
  if (goal.needs_artifact) {
    const present = [];
    const seen = {};
    const cand = [];
    for (const p of (goal.produced || [])) cand.push(p);
    for (const d of ((acc && acc.deliverables) || [])) if (d && d.path) cand.push(d.path);
    for (const c of cand) {
      const p = findDeliverableOnDisk(cwd, c);
      if (p && !seen[p]) { seen[p] = 1; present.push({ name: path.basename(p), path: p }); }
    }
    return { complete: present.length > 0, required: ['（一份可交付文件）'], present, missing: present.length ? [] : ['（可交付文件）'] };
  }
  return { complete: true, required: [], present: [], missing: [] };
}

function goalKindHint(kind, goal, delivered) {
  const first = String((goal && goal.required_deliverables && goal.required_deliverables[0]) || '原始交付物');
  if (delivered) {
    // 主交付物已经在磁盘上：后续各轮只做「增量」，不许因为插问 / 子任务把主线弄丢或重造一遍。
    switch (kind) {
      case 'question':
        return '原始交付物「' + first + '」已经生成（见上）：先简短回答这个插问；若答案需要落进交付物，只在已生成的文件上做最小改动并说明改了哪一段；不要重写整篇、不要另起方案、不要弹选项块。';
      case 'new_subtask':
        return '主交付物「' + first + '」已经生成：按用户要求做这个子任务，回复里注明「这是附带的子任务，主交付仍是「' + first + '」」，子任务产物单独放、不要覆盖或替换主交付物。';
      case 'constraint_update':
        return '主交付物「' + first + '」已经生成：按这条新约束对已生成的文件做最小修改（改哪段说清楚），不是新任务。';
      case 'decision':
        return '主交付物「' + first + '」已经生成：若还有用户要求的收尾/修改就按你的判断做完；否则据实说明已经交付、还差什么，禁止再弹选项块。';
      case 'status_check':
        return '这是一次完成度检查：按上方「必交交付物（已存在 / 尚未生成）」+ 已登记子任务的磁盘真实情况回答——先给结论，再列已交付文件与未完成事项，禁止虚报。';
      case 'chat':
        return '这是纯对话 / 聊细节，不是派活：正面回答或一起把细节聊清楚就行，**不要改文件、不要写新文件、不要弹选项块、不要宣布完成**；他明确说「改 / 写 / 落盘」了再动「' + first + '」。结尾问一句「要不要我把这些改进文件里？」。他改条件（「预算太高」「压到 3 万」「换个做法」）⇒ 当成在改上一版：保留已定部分、把受影响的数字重算并列出前后对比，不要重起一套（2j）；他在问「怎么做 / 有没有更好的办法」这类开放问题 ⇒ 按【共创分支】给 2~3 套 + 各自风险 + 取舍 + 假设标注，敢反驳但要有依据。';
      default:
        return '主交付物「' + first + '」已经生成：本轮围绕已交付的文件做增量，不要重起炉灶。';
    }
  }
  switch (kind) {
    case 'new_goal':
      // new59 · 不是写作类的任务（做工具 / 网页 / 程序…）不再说「写作类一次成型，不要弹 A/B/C」——先走 2b 方案门问清再动手
      if (n59On() && n59GoalKind(goal) !== 'writing') {
        return '这是本轮才登记的主任务：**先别写文件、别跑命令**——按 2b 方案门走：先用 3~5 句推演（他是谁、拿去干什么、真正要的结果、他话里已经给了什么），给 ≤8 行方案（写清交付形态：网页 / exe / 单机还是多人用，各一句选它的后果），再问**一个**「答不同、产物就不同」的真问题（带默认答案，用户回「A」或「你看着办」就过）并**等回复**；必交文件名没定就等用户确认后按约定命名，**不许自己发明文件名先写文件占位**。只有用户本轮明确说了「不用问 / 直接做 / 别确认」才跳过这一步。';
      }
      return '这是本轮才登记的主任务：按上面锁定的目标、必交文件名、硬约束干活；写作类一次成型，不要弹 A/B/C 选项块，直接写完整篇并保存成必交文件名（放进工作区下 YYYY-MM-DD-产物名 文件夹里，文件名必须一致）。';
    case 'question':
      return '先正面、简短回答这个插问（≤1 屏，能给结论就给结论），用一句「回到你原来要的：<原始目标>」拉回来，然后**直接继续主任务**（必交文件「' + first + '」还没生成就本轮把它写出来）；不要为插问另起方案、不要弹选项块、不要把插问当成新项目。';
    case 'new_subtask':
      return '先按用户要求把这个子任务做完，并在回复里注明「这是附带的子任务，主交付仍是「' + first + '」」；做完回到主任务，子任务产物（排期表 / 提问词 / 策略文档）不能替代必交交付物，回复末尾必须写清主任务还缺什么。';
    case 'constraint_update':
      return '把这条当成对原始任务的约束更新（已记入上方硬约束，后续每轮都会自动带上），**不是新任务**；按新约束继续主任务，必交文件「' + first + '」还没生成就直接写出来。';
    case 'decision':
      return '用户已授权按你的判断做：立刻执行主任务、直接产出必交文件「' + first + '」，禁止再弹选项块、禁止再问第二遍。';
    case 'answer':
      return '这是对上一轮问题的回答 / 补充条件：据此继续主任务，别把它当成新任务，也别重新规划项目。';
    case 'status_check':
      return '这是一次完成度检查：按上方「必交交付物（已存在 / 尚未生成）」的磁盘真实情况回答——先给结论（整体：已完成 / 未完成），再列已交付文件与未完成事项，禁止虚报完成；若未完成，本轮直接继续把主任务做完（写出必交文件）。';
    case 'cancel':
      return '用户取消了原任务：确认取消、说明已经产出的文件在哪，不要再继续执行原任务。';
    case 'chat':
      return '这是纯对话 / 聊细节（在聊主任务的细节，不是派活）：正面回答、把细节聊清楚就行，**不要写文件、不要动「' + first + '」、不要弹选项块、不要宣布完成**；主任务状态没变（仍是上面写的状态）。结尾问一句「要不要我把这些改进方案 / 落成文件？」。他改条件（「预算太高」「压到 3 万」「换个做法」）⇒ 当成在改上一版：保留已定部分、把受影响的数字重算并列出前后对比，不要重起一套（2j）；他在问「怎么做 / 有没有更好的办法」这类开放问题 ⇒ 按【共创分支】给 2~3 套 + 各自风险 + 取舍 + 假设标注，敢反驳但要有依据。';
    default:
      return '继续服务原始目标，别把这一轮当成新项目。';
  }
}

/** new48 · 无主任务时判成「纯对话」：注一块对话模式，防止它抢着写文件 / 登记 todo / 报完成。 */
function buildChatBlock() {
  const lines = [];
  lines.push('【对话模式（引擎判定：本轮是讨论 / 问问题，不是派活）】');
  lines.push('- 本轮**只回答、只讨论**：不要写文件、不要落盘、不要调 todo_write 登记步骤、不要弹选项块、不要宣布「完成」、不要走 2b 的方案门。');
  lines.push('- 一次最多问一个关键问题（不弹选项块）。—— **例外**：本轮若另附了「活动策划 · 先对齐需求」块，以该块为准（命中活动时，把缺项合成一条清单一次问完；本条「一次最多问一个」「共创分支给 2~3 套」都让位）。');
  lines.push('- 本轮**只讨论，不得承诺执行**：不要写「我现在就去 / 我这边直接动 / 我先写起来 / 马上给你出文件」——要动手必须等用户明确授权。');
  lines.push('- 他问方案细节就按细节答：给具体做法、取舍、坑在哪、举个例子——像同事一起过方案那样说（一段一个点，≤1 屏）。');
  // new50b：原句「结尾一句：要不要我把这些落成文件？」与共创分支 7（只问一个收口问题、不写文件）打架，
  //   实机 8/12 题同时吐了「一个收口问题 + 要不要我落成方案」两个尾巴 ⇒ 统一成只问一个问题、不推销落文件。
  lines.push('- 结尾**只问一个**关键问题收口；**不要**在讨论轮追加「要不要我把这些落成文件 / 写成一份方案」这类提议（要写文件必须等用户明确说「做 / 写 / 生成」，引擎下一轮会判定是否授权）。');
  // ===== new50 · 认知线：共创分支（多方案 + 风险 + 取舍 + 假设标注 + 敢反驳 + 改条件要重算）=====
  lines.push('');
  lines.push('【共创分支（他在问「帮我想想 / 怎么做 / 有什么思路 / 有没有更好的办法」这类开放问题时按这段走，优先于上面的固定结尾格式）】');
  lines.push('1. 先拆问题（≤3 句）：他真正要的结果是什么、现在卡在哪、有哪几个变量在动（人群 / 机制 / 预算 / 时间 / 供给）——不要长篇铺垫。');
  lines.push('2. 给 **2~3 套真的不一样**的做法（不是同一套的三个名字）。每套写清：怎么做的（一两句）／适合什么情况／大概要花多少钱或多少人力／**最大的风险是什么**（风险要具体到「满减叠券会被老客薅穿」这种，不写「有一定风险」）。');
  lines.push('3. 摊开取舍：哪套最稳、哪套最猛、哪套最省；**默认推荐哪一套、为什么**。');
  lines.push('4. 至少有一处明确标「**这是我的假设**」：把没核实的信息单独列出来（已确认 / 假设 / 待确认，按 2j），不许混在正文里当事实。');
  lines.push('5. **他给的方案有硬伤就直说**（数字对不上、和上次决定打架、成本明显不划算、时间兜不住）——先给依据，再给替代，不许「好主意，就这么办」。');
  lines.push('6. 他说「预算太高 / 压到 3 万 / 换个做法」= 在改上一版：**保留已定部分，把受影响的数字重算并列出前后对比**（「原 5.2 万 → 现 2.96 万：砍了什么」），不要推翻重起一套。');
  lines.push('7. 结尾只问**一个**收口方向的问题（不弹选项块、不写文件、不承诺「我现在就做」）。');
  // new59 · 对话轮「先问清再拍板」（2026-12-29 需求方 P0：对话里专爱替人下结论 / 拍板）
  if (n59On()) {
    lines.push('');
    lines.push('【对话轮 · 先问清再给结论（new59，优先级高于上面「一次最多问一个」「不弹选项块」与 2j「推荐照给」）】');
    lines.push('- 他在问事 / 要建议 / 让你出主意时，先看关键前提齐不齐：给谁用、什么场景、现在卡在哪一步、预算或时间有多少、做过什么——缺了就先问。可以一条短清单问 2~3 个（每项写一句「为什么问」+ 一个默认值），并说清「先回这几个我再给结论」。');
    lines.push('- **没摸清前提之前，不许下「就选 A」「就这样做」「建议你选 X」这种替他拍板的结论**；也不许用「按你现在的情况…」这种替他定条件的句式。');
    lines.push('- 要给倾向只能给条件句：「如果你是要 X，那 A 更合适；如果是 Y，就 B」——条件留给他自己填。');
    lines.push('- 他只是在陈述、或问一个事实问题（不求建议）：直接答事实，不追加「我建议你…」的拍板。');
    lines.push('- 本条与 2j「推荐照给、方案照给，别因为条件没齐就不敢推荐」、口吻③「不把判断责任推回对方」冲突时，**对话轮以本条为准**：前提没问清 = 先问，不硬给结论。');
  }
  return '\n\n' + lines.join('\n');
}

/* ===== new51b · 运营能力线（③ 运营调研框架 / ④ 活动需求澄清 / ⑤ 视觉设计接入） =====
 * 需求方 2026-12-18 裁定：工程能力线（判断任务 / 执行 / 验证 / 失败处理）之外，独立建一条运营能力线
 * （研究市场 / 理解用户 / 制定策略 / 分析竞争 / 设计活动 / 创造内容）。
 * 三块都只是「本轮命中才注入的提示词块」，不是门禁 —— 判据只决定要不要把方法框架递到模型面前，
 * 做不做、怎么做仍然由模型判断；「查不到就说查不到」写进块里，不靠拦截。
 * 只注入文本，不改 intent / 不改 goal 判定（那些归 ①②，已冻结）。 */

const OPS_RESEARCH_RE = /(竞品|竞对|对手|对标|竞争格局|竞争分析|市场研究|行业研究)/;
// 注意：不把「落地页」算进活动信号 —— 做一个产品落地页不该被问活动 6 项（设计归 ⑤）
const ACTIVITY_RE = /(活动|展会|展台|展位|发布会|沙龙|快闪|路演|年会|开幕|店庆|促销|大促|campaign|会场|展区)/;

/** 逐条：这 6 项活动前置需求，文本里有没有提到（确定性判断，不靠模型自觉） */
const ACTIVITY_NEEDS = [
  { k: 'place', label: '活动地点（哪个城市 / 哪个场馆；线上还是线下）',
    re: /(上海|北京|广州|深圳|杭州|南京|苏州|成都|武汉|西安|青岛|郑州|长沙|厦门|合肥|济南|沈阳|天津|重庆|昆明|福州|南昌|贵阳|南宁|海口|三亚|大连|哈尔滨|长春|石家庄|太原|兰州|银川|西宁|乌鲁木齐|呼和浩特|[一-龥]{2,4}(?:市|区|县)|展馆|会展中心|会场|酒店|展厅|园区|线上|直播间|线下)/ },
  { k: 'audience', label: '用户人群（医生 / 诊所需求方 / 采购人员 / 经销商 / 技师…）',
    re: /(医生|牙医|诊所需求方|院长|店长|采购|经销商|代理商|技师|护士|学生|患者|客户是|面向|人群|C端|B端)/ },
  { k: 'budget', label: '活动预算（总预算多少；各部分有没有上限）',
    re: /(预算|经费|费用控制在|花费控制在|[0-9一二三四五六七八九十百千两]+(?:\.\d+)?\s*(?:万|千|元|块|w|k|W))/ },
  { k: 'venue', label: '场地条件（展馆 / 展位里有什么：面积、展台、大屏、舞台、灯光、电源、网络、已有物料）',
    re: /(展位|展台|展馆|场馆|场地|展区|展板|大屏|屏幕|舞台|灯光|音响|电源|网络|面积|平米|㎡|平方|设施|设备|桁架|桌椅|已有|布置|动线)/ },
  { k: 'goal', label: '活动目标（品牌曝光 / 客户引流 / 现场成交 / 产品发布…）',
    re: /(目标|目的|引流|曝光|成交|转化|获客|拉新|品牌|新品发布|发布|涨粉|留存|清库存|签单|招商|吸引|人气)/ },
  { k: 'time', label: '活动时间（日期、持续几天、准备周期）',
    re: /(时间|日期|几号|\d{1,2}\s*月|\d{1,2}\s*[日号]|一月|二月|三月|四月|五月|六月|七月|八月|九月|十月|十一月|十二月|元旦|春节|春季|国庆|618|双11|双十二|下周|本周|月底|月初|周末)/ },
];

/** 取最近 n 条用户消息拼起来（活动需求可能被拆成几轮说，不能只看最后一句） */
function recentUserTextOf(payload, n) {
  const msgs = payload && Array.isArray(payload.messages) ? payload.messages : [];
  const arr = [];
  for (let i = msgs.length - 1; i >= 0 && arr.length < (n || 6); i -= 1) {
    const m = msgs[i];
    if (!m || m.role !== 'user') continue;
    if (typeof m.content === 'string') arr.push(m.content);
    else if (Array.isArray(m.content)) arr.push(m.content.map((c) => (c && typeof c.text === 'string' ? c.text : '')).join('\n'));
  }
  return arr.join('\n');
}

/** 活动前置需求：返回 { hit, have:[key], missing:[key], labels } */
function activityNeedOf(text) {
  const t = String(text || '');
  const have = [];
  const missing = [];
  const labels = {};
  for (const it of ACTIVITY_NEEDS) {
    labels[it.k] = it.label;
    if (it.re.test(t)) have.push(it.k); else missing.push(it.k);
  }
  return { hit: ACTIVITY_RE.test(t), have, missing, labels };
}

/** ③ 运营调研框架（只在命中竞品/对手类话题时注入） */
function opsResearchBlock() {
  return [
    '【运营调研框架 · 竞品 / 市场研究（new51b ③，硬要求）】',
    '不是「查一串网站」，是按运营的调研方法做研究。做竞品研究按 8 层走，每层都要有证据（来源 + 日期）；查不到写「未获取到」，不许编：',
    '1. 企业及业务：企业背景、业务线、产品矩阵、商业模式、核心客户、公开规模口径（写清统计口径）。',
    '2. 商城及采购产品：双方商城、商品分类、价格带、活动、采购流程、特色功能（如清单导入 / 拍照识别）、用户体验——看采购链路，不只看首页。',
    '3. SEO 与 GEO：',
    '   · SEO：企业 / 商城 / 药品 / SaaS / 区域域名结构；关键词矩阵 8 类（品牌词 · 采购词 · 产品词 · 品牌商品词 · 问题词 · 规格词 · 经营词 · 合规词），每类给「例子 + 目标页面」；双方商城在相同关键词下的排名 / 落地页对比。',
    '   · GEO：GEO 六问——AI 需要能回答的 6 个问题：① 这家公司是谁？② 这个品牌和哪个公司什么关系？③ 提供什么商品和服务？④ 有哪些具体业务证据？⑤ 数据什么时候发布？⑥ 用户问具体问题时去哪找可靠答案？',
    '     实测多个 AI 对以上问题的回答与引用来源；看对方有没有官方问答库、有没有品牌实体消歧、有没有统一统计口径、有没有审核日期。',
    '4. 应用分发：苹果 App Store / 华为 / 小米 / OPPO / vivo / 应用宝 / 七麦（七麦是监测平台不是应用商店）；三态标注：已确认 / 待人工核实 / 未获取到——**没查到≠未上架**。',
    '5. 行业媒体与评估：36氪、亿欧、动脉网、行业报告（如毕马威）、融资记录、第三方评价（行业媒体看的是业务案例，不只是融资稿）。',
    '6. 新媒体运营（六平台各自看什么，不搞一稿六发）：抖音看账号、内容类型、播放表现、互动、活动传播；小红书看关键词、笔记内容、用户讨论、种草路径；快手看直播 / 区域经销 / 产品讲解；微信公众号看专业内容、活动公告、品牌知识；微博看企业动态、品牌公关；B站看长视频培训、产品教程。用户反馈（差评 / 投诉 / 评论区）同样要查。',
    '7. 市场活动与口碑：品牌活动、促销机制、展会、行业合作、用户评价、传播效果——只列该测的指标（活动品牌数 / 促销机制 / 活动效率 / 复购运营 / 库存运营），不凭活动页判谁的活动更有效。',
    '8. 竞争策略：竞争优势、弱点、机会、差异化方向、可执行建议（每条：依据 → 动作 → 预期效果）。',
    '每个渠道必须回答四件事：① 对方具体做了什么？② 有哪些真实内容 / 活动证据？③ 用户反馈和运营结果怎么样？④ 这件事对我们有什么启发？',
    '纪律：没找到账号不能假装分析过账号；没拿到播放量不能凭几个视频判断谁的传播力强；口径不同的数字不许放同一张表直接比；「暂无法定胜负 / 待人工核实」要明写。',
    '最终报告不是「我查了哪些网站」，而是「对方通过什么方式获得客户，我们能从中发现什么机会」。',
    '执行：先调 playbook_intel 拿报告结构；要联网就用 web-fetch 技能真检索（一次一个关键词、多组不同说法，关键结论抓原文核对）；本轮若只是讨论方法（对话模式），按对话模式只答不查。',
  ].join('\n');
}

/** ④ 活动策划前置需求澄清（文本命中活动类话题时注入；把「还缺哪几项」算好递给模型） */
function activityBlock(userText, allText) {
  // new55 · 指路轮不注这块：它写着「不要先摆 2~3 套做法」，与「先指方向」的块冲突（buildOpsAuxBlocks 那行原样不动）
  if (_guideThisTurn) return '';
  const need = activityNeedOf(allText || userText);
  if (!need.hit) return '';
  const haveLabs = need.have.map((k) => need.labels[k]);
  const missing = ACTIVITY_NEEDS.filter((it) => need.missing.indexOf(it.k) >= 0);
  const L = [];
  L.push('【活动策划 · 先对齐需求再出方案（new51b ④，硬要求）】');
  L.push('出活动方案（尤其是要落地执行的方案）前，这 6 项必须确认。引擎按对话已扫了一遍：');
  L.push('- 对话里已经提到：' + (haveLabs.length ? haveLabs.join('；') : '（一项都没提到）'));
  L.push('- 还缺：' + (missing.length
    ? missing.map((it, i) => '(' + (i + 1) + ') ' + it.label).join(' ')
    : '（6 项都齐了，可以直接出方案）'));
  L.push('怎么问：缺 ≥1 项时，把缺的合成**一条**简短清单一次问完（≤6 行、每项给一个默认值或推荐，例如「预算没说我就先按 3 万以内做」），再问「先按默认出初稿，还是等你补齐」。用户答「你看着办 / 按默认」→ 就按你写的默认假设直接做，并在方案开头一行写「以下按假设：…」。');
  L.push('信息不足时**不要**直接产出一份看似完整的活动方案（那就是在猜）。');
  // new53·A（2026-12-28）：本块与「对话模式·一次最多问一个」「共创分支·给 2~3 套做法」打架时，以本块为准。
  L.push('本块优先级最高：与「对话模式 · 一次最多问一个」「共创分支 · 给 2~3 套做法」「不要走方案门」冲突时，一律以本块为准——命中活动且缺项时，先发一条缺项清单（每项带默认值）等用户回，**不要**先给完整方案，**不要**先摆 2~3 套做法让用户挑。');
  L.push('例外：用户只是想聊创意、要几个点子（没说要方案 / 要执行）→ 先聊，不必把 6 项问齐；一旦要出方案或执行清单，就必须先过这一关。');
  L.push('「场地条件」尤其要问清楚：展馆 / 展位里已有的大屏、舞台、展台、灯光、电源、网络、面积、已有物料——已有的不重复采购，没有的预算和搭建方式完全不同。');
  return L.join('\n');
}

/** ⑤ 视觉设计：把 designMolds（数值规格 + 结构模具）接进 dsh 引擎 + 主题色先问一次 + 视觉验收。
 *  旧引擎 backend.js 一直在注入 designMolds，dsh 引擎 0 引用（需求方 2026-12-18 实测问题 5 的根因）。 */
function designThemeAskBlock(confirmedBrief) {
  const yes = !!confirmedBrief;
  return [
    '【视觉设计 · 先问一次主题色，再做，最后自检（new51b ⑤，硬要求）】',
    yes
      ? '1) 主题色 / 主视觉：**本轮已由引擎前置确认（见上方「已确认的设计 Brief」）**，直接按已确认内容开工，不要再重复询问主题色 / 视觉元素。'
      : '1) 主题色 / 主视觉：每个**新的**设计任务（网页 / 活动落地页 / 海报 / 长图），第一次动手前只问一次：「这次有没有指定主题色、主视觉、参考图，或者必须保留的品牌元素？没有的话，我先按青禾芽品牌绿 #90D12E 做默认设计。」',
    '   · 同一个项目后续的修改 / 返工 / 换一版，**不再重复问**；用户已经给过主题色 / 主视觉 / 品牌元素就不再问。',
    '   · 用户没答或说「你看着办」→ 直接用 #90D12E 作主色（按上面的 60/30/10 配中性色与辅助色），并在交付说明里**明确写**：「主题色按默认品牌绿 #90D12E；主视觉未指定，按 … 处理」。不要把默认假设说成用户指定的。',
    '   · 品牌元素：logo、品牌名写法（青禾芽 / 舒雅星系 / 中齿云彩）、禁用色（不用默认的蓝紫渐变模板感）。',
    '2) 设计约束（和上面的设计模具库 / 数值规格一起用，不是只换颜色）：品牌主色 / 辅助色 / 强调色（60/30/10）；字体层级与信息权重（≥3 档字号，hero 与正文拉开）；间距 / 对齐 / 留白（8px 栅格）；卡片 / 导航 / 按钮（hover / active / disabled 三态）/ 信息模块；图片比例、裁切、视觉风格统一；桌面 1280px 与移动 375px 两档都要看；页面主题与活动元素一致（主题色贯穿 CTA / 标签 / 强调线，不散落）。',
    '3) 视觉验收（交付前自己做，不合格先修再交）：用浏览器 / 截图类技能真的打开看桌面 + 移动两档（browser-verify / desktop-verify），逐项核对：横向溢出、对比度、hover 态、首屏有没有主视觉、CTA 是否一眼看到、有没有「像通用大模型生成的模板感」；把核对结果写进回复（看了哪两档、发现什么、改了什么）。禁止只写「已检查没问题」。',
  ].join('\n');
}

function designAuxBlock(userText, turnKind, confirmedBrief) {
  try {
    const dm = require('./designMolds');
    const mode = (turnKind === 'chat') ? 'QUESTION' : 'EXECUTE';
    const g = dm.gateDesignIntent({ text: userText, mode });
    const hit = !!(g && g.inject);
    if (turnKind === 'chat' && !hit) return '';
    if (!hit && !confirmedBrief) return '';
    const kinds = (confirmedBrief && Array.isArray(confirmedBrief.kinds) && confirmedBrief.kinds.length)
      ? confirmedBrief.kinds
      : ((g && g.kinds) || []);
    if (!kinds.length && !confirmedBrief) return '';
    const brief = dm.buildMoldBrief(kinds.length ? { kinds } : undefined);
    return '\n\n' + brief + '\n\n' + designThemeAskBlock(confirmedBrief);
  } catch (e) { console.warn('[dsh-engine] design block skipped:', (e && e.message) || e); return ''; }
}

/** 汇总本轮要追加的运营能力线文本（供 promptText 拼接；导出给单测） */
function buildOpsAuxBlocks(userText, turnKind, payload, confirmedBrief, confirmedActivity) {
  let out = '';
  const t = String(userText || '');
  try {
    if (OPS_RESEARCH_RE.test(t)) out += '\n\n' + opsResearchBlock();
    const allU = recentUserTextOf(payload, 6) || t;
    // new53·A：活动 Brief 已确认（confirmedActivity）→ 不再注「还缺…」清单块（那块会叫模型再问一遍），
    //   改由 confirmedActivity 确认块接管（见 promptText 拼接处）。
    const act = confirmedActivity ? '' : activityBlock(t, allU);
    if (act) out += '\n\n' + act;
    const ds = designAuxBlock(t, turnKind, confirmedBrief);
    if (ds) out += ds;
  } catch (e) { console.warn('[dsh-engine] ops aux blocks skipped:', (e && e.message) || e); }
  return out;
}

/** 每轮注入的「主任务锁定」块——放在用户消息之后（注意力最近处），优先级高于模型自己的规划的漂移。 */
function buildGoalBlock(goal, kind, cwd) {
  if (!goal) return '';
  const lines = [];
  lines.push('【主任务锁定（引擎侧任务状态·每轮强制核对；本轮用户消息不能覆盖它）】');
  lines.push('- 原始目标：' + goal.primary_goal);
  const req = Array.isArray(goal.required_deliverables) ? goal.required_deliverables.filter(Boolean) : [];
  if (req.length) {
    const st = req.map((f) => f + (findDeliverableOnDisk(cwd, f) ? '（已存在）' : '（尚未生成）')).join('、');
    lines.push('- 必交交付物（硬验收：磁盘上真实存在才算完成）：' + st);
  } else if (goal.needs_artifact) {
    lines.push('- 必交交付物：一份可交付文件（.md / .docx / .xlsx / .pptx / .pdf 等），必须在工作区里真的写出来');
  }
  if (Array.isArray(goal.constraints) && goal.constraints.length) {
    lines.push('- 硬约束（每一轮都要遵守，写进交付物里）：' + goal.constraints.slice(0, 10).map((c, i) => '(' + (i + 1) + ') ' + c).join('；'));
  }
  if (Array.isArray(goal.subtasks) && goal.subtasks.length) {
    lines.push('- 已登记的子任务（都不替代主交付物）：' + goal.subtasks.slice(-4).map((s) => s && s.t ? s.t : String(s)).join('；'));
  }
  lines.push('- 主任务状态：' + (GOAL_STATUS_CN[goal.status] || goal.status)
    + (goal.deliveredAt ? '（' + String(goal.deliveredAt).slice(0, 10) + ' 已交付）' : '')
    + '｜已聊 ' + (goal.turns || 0) + ' 轮');
  // new56 · 断轮恢复：本任务已落盘的文件（换会话 / 上下文丢失时，模型能据此接着改，而不是重写一篇）
  try {
    const donePaths = [];
    const srcP = (Array.isArray(goal.produced) ? goal.produced : []).concat(Array.isArray(goal.touched) ? goal.touched : []);
    for (const p1 of srcP) {
      const s1 = String(p1 || '');
      if (!s1 || donePaths.some((x) => path.basename(x) === path.basename(s1))) continue;
      try { if (fs.existsSync(s1)) donePaths.push(s1); } catch { /* ignore */ }
    }
    if (donePaths.length) {
      lines.push('- 本任务已落盘的产物（磁盘上真实存在；接着改它就对了——**先读再改，不要另写一份新文件、不要另起一套**）：'
        + donePaths.slice(0, 6).map((x) => path.basename(x) + '（' + x + '）').join('；'));
    }
  } catch { /* ignore */ }
  lines.push('- 本轮用户消息类型：' + (TURN_KIND_CN[kind] || kind || '普通对话'));
  lines.push('- 本轮处理要求：' + goalKindHint(kind, goal, goal.status === 'done'));
  lines.push('- 完成判定（引擎每轮硬核对，不看你说没说）：只有必交交付物文件真实存在、内容完整，才能说「原始任务完成」。子任务 / 方案文档 / 排期表做完了但必交文件还没生成 ⇒ 不许说「完成」，必须明说「<子任务> 已完成，但原始任务要求的 <必交文件> 尚未生成，整体任务仍进行中」。');
  return '\n\n' + lines.join('\n');
}

/** 收尾的「交付验收」硬话术：由引擎写进回复正文末尾（模型自己说没说都要有）。 */
function buildAcceptanceBlock(goal, verdict) {
  if (!goal || !verdict) return '';
  const has = (verdict.present || []).map((p) => path.basename((p && (p.path || p.name)) || '')).filter(Boolean);
  const miss = (verdict.missing || []).map(String).filter(Boolean);
  const lines = ['', '', '---', '【交付验收（引擎按磁盘上的真实文件判定）】'];
  lines.push('- 原始目标：' + goal.primary_goal);
  if (has.length) lines.push('- 已生成：' + has.join('、'));
  lines.push('- 尚未生成：' + (miss.length ? miss.join('、') : '（无）'));
  // new48：名字对不上时把「已经写出来但名字不一样」的文件列出来，避免用户以为什么都没做。
  const others = (goal.produced || []).map((p) => path.basename(String(p || ''))).filter((n) => n && has.indexOf(n) < 0 && miss.indexOf(n) < 0).slice(0, 3);
  if (miss.length && others.length) {
    lines.push('- 名字对不上：磁盘上已生成 ' + others.join('、') + '，但要求的文件名是「' + miss[0] + '」（一字不差才算数，改名即可）');
  }
  const subs = Array.isArray(goal.subtasks) && goal.subtasks.length ? goal.subtasks.slice(-2).map((s) => (s && s.t) || '').filter(Boolean).join('；') : '';
  lines.push('- 结论：' + (subs ? '子任务（' + subs.slice(0, 80) + '）已经做了，但' : '') + '原始任务还没完成——必交交付物「' + miss.join('、') + '」还没生成，整体任务仍处于进行中。');
  lines.push('- 下一步：继续把「' + (miss[0] || '必交文件') + '」写出来（文件名必须与之一致），写完才算交付。');
  return lines.join('\n');
}

function resolveModel(cfg) {
  const fromCfg = cfg && typeof cfg.dshModel === 'string' ? cfg.dshModel.trim() : '';
  return String(fromCfg || process.env.DOUYA_DSH_MODEL || 'deepseek-flash').trim() || 'deepseek-flash';
}

/**
 * ACP 的 model 选项在多个 provider 下重名（deepseek-official / deepseek-account 都有 flash/pro），
 * 只传裸模型名会被拒绝。这里把「provider + model」解析成 dshClient 认的 JSON 路由。
 * 已是 JSON 路由的原样返回；provider 可用 cfg.dshProvider / DOUYA_DSH_PROVIDER 覆盖。
 */
function resolveModelRoute(cfg, model) {
  const m = String(model || '').trim();
  if (!m) return m;
  if (m.startsWith('[')) return m;
  const provider = String((cfg && cfg.dshProvider) || process.env.DOUYA_DSH_PROVIDER || 'deepseek-account').trim() || 'deepseek-account';
  return JSON.stringify([provider, m]);
}

/** 任务越像「开发」，给的思考预算越高（V4.1-Flash 支持 off/low/high/max）。 */
function resolveEffort(userText, cfg) {
  const fromCfg = cfg && typeof cfg.dshEffort === 'string' ? cfg.dshEffort.trim() : '';
  const forced = String(fromCfg || process.env.DOUYA_DSH_EFFORT || '').trim();
  if (forced) return forced;
  const t = String(userText || '');
  if (/(写|改|修复|重构|开发|实现|调试|测试|部署|脚本|代码)/.test(t) || t.length > 240) return 'max';
  return 'high';
}

/** 当前登录账号 / 本地数据目录（打包后是 %APPDATA%\douya-claw）。 */
function userDataDirOf(cfg) {
  const c = cfg || {};
  return c.userDataDir
    || process.env.DOUYA_USER_DATA_DIR
    || path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'douya-claw');
}

/**
 * 本轮要不要换「更聪明的模型」：
 *   · 简单闲聊/问答 → 基础模型（默认 deepseek-flash / V4.1-Flash）；
 *   · 代码/调试/分析/长任务 → 复杂模型（默认 deepseek-v4-pro），可关：
 *     DOUYA_DSH_SMART_ROUTING=0 关闭；DOUYA_DSH_MODEL_COMPLEX 改复杂模型。
 */
function isComplexRequest(userText) {
  const t = String(userText || '');
  return /(代码|脚本|开发|调试|重构|修复|部署|架构|报错|bug|性能|数据库|接口|爬虫|测试|算法|分析|方案|PPT|ppt|文档|报告|excel|表格|材料|汇报|总结|策划|白皮书|新闻稿|公众号|软文|说明书|手册|制度|流程|合同|标书|提案|介绍|培训)/.test(t) || t.length > 120;
}

/** 短确认语（「可以」「按这个方向做」）：本身没有任务信息，不能据此把模型降回 flash。 */
function isShortConfirmation(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 30) return false;
  return /^(可以|没问题|按这个方向(做|来|办|吧)?|就按这个方向(做|来|办|吧)?|按这个|就按这个|就这样|开始|继续|做吧|好的|好|行|嗯|对|是|确认|收到|ok|okay|yes)([！!。.,，\s]|$)/i.test(t);
}

/**
 * 模型路由用的文本。
 *
 * 2026-11-17 需求方反馈「做文档/方案有点笨」：发现 smart routing 只看**当前这一句**。
 * 典型链路：用户说「帮我写一份方案」→ 路由到复杂模型 → 豆芽按协议问「按这个方向做吗？」
 * → 用户回「可以/按这个方向」→ 这句又短又没有关键词 ⇒ 路由回 flash ⇒ 真正写方案的那轮
 * 反而用最便宜的模型。这里在当前是短确认时把最近几条用户消息一起纳入判定。
 */
function routeTextForModel(payload) {
  const current = lastUserText(payload);
  if (!isShortConfirmation(current)) return current;
  const msgs = payload && Array.isArray(payload.messages) ? payload.messages : [];
  const users = msgs
    .filter((m) => m && m.role === 'user' && typeof m.content === 'string')
    .map((m) => m.content);
  // 去掉最后一条（就是 current），把前面的上下文带进来；最多 4 条。
  const prev = users.slice(0, -1).slice(-4).join('\n');
  return (prev + '\n' + current).trim();
}

function resolveTurnModel(cfg, userText) {
  const base = resolveModel(cfg); // cfg.dshModel / DOUYA_DSH_MODEL / deepseek-flash
  const smart = String(process.env.DOUYA_DSH_SMART_ROUTING || '1') !== '0';
  if (!smart || !isComplexRequest(userText)) return base;
  const c = cfg || {};
  const explicit = String(c.dshComplexModel || process.env.DOUYA_DSH_MODEL_COMPLEX || '').trim();
  // new49d · 修复（E-6 回归发现）：只显式配了 dshModel（公司网关的 deepseek-v4-pro-wb）时，
  //   不许再默默切到账号版 deepseek-v4-pro —— 网关不认这个模型，session/set_config_option 直接回
  //   「unknown reasoning effort for douya-gw/deepseek-v4-pro」⇒ prepare failed ⇒ 整轮降级；
  //   「方案/文档/分析/报告」这类最常见的活全都命中，等于一有正事就退回 legacy。
  const complex = explicit || (typeof c.dshModel === 'string' && c.dshModel.trim() ? base : 'deepseek-v4-pro');
  return complex || base;
}

/**
 * 2026-12-24 · 取本轮上下文文本（企业 / 项目 / 任务，渲染层 FM() 拼好的那一段）。
 * 前端 /api/chat 传的 context 是对象 {text, companyContext, workspaceContext, ...}；
 * 旧代码只用 typeof === 'string' 取 → 恒空 → 人设块里「公司/工作上下文」整段不出现（建了企业也吃不到）。
 * 与 legacy injectExpertSystemMessage（backend.js）同口径：对象取 .text；字符串原样。
 */
function contextTextOf(payload) {
  const c = payload && payload.context;
  if (typeof c === 'string') return c;
  if (c && typeof c === 'object' && typeof c.text === 'string') return c.text;
  return '';
}

/** 人设 + 公司上下文 + 最近活动：只在主对话注入，chat-once 不注入（避免污染 JSON）。 */
function buildPersonaPrompt(payload, cfg) {
  try {
    const { buildPersonaBlock, collectActivityDigest, readAccountName } = require('./douyaPersonaDsh');
    const ud = userDataDirOf(cfg);
    const name = String((payload && payload.username) || '').trim() || readAccountName(ud);
    const ctxRaw = contextTextOf(payload);
    let digest = '';
    try { digest = collectActivityDigest(ud, { limit: 6 }); } catch { digest = ''; }
    return buildPersonaBlock({
      userName: name,
      companyContext: ctxRaw.slice(0, 2600),
      activityDigest: digest,
    });
  } catch (e) {
    console.warn('[dsh-engine] persona 注入失败（不影响本轮）:', e && e.message);
    return '';
  }
}

/** new33 · 子进程环境瘦身：剔除宿主工具链的大变量 / Node 注入项；仍超预算时丢最长的那几个。 */
function envShrink(src, opt) {
  const o = opt || {};
  const out = {};
  const drop = /^(CODEBUDDY|WORKBUDDY|CLAUDE|COZE|NODE_OPTIONS|NODE_EXTRA_CA_CERTS|npm_|YARN_|PNPM_|ELECTRON_NO_ATTACH_CONSOLE|ELECTRON_ENABLE_LOGGING|ELECTRON_RUN_AS_NODE|GOOGLE_API_KEY|CHROME_DESKTOP)/i;
  for (const k of Object.keys(src || {})) {
    if (drop.test(k)) continue;
    if (!o.keepNode && /^NODE_/i.test(k) && k !== 'NODE_ENV') continue;
    out[k] = src[k];
  }
  const total = () => Object.keys(out).reduce((n, k) => n + k.length + String(out[k]).length + 2, 0);
  const max = Number(o.maxTotal) || 20000;
  if (total() > max) {
    // 超预算：把超长变量（>512）按长度倒序丢，直到回到预算内
    const big = Object.keys(out).filter((k) => String(out[k]).length > 512).sort((x, y) => String(out[y]).length - String(out[x]).length);
    for (const k of big) { if (total() <= max) break; delete out[k]; }
  }
  return out;
}

function workspaceOf(cfg) {
  const p = process.env.AGENT_WORKSPACE
    || (cfg && (cfg.agentWorkspace || cfg.workspace))
    || path.join(os.homedir(), 'douya-claw-workspace');
  try { fs.mkdirSync(p, { recursive: true }); } catch { /* 已存在或不可创建，后面会报 */ }
  return p;
}

/** 打包后 skills 在 resources/skills；开发/测试时在仓库根 skills/。 */
function skillsDir() {
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'skills') : '',
    // 打包后 process.execPath 在安装根目录，skills 是 resources/skills（extraResources，不在 asar 内）。
    // ELECTRON_RUN_AS_NODE 模式下 resourcesPath 未必可靠，所以这条候选必须有。
    path.join(path.dirname(process.execPath), 'resources', 'skills'),
    path.join(__dirname, '..', '..', 'skills'),
    path.join(__dirname, '..', '..', '..', 'skills'),
  ].filter(Boolean);
  for (const c of candidates) { try { if (fs.existsSync(c)) return c; } catch { /* ignore */ } }
  return path.join(__dirname, '..', '..', 'skills');
}

/** 打包后 python 在 resources/python-runtime；开发/测试时在仓库根 python-runtime。 */
function pythonRuntimeDir() {
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'python-runtime') : '',
    path.join(path.dirname(process.execPath), 'resources', 'python-runtime'),
    path.join(__dirname, '..', '..', 'python-runtime'),
  ].filter(Boolean);
  for (const c of candidates) { try { if (fs.existsSync(c)) return c; } catch { /* ignore */ } }
  return '';
}

/**
 * 从 config.json + connector-tokens.json 拼出技能 ctx（与 skills.js 同源），
 * 通过 DOUYA_SKILL_CTX 传给 MCP 桥。token 只在本机子进程环境里，不落日志。
 */
function buildSkillCtx(cfg) {
  const c = cfg || {};
  let tokens = {};
  try {
    const userData = c.userDataDir
      || process.env.DOUYA_USER_DATA_DIR
      || path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'douya-claw');
    const fp = path.join(userData, 'connector-tokens.json');
    if (fs.existsSync(fp)) tokens = JSON.parse(fs.readFileSync(fp, 'utf8')) || {};
  } catch { tokens = {}; }
  const tok = (id) => {
    const t = tokens && tokens[id];
    return t && typeof t.access_token === 'string' ? t.access_token : '';
  };
  return {
    kq: {
      baseURL: c.shopBaseURL || '',
      account: c.shopAccount || '',
      apiKey: c.shopApiKey || '',
      token: tok('shop-a') || c.shopToken || '',
    },
    mmm: {
      baseURL: c.mmmBaseURL || '',
      account: c.mmmAccount || '',
      apiKey: c.mmmApiKey || '',
      token: tok('shop-b') || c.mmmApiKey || '',
    },
    geo: {
      baseURL: c.geoBaseURL || '',
      token: tok('doudou-ai') || '',
    },
    wx: { appId: c.wxAppId || '', appSecret: c.wxAppSecret || '' },
  };
}

/**
 * 把豆芽的 49 个技能作为 stdio MCP server 挂进 DSH 会话。
 *
 * 关键点：
 *   · command 必须是绝对路径（ACP 会校验）；打包后 process.execPath 是豆芽自己的 exe，
 *     用 ELECTRON_RUN_AS_NODE=1 让它以纯 node 模式跑 MCP server（Electron 的 node 模式支持 asar）。
 *   · skills 与 python-runtime 在打包后位于 resources/ 下，显式用环境变量告诉桥，别让它猜。
 *   · 技能需要的商城/GEO/微信上下文（含 token）通过 DOUYA_SKILL_CTX 传子进程，桥据此构造 ctx。
 *   · DOUYA_DSH_SKILLS=0 可关闭（排查时隔离用）。
 */
function skillMcpServers(cfg) {
  if (String(process.env.DOUYA_DSH_SKILLS || '1') === '0') return [];
  const bridge = path.join(__dirname, 'dshSkillsBridge.js');
  try { if (!fs.existsSync(bridge)) return []; } catch { return []; }
  // new33 · MCP 桥 env 瘦身：原来把整个 process.env 塞进 ACP env（有序 name/value 数组）——
  //   宿主环境一旦有大变量（CODEBUDDY_MCP_CONFIG 15KB 之类），整块环境超过 Windows 32,767 字符上限，
  //   dsh 起来之后 CreateProcess 拉 douya-skills 桥失败 → session/new 报
  //   [-32603] mcp-client(douya-skills): initial connection or tool synchronization failed。
  const envObj = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    DOUYA_SKILLS_DIR: skillsDir(),
    DOUYA_SKILL_CTX: JSON.stringify(buildSkillCtx(cfg)),
  };
  const py = pythonRuntimeDir();
  if (py) envObj.PYTHON_RUNTIME_DIR = py;
  // ACP 的 env 是**有序 name/value 条目数组**（不是对象）；传对象会被 entriesToRecord 拒掉。
  const env = Object.keys(envObj)
    .filter((k) => envObj[k] !== undefined && envObj[k] !== null)
    .map((k) => ({ name: k, value: String(envObj[k]) }));
  return [{ name: 'douya-skills', command: process.execPath, args: [bridge], env }];
}

function sessionKeyOf(payload) {
  return String(
    (payload && (payload.sessionId || payload.taskId || payload.conversationId))
      || ((payload && payload.username) || 'anon') + ':default',
  );
}

function lastUserText(payload) {
  const msgs = payload && Array.isArray(payload.messages) ? payload.messages : [];
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    const m = msgs[i];
    if (!m || m.role !== 'user') continue;
    if (typeof m.content === 'string') return m.content;
    if (Array.isArray(m.content)) {
      return m.content.map((c) => (c && typeof c.text === 'string' ? c.text : '')).join('\n');
    }
  }
  return '';
}

/**
 * DSH 权限判定（纯函数，供单测与 onPermission 共用）：
 *   · fullAccess=true → 一律 allow（UI「允许完全访问」写入 config.dshFullAccess）；
 *   · 默认 → 只允许工作区 cwd 内的绝对路径；可识别出越界绝对路径时 deny，并标记本轮被拦。
 * 拿不到可靠路径时 fail-open（allow），交给 DSH 自己的沙箱兜底，不假装拦住了。
 */
function flattenStrings(v, out, depth) {
  if (depth > 5 || out.length > 200) return;
  if (typeof v === 'string') { out.push(v); return; }
  if (!v || typeof v !== 'object') return;
  if (Array.isArray(v)) { for (const x of v) flattenStrings(x, out, depth + 1); return; }
  for (const k of Object.keys(v)) flattenStrings(v[k], out, depth + 1);
}

function decidePermission(params, cwd, fullAccess) {
  if (fullAccess) return { decision: 'allow', denied: false };
  const cwdNorm = String(cwd || '').replace(/[\\/]+$/, '').toLowerCase();
  // 拿不到工作区基准时 fail-open：不拿“我不知道”当“不许用”。
  if (!cwdNorm) return { decision: 'allow', denied: false };
  const strs = [];
  flattenStrings(params, strs, 0);
  for (const s of strs) {
    const hits = s.match(/[A-Za-z]:[\\/][^\s"'<>|?*]*/g) || [];
    for (const hit of hits) {
      const p = hit.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
      if (p === cwdNorm || p.startsWith(cwdNorm + '\\')) continue;
      return { decision: 'deny', denied: true };
    }
  }
  return { decision: 'allow', denied: false };
}

async function ensureClient(cwd) {
  if (_client && _clientCwd === cwd) return _client;
  if (_client) { try { await _client.dispose(); } catch { /* ignore */ } _client = null; sessions.clear(); }
  const { createDshClient } = require('./dshClient');
  _client = createDshClient({
    cwd,
    logger: {
      info: (...a) => console.log('[dsh-engine]', ...a),
      warn: (...a) => console.warn('[dsh-engine]', ...a),
      error: (...a) => console.error('[dsh-engine]', ...a),
    },
    // 权限：默认只有工作区内路径自动允许；越界拒绝并记录，本轮结束提示用户可切换「允许完全访问」。
    onPermission: (params) => {
      const r = decidePermission(params, _clientCwd, _fullAccess);
      if (r.denied) _deniedThisTurn = true;
      return r.decision;
    },
  });
  _clientCwd = cwd;
  await _client.start();
  return _client;
}

function sseSender(res) {
  let closed = false;
  res.on('close', () => { closed = true; });
  return (obj) => {
    if (closed) return;
    try { res.write('data: ' + JSON.stringify(obj) + '\n\n'); } catch { closed = true; }
  };
}

/**
 * new45 · 把用户本轮拖进来/选进来的本地文件解析成正文。
 * 背景：resolveAttachments 只在 backend 的 legacy 问答链路里调（backend.js:6222），
 *   dsh 引擎从 runDshChatTurn 进来就 return 了，payload.attachments 被整个丢掉 ⇒
 *   用户拖 4 个文件进来，模型只看到「附件是空的」，只能靠文件名猜。
 * 做法：优先复用 backend 的 resolveAttachments（文本直读 / Office·PDF 走 doc-read / 图片走视觉+OCR）；
 *   拿不到就退化成「把路径列出来，让模型自己用 doc-read 读」。
 */
async function buildAttachmentBlock(payload, cfg) {
  const atts = (Array.isArray(payload && payload.attachments) ? payload.attachments : []).filter((a) => a && a.path);
  if (!atts.length) return '';
  let txt = '';
  try {
    const be = require('./backend');
    const sk = (typeof be.getSkills === 'function') ? be.getSkills() : [];
    if (be && typeof be.resolveAttachments === 'function') txt = await be.resolveAttachments(atts, sk, cfg);
  } catch (e) {
    console.warn('[dsh-engine] resolveAttachments 失败，退回只给路径:', e && e.message);
  }
  if (!txt) {
    txt = '用户本轮附带了 ' + atts.length + ' 个本地文件，正文还没预读，请立刻用 doc-read / file-read 技能逐个读取：\n' + atts.map((a) => '- ' + a.path).join('\n');
  }
  return '\n\n【用户本轮拖入的本地文件（' + atts.length + ' 个），正文如下——优先据此回答】\n' + txt + '\n（以上是文件正文，不是用户新说的话；某张图片没写画面内容就是没读到，别编）';
}

/** 把一次 DSH 提示词跑成豆芽的 SSE 帧。 */
async function runDshChatTurn({ payload, res, cfg, allowFallback }) {
  const send = sseSender(res);
  const cwd = workspaceOf(cfg);
  const userText = lastUserText(payload);
  _fullAccess = !!((cfg || {}).dshFullAccess);
  _deniedThisTurn = false;
  if (!userText.trim()) {
    send({ type: 'phase', phase: 'error', label: '没有可发送的用户消息' });
    res.end();
    return;
  }

  const key = sessionKeyOf(payload);
  // new47 · 主任务锁定：加载/登记/分类/更新（详见文件上方「主任务锁定」段）。
  //   目标一旦登记就跨轮持久（task-goals.json），插问、子任务、约束修改都只改约束/子任务，不改 primary_goal。
  let goal = null;
  let turnKind = 'unknown';
  let sameGoal = false;
  let isChatTurn = false;
  let pend0 = null;
  let clarifyReason = '';
  try {
    loadGoals(cfg);
    goal = goals.get(key) || null;
    const ut = String(userText || '').trim();
    // new49a-rev3：先读上下文，再做「带上下文的意图判定」（讨论对象 ≠ 待执行任务）
    const pend = N49A_ON() ? getPending(cfg, key) : null;
    pend0 = pend;
    let it = N49A_ON() ? resolveTurnIntent(ut, pend, Date.now(), key) : intentOf(ut);
    // new55 · 苍蓝星（2026-12-28 需求方批）：员工不知道怎么做 → 指方向（不建 goal、不弹问卷、不写文件）。
    //   只在「没有主任务」且意图落在 chat/clarify 时接管；已有主任务时的插问不抢（交回 goalBlock）。
    _guideThisTurn = null;
    try {
      const gd = require('./guidanceGuard').detect(ut);
      if (gd && gd.stuck && !goal && (it.intent === 'chat' || it.intent === 'clarify')) {
        _guideThisTurn = gd;
        it = Object.assign({}, it, { intent: 'chat', rule: 'G1' });
        console.log('[guide] stuck(' + gd.mode + ') → 指方向（不建 goal / 不写文件 / 不弹问卷）| "' + String(ut).slice(0, 40) + '"');
      }
    } catch (e) { console.warn('[guide] detect failed（不影响本轮）:', e && e.message); }
    // new52a2 · D-1：混合句只把「正向指令子句」当任务文本（否定子句不进 goal / 不进 constraints 抽取）；
    //   单句或 D1 关闭时 taskText ≡ ut（逐行等价 new52a1）。模型可见对话历史仍原样，不裁剪。
    const _anG = N52A_D1_ON() ? analyzeUtterance(ut) : null;
    const taskText = (_anG && _anG.multi && _anG.pos && _anG.posClauses.length)
      ? _anG.posClauses.map((c) => c.text).join('，') : ut;
    clarifyReason = it.intent === 'clarify' ? String(it.rule || '') : '';
    // 24 用例 · 否定/撤销 与 换话题：**在判定点就作废旧上下文**，不等回复回来
    //   （回复失败/模型报错时 pending 不会走 recordDiscussContext，旧候选动作不能靠它复活）
    if (pend) {
      const _tp = (it.intent === 'chat' && !isPureFollowup(ut)) ? topicOf(ut) : '';
      const _topicChanged = !!(_tp && _tp !== String(pend.referent || pend.discussion_target || ''));
      if (it.revoke || _topicChanged) {
        setPending(cfg, key, buildPending(key, {
          raw: ut.slice(0, 200), kind: 'discuss',
          referent: it.revoke ? (pend.referent || _tp || '') : _tp,
          chosen: '', candidate_action: '', proposed_artifact: '', proposed_files: [],
          proposals: 0, confirmation_required: false, options: 0,
          status: it.revoke ? 'revoked' : 'discussing',
          reason: it.rule || '',
        }, null));
        console.log('[task-pending] ' + (it.revoke ? 'revoked' : 'topic-changed') + '(rule=' + it.rule + ') → 清掉旧候选动作 referent="' + (it.revoke ? (pend.referent || '') : _tp) + '"');
      }
    }
    if (!goal) {
      // new49a：先分三态（work / clarify / chat），不再只做二选一。
      if (it.intent === 'clarify') {
        const cnt = (pend && pend.count) || 0;
        if (cnt < 2) {
          // 模糊授权：不建 goal、不动手，只记一条 pending（下一轮「好，改吧」即可消解）
          const _cpatch = {
            raw: ut, count: cnt + 1, kind: 'clarify', confirmation_required: true, reason: it.rule || '',
            referent: (pend && pend.referent) || topicOf(ut) || '',
            candidate_action: (pend && pend.candidate_action) || '',
            proposed_artifact: (pend && pend.proposed_artifact) || '',
            proposed_files: (pend && pend.proposed_files) || [],
            proposals: (pend && pend.proposals) || 0,
            chosen: it.chosen || (pend && pend.chosen) || '',
            options: (pend && pend.options) || 0,
            status: 'pending_confirm',
          };
          // new52a1 · D-8：记下「这条 clarify 的任务来源」（raw 本身是不是一句完整任务）——只增字段，不影响旧读取
          if (N52A_D8_ON()) _cpatch.candidate_source = hasTaskContent(ut) ? 'clarify_raw' : '';
          setPending(cfg, key, buildPending(key, _cpatch, pend));
          turnKind = 'clarify';
        } else {
          turnKind = 'chat';   // 连续问过两次仍不明确 → 不再追问，按聊天处理
          clearPending(cfg, key);
        }
      } else if (it.intent === 'work' && pend && (it.rule === 'C1' || it.rule === 'C2' || it.rule === 'C4')) {
        // new49a-rev3 · 上下文消解：上一轮讨论的 referent / 确认的方案 / 拟交付文件 → 本轮才建 goal
        const g = goalFromContext(pend, it.chosen || '', ut);
        if (N52A_D8_ON() && !g) {
          // new52a1 · D-8：上下文中没有有效任务来源（空 raw / 纯确认 / 候选不具体 / 状态失效）⇒ 不建 goal、不动手，
          //   退回 clarify 追问（与上面 clarify 分支同形写入）；连续两次仍不成立 → 按聊天收口并清 pending。
          const cnt0 = (pend && pend.count) || 0;
          if (cnt0 < 2) {
            const _bpatch = {
              raw: ut, count: cnt0 + 1, kind: 'clarify', confirmation_required: true, reason: it.rule || '',
              referent: (pend && pend.referent) || topicOf(ut) || '',
              candidate_action: '', proposed_artifact: '', proposed_files: [],
              proposals: (pend && pend.proposals) || 0,
              chosen: it.chosen || (pend && pend.chosen) || '',
              options: (pend && pend.options) || 0,
              status: 'pending_confirm', candidate_source: '',
            };
            setPending(cfg, key, buildPending(key, _bpatch, pend));
            turnKind = 'clarify';
          } else {
            turnKind = 'chat';
            clearPending(cfg, key);
          }
          console.log('[task-pending] D-8 blocked: no valid task source (why=' + pendingTaskSource(pend, key).why + ') rule=' + it.rule + ' → ' + turnKind + ' (no goal)');
        } else {
          goal = makeGoal(g.ex, g.raw);
          goals.set(key, goal);
          turnKind = 'new_goal';
          try { setPending(cfg, key, Object.assign({}, pend, { status: 'authorized', authorized_at: Date.now() })); } catch { /* ignore */ }
          clearPending(cfg, key);
          saveGoals(cfg);
          console.log('[task-goal] ctx-resolved(' + it.rule + '·' + g.source + ') → new goal "' + String(g.raw).slice(0, 56) + '" | status=authorized → cleared');
        }
      } else if (it.intent === 'chat') {
        // new48/new49a：纯对话 / 聊细节 —— 不登记主任务；rev3 起保留讨论上下文（收尾 recordDiscussContext 更新）
        turnKind = 'chat';
        // new55 · 指路轮记一条 pending：「就按这个」→ work/C4 建任务、「就按第二套」→ work/C2（实测这三句都能接上）。
        //   候选动作要「具体」（isConcreteAction：动作词 + 产物词）；options=2（推荐 + 1 个备选）、proposals=1。
        if (_guideThisTurn) {
          const _topic = String(ut).replace(/\s+/g, ' ').trim().slice(0, 40);
          setPending(cfg, key, buildPending(key, {
            raw: ut.slice(0, 200), kind: 'discuss', status: 'discussing',
            referent: _topic || '这次要定的事',
            candidate_action: '按推荐的第一套做法，就「' + (_topic || '这件事') + '」出一份方案文档',
            proposed_artifact: '方案文档.md', proposed_files: ['方案文档.md'],
            options: 2, proposals: 1, chosen: '',
          }, null));
        }
      } else {
        const ex = extractGoalFromText(taskText);
        if (ex && (it.intent === 'work' || looksLikeTask(ut, ex))) {
          if (it.intent === 'work') ex.needsArtifact = true;   // 判为执行 ⇒ 必须有产物才算交付
          goal = makeGoal(ex, taskText);
          goals.set(key, goal);
          turnKind = 'new_goal';
          if (it.rule === 'R2p') {
            // new52a2 · D-1：R2p（多子句正向指令建新任务）——旧讨论候选不能留着悬空（否则下一轮被误确认）
            if (pend) { try { setPending(cfg, key, Object.assign({}, pend, { status: 'authorized', authorized_at: Date.now() })); } catch { /* ignore */ } }
            clearPending(cfg, key);
            console.log('[task-pending] R2p → new goal from positive clauses (taskText="' + String(taskText).slice(0, 40) + '") | old pending → authorized → cleared');
          }
          saveGoals(cfg);
        }
      }
    } else if (goal.status === 'done' || goal.status === 'cancelled') {
      // 主任务已交付/已取消：**只有用户明说「新任务 / 另一个任务 / 重新开始」才换主任务**。
      //   （new47 实测教训：启发式「这轮像任务」会把「帮我再规划 30 个提问词」这种子任务
      //    误判成新主任务，把原目标冲掉——就是需求方批评的「把每次回复都当成新任务」。）
      const explicitNew = /^(新任务|新的任务|另一个任务|换个任务|换一个任务|重新开始|另起一个|另起任务|新建任务|再开一个任务|换个事)/.test(ut)
        || /^【?新任务】?[：:]/.test(ut);
      const ex = extractGoalFromText(ut);
      if (explicitNew && ex && looksLikeTask(ut, ex)) {
        goal = makeGoal(ex, ut);
        goals.set(key, goal);
        turnKind = 'new_goal';
        saveGoals(cfg);
      } else {
        turnKind = (it.intent === 'clarify') ? 'clarify' : classifyUserTurn(ut, goal);
        sameGoal = true;
      }
    } else {
      turnKind = (it.intent === 'clarify') ? 'clarify' : classifyUserTurn(ut, goal);
      sameGoal = true;
    }
    // 登记：子任务 / 约束修改在「已交付」之后也照样记（否则 D6 那种完成检查就看不到 D3、D4 做过什么）。
    if (goal && sameGoal) {
      if (turnKind === 'cancel') {
        goal.status = 'cancelled';
      } else if (turnKind === 'constraint_update') {
        goal.constraints = Array.isArray(goal.constraints) ? goal.constraints : [];
        const c = ut.replace(/\s+/g, ' ').slice(0, 160);
        if (goal.constraints.indexOf(c) < 0) goal.constraints.push(c);
        if (goal.constraints.length > 14) goal.constraints.splice(0, goal.constraints.length - 14);
      } else if (turnKind === 'new_subtask') {
        goal.subtasks = Array.isArray(goal.subtasks) ? goal.subtasks : [];
        const st = ut.replace(/\s+/g, ' ').slice(0, 100);
        if (!goal.subtasks.some((s) => s && s.t === st)) goal.subtasks.push({ t: st, at: new Date().toISOString() });
        if (goal.subtasks.length > 10) goal.subtasks.splice(0, goal.subtasks.length - 10);
      } else if (turnKind === 'chat') {
        // new49a：主任务进行中的插问 / 闲聊 —— 只计数，**不改** status / produced / req（聊天不污染主任务）
        goal.chatTurns = (goal.chatTurns || 0) + 1;
      } else if (turnKind === 'clarify') {
        /* 模糊授权追问：主任务原样保留，不动任何字段 */
      }
    }
    if (goal) {
      goal.turns = (goal.turns || 0) + 1;
      goal.updatedAt = new Date().toISOString();
      saveGoals(cfg);
      console.log('[task-goal] turn=' + goal.turns + ' kind=' + turnKind + ' status=' + goal.status +
        ' goal="' + String(goal.primary_goal).slice(0, 36) + '" req=' + (goal.required_deliverables || []).join(',') +
        ' intent=' + it.intent + ' rule=' + it.rule);
    } else if (turnKind === 'chat' || turnKind === 'clarify') {
      console.log('[task-goal] ' + turnKind + '-only turn (no goal registered) intent=' + it.intent + ' rule=' + it.rule);
    }
    if (_guideThisTurn) turnKind = 'chat';   // new55 · 指路轮恒为 chat（不进 work 硬验收，也就不逼它写文件）
    isChatTurn = (turnKind === 'chat');
    // new49c · 开轮前快照：哪些交付物在本轮开始前就已经躺在磁盘上（「同轮补写不算完成」的判定依据）。
    //   只记录路径，不碰文件内容。
    if (goal) {
      try {
        const pre = [];
        const cands = [];
        for (const f of (Array.isArray(goal.required_deliverables) ? goal.required_deliverables : [])) {
          const q = findDeliverableOnDisk(cwd, f);
          if (q) cands.push(q);
        }
        for (const p of (Array.isArray(goal.produced) ? goal.produced : [])) cands.push(p);
        for (const p of cands) {
          try { if (fs.statSync(p).isFile() && pre.indexOf(p) < 0) pre.push(p); } catch { /* 不存在就跳过 */ }
        }
        goal.preTurnPresent = pre.slice(0, 20);
        goal.preTurnStatus = goal.status;
      } catch { /* ignore */ }
    }
  } catch (e) {
    console.warn('[task-goal] state error（不影响本轮）:', e && e.message);
  }
  // new49a · clarify：模糊授权 → 只问一句，不建 goal、不调工具、不落盘、不跑门禁。
  if (turnKind === 'clarify') {
    const _ref = pend0 && pend0.referent ? ('「' + pend0.referent + (pend0.chosen ? '（' + pend0.chosen + '）' : '') + '」') : '';
    let sentence = _ref
      ? ('你是希望我现在就按' + _ref + '动手写文件，还是继续讨论？')
      : '你是希望我现在直接修改文件，还是先讨论方案？';
    if (clarifyReason === 'C1a' || clarifyReason === 'C2a' || clarifyReason === 'C4a') {
      const _n = (pend0 && pend0.proposals) || 2;
      const _c = (pend0 && pend0.chosen) || '';
      sentence = _c
        ? ('上一轮我一共提了 ' + _n + ' 个可以做的事，你说的「' + _c + '」我不确定指哪一个。你指的是哪一件？')
        : ('上一轮我一共提了 ' + _n + ' 个可以做的事（' + String((pend0 && pend0.candidate_action) || '').slice(0, 40) + ' …），你是要我全做，还是先做哪一个？');
    } else if (clarifyReason === 'C4n') {
      sentence = '我没接上上文（可能是新会话，或者之前聊的已经过期了）。你说的这句我当成「你要我开始做某件事」——具体做什么、产出什么，你说一句我就开始。';
    } else if (clarifyReason === 'C1x' || clarifyReason === 'C2x') {
      sentence = '你说的「' + ((pend0 && pend0.chosen) || '那套') + '」我没对上：上一轮' + (pend0 && pend0.options ? ('只给了 ' + pend0.options + ' 套') : '没有成套的方案编号') + '。你指的是哪一套？';
    }
    console.log('[task-goal] clarify turn: 模糊授权 → 先问一句，不动手 | "' + String(userText).trim().slice(0, 40) + '"');
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    send({ choices: [{ delta: { content: sentence }, index: 0, finish_reason: null }] });
    send({ type: 'phase', phase: 'waiting', label: '等你确认', turn_mode: 'clarify', goal_state: goal ? goal.status : 'none', acceptance_state: 'none' });
    try { res.end(); } catch { /* ignore */ }
    return;
  }
  // new51c-1 · 设计任务前置确认（引擎级设计 Brief 门禁，P0）。
  //   需求方 2026-12-18 裁定：「提示词里写先问主题色」拦不住（case5 0 条文本直接开干 + 自己 grep 工作区拿 #90D12E 当已确认）。
  //   ⇒ 缺 Brief 不放行：发一条确认问句（主题色 + 视觉元素硬性、风格可选）就 return，不建 dsh 调用；
  //     用户在下一轮回答（或说「按默认」「沿用上次确认的品牌规范」）后，本轮标 confirmed 放行并把 Brief 注进 prompt。
  //   纯 chat 轮（聊视觉创意）不触发、不打断；PPT 不在本门禁（gateDesignIntent 的 kinds 只取 web/poster/longimage）。
  let confirmedBrief = null;
  try {
    const dbg = require('./designBriefGuard');
    const dg = dbg.gate({ cfg, key, goal, userText, turnKind, cwd });
    if (dg && dg.action === 'ask') {
      try { saveGoals(cfg); } catch { /* ignore */ }
      console.log('[design-brief] ask(' + dg.reason + ') → 先确认视觉方向，不调 dsh | "' + String(userText).trim().slice(0, 40) + '"');
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      send({ choices: [{ delta: { content: dg.sentence }, index: 0, finish_reason: null }] });
      send({ type: 'phase', phase: 'waiting', label: '先确认视觉方向', turn_mode: 'design_brief', goal_state: goal ? goal.status : 'none', acceptance_state: 'none' });
      try { res.end(); } catch { /* ignore */ }
      return;
    }
    if (dg && dg.action === 'confirm') {
      confirmedBrief = dg.brief;
      try { saveGoals(cfg); } catch { /* ignore */ }
      if (turnKind === 'chat') turnKind = 'answer';
      isChatTurn = false;
      console.log('[design-brief] confirmed(' + dg.reason + ') theme=' + (dg.brief && dg.brief.theme || '') + ' visuals=' + (dg.brief && dg.brief.visuals || ''));
    }
  } catch (e) { console.warn('[design-brief] gate failed（不影响本轮）:', (e && e.message) || e); }
  // new53·A · 活动任务前置确认（引擎级「活动 Brief」门禁，2026-12-28 需求方批）：
  //   「不是每次做活动都能记得要做成什么样子的」—— 活动 6 项里没有「交付形态」。命中活动 + 没说形态 →
  //   引擎直接发一条 3 项确认（形态 / 给谁看谁执行 / 与上次关系，各带默认值），不调 dsh；
  //   回答（或「按默认」）后 confirm → 把已确认 Brief 注进 prompt；问两次不答 → 按默认开工并标 engine-default。
  //   纯闲聊（没提活动）不触发；用户自己说了形态（方案 / 海报 / 脚本…）不拦。
  //   放在设计 Brief 门禁之后：海报 / 落地页这类视觉任务先走设计 Brief（主题色），不重复问。
  let confirmedActivity = null;
  try {
    const abg = require('./activityBriefGuard');
    // new55 · 指路轮不弹活动问卷（卡住的人答不上来「做成什么形态 / 给谁看 / 跟上次什么关系」那 3 题）；
    //   状态也不写（不占掉 pending，下一轮「就按这个」仍可接上）。
    const ag = _guideThisTurn ? { action: 'none', reason: 'guide-turn' } : abg.gate({ cfg, key, goal, userText, turnKind });
    if (ag && ag.action === 'ask') {
      console.log('[activity-brief] ask(' + ag.reason + ') → 先确认活动形态，不调 dsh | "' + String(userText).trim().slice(0, 40) + '"');
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      send({ choices: [{ delta: { content: ag.sentence }, index: 0, finish_reason: null }] });
      send({ type: 'phase', phase: 'waiting', label: '先确认活动形态', turn_mode: 'activity_brief', goal_state: goal ? goal.status : 'none', acceptance_state: 'none' });
      try { res.end(); } catch { /* ignore */ }
      return;
    }
    if (ag && ag.action === 'confirm') {
      confirmedActivity = ag.brief;
      if (turnKind === 'chat') turnKind = 'answer';
      isChatTurn = false;
      console.log('[activity-brief] confirmed(' + ag.reason + ') form=' + ((ag.brief && ag.brief.form) || '') + ' relation=' + ((ag.brief && ag.brief.relation) || ''));
    }
  } catch (e) { console.warn('[activity-brief] gate failed（不影响本轮）:', (e && e.message) || e); }
  // 简单闲聊走 V4.1-Flash；代码/分析/文档/方案/长任务自动换 deepseek-v4-pro。
  // 短确认（「可以」「按这个方向」）沿用上文的复杂度，避免真正写文档的那轮降回 flash。
  const routeText = routeTextForModel(payload);
  const model = resolveModelRoute(cfg, resolveTurnModel(cfg, routeText));
  const effort = resolveEffort(routeText, cfg);
  // 人设 + 公司上下文 + 历史活动：每轮注入，让豆芽知道对面是谁、公司做过什么。
  const persona = buildPersonaPrompt(payload, cfg);
  // new31 · 长期记忆注入：dsh 引擎原先完全不读 memory（四层档案的注入只在 legacy 路径里）⇒
  //   用户用得再多也「记不住」。这里按与 legacy 相同的 dataDir 读摘要，放在人设之前（人设更靠后，不会被覆盖）。
  let memSummaryText = '';
  try {
    const { buildMemorySummary } = require('./memorySummary');
    const ms = buildMemorySummary(payload && payload.username, { dataDir: userDataDirOf(cfg) });
    if (ms && ms.injected && ms.text) {
      memSummaryText = ms.text;
      console.log('[Memory] injected ' + ms.entryCount + ' entries / ' + ms.text.length + ' chars for ' + payload.username);
    } else if (ms && ms.reason !== 'owner_required' && ms.reason !== 'no_entries') {
      console.log('[Memory] not injected: ' + ms.reason);
    }
  } catch (e) {
    console.warn('[dsh-engine] memory inject skipped:', e && e.message);
  }
  let attBlock = '';
  try { attBlock = await buildAttachmentBlock(payload, cfg); } catch (e) { console.warn('[dsh-engine] 附件块拼装失败:', e && e.message); }
  // new51 · 同名旧稿覆盖保护（P0，开轮前）：必交文件名/本轮点名的文件名在盘上已存在且未授权覆盖
  //   → 必交交付物改道成 V2 名（在 goalBlock 之前改，块里就显示 V2）+ 注入硬约束；无论是否改道都先快照工作区文档。
  // new56 · 开轮前把「空壳必交名」回填成具体文件名（否则覆盖保护 plan 拿不到名字 → 保护块注不进 prompt →
  //   模型不知道要写 V2 → 事后被 enforce 强行改名，而模型报的还是原名；12-29 实测）。
  try {
    if (!isChatTurn && goal && goal.needs_artifact
      && !(Array.isArray(goal.required_deliverables) && goal.required_deliverables.filter(Boolean).length)) {
      const nm0 = [];
      const src0 = (Array.isArray(goal.produced) ? goal.produced : []).concat(Array.isArray(goal.touched) ? goal.touched : []);
      for (const p0 of src0) {
        const b0 = path.basename(String(p0 || ''));
        if (b0 && nm0.indexOf(b0) < 0) nm0.push(b0);
      }
      if (nm0.length) {
        goal.required_deliverables = nm0.slice(0, 6);
        goal.reqInferredEarly = true;
        saveGoals(cfg);
        console.log('[task-goal] 必交名开轮回填（空壳 → 具体）: ' + nm0.join('、'));
      }
    }
  } catch (e) { console.warn('[task-goal] 开轮回填 failed（不影响本轮）:', e && e.message); }
  let owPlan = null;
  let owBlock = '';
  if (!isChatTurn) {
    try {
      const ow = require('./overwriteGuard');
      const storeDir = path.join(userDataDirOf(cfg), 'overwrite-guard', String(key).replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 60) + '-' + new Date().toISOString().replace(/[:.]/g, '-'));
      try { ow.pruneOld(storeDir, 8); } catch { /* 清理失败不影响 */ }
      owPlan = ow.plan({ goal, userText, cwd, storeDir });
      if (owPlan && owPlan.protect.length && goal) {
        const map = {};
        for (const it of owPlan.protect) map[it.name.toLowerCase()] = it.v2Name;
        const req = Array.isArray(goal.required_deliverables) ? goal.required_deliverables : [];
        if (req.length) goal.required_deliverables = req.map((f) => map[path.basename(String(f)).toLowerCase()] || f);
        else { goal.required_deliverables = owPlan.protect.map((it) => it.v2Name); goal.reqRedirected = true; }
        goal.overwriteGuard = {
          at: new Date().toISOString(),
          redirected: owPlan.protect.map((it) => ({ name: it.name, path: it.path, to: it.v2Name, backup: path.join(owPlan.snap.dir, 'blobs', it.sha1) })),
          backupDir: owPlan.snap.dir,
        };
        saveGoals(cfg);
        console.log('[overwrite-guard] 同名旧稿保护：' + owPlan.protect.map((it) => it.name + ' → ' + it.v2Name).join('、'));
      }
      owBlock = ow.buildGuardBlock(owPlan, { redirected: !!(goal && goal.overwriteGuard && Array.isArray(goal.overwriteGuard.redirected) && goal.overwriteGuard.redirected.length) });
    } catch (e) { console.warn('[overwrite-guard] plan failed（不影响本轮）:', e && e.message); }
  }
  // new47 · 主任务锁定块：紧跟用户消息之后（注意力最近处），每轮都注入。（放在覆盖保护改道之后 ⇒ 块里显示的是改道后的必交名）
  let goalBlock = '';
  try { goalBlock = buildGoalBlock(goal, turnKind, cwd); } catch (e) { console.warn('[task-goal] block failed:', e && e.message); }
  // new48 · 纯对话（没主任务时）：注一块对话模式，防止它抢着写文件 / 报完成。
  let chatBlock = '';
  if (isChatTurn && !goal) { try { chatBlock = buildChatBlock(); } catch { /* ignore */ } }
  let promptText = (memSummaryText ? memSummaryText + '\n' : '') + (persona ? persona + '\n' : '') + withProtocol(userText) + goalBlock + owBlock + chatBlock + attBlock;
  // new55 · 苍蓝星：卡住 → 注「先指方向」块（5 条可验收规格 + 优先级最高 + 默认假设值）
  if (_guideThisTurn) {
    try { promptText += require('./guidanceGuard').guidanceBlock(); } catch { /* ignore */ }
  }
  // new51c-1 · 已确认的设计 Brief 块（必须在 opsAux 设计块之前：设计块里写着「见上方已确认的设计 Brief」）
  if (confirmedBrief) {
    try { promptText += require('./designBriefGuard').confirmedBlock(confirmedBrief); } catch { /* ignore */ }
  }
  // new53·A · 已确认的活动 Brief 块（引擎已问过形态 / 给谁看 / 与上次关系 → 直接按形态产出，不要再问）
  if (confirmedActivity) {
    try { promptText += require('./activityBriefGuard').confirmedBlock(confirmedActivity); } catch { /* ignore */ }
  }
  // new51b · 运营能力线：按本轮命中的任务注入业务框架（③ 竞品研究 / ④ 活动策划 / ⑤ 视觉设计）
  try {
    const opsAux = buildOpsAuxBlocks(userText, turnKind, payload, confirmedBrief, confirmedActivity);
    if (opsAux) promptText += opsAux;
  } catch (e) { console.warn('[dsh-engine] ops aux inject failed:', (e && e.message) || e); }

  // new40 · 「起引擎 + 建会话」整体挪到写 SSE 头之前：
  //   new37 只预检了 ensureClient；若 ensureClient 通过、newSession 随后失败（服务器进程在
  //   握手期间退出 code=5），此时 SSE 头已经写出、错误帧发完 ⇒ backend 无从改道，渲染层只
  //   收到空的 assistant 内容，弹「接口回了空内容」失败卡。现在这两步都在头之前：
  //   失败且允许兜底时抛 dshStartFail，让 backend 改走直连模型（legacy）。
  let cli = null;
  let entry = null;
  try {
    cli = await ensureClient(cwd);
    entry = sessions.get(key);
    if (entry && entry.cwd !== cwd) {
      // 工作区变了，旧会话作废，重建。
      try { await cli.close(entry.sessionId); } catch { /* ignore */ }
      entry = null;
    }
    if (!entry) {
      const s = await cli.newSession({ cwd, model, effort, mcpServers: skillMcpServers(cfg) });
      entry = { sessionId: s.sessionId, cwd, model, configOptions: s.configOptions || [] };
      sessions.set(key, entry);
      console.log('[dsh-engine] new session', s.sessionId, 'model=' + model, 'effort=' + effort);
    }

    // P0：长会话轮换。上下文超过阈值时生成结构化快照、关旧 session、开新 session，
    // 把快照作为本轮前缀，避免同一话题越聊模型上下文越大。
    try {
      const { rotateIfNeeded } = require('./contextSnapshot');
      const rot = await rotateIfNeeded({ payload, cfg, cli, entry, mcpServers: skillMcpServers(cfg) });
      if (rot && rot.rotated) {
        promptText = '【历史会话快照（结构化，供你接续；原文已归档）】\n' + rot.summary + '\n\n' + promptText;
        console.log('[dsh-engine] context rotated at', rot.stats && rot.stats.count, 'msgs');
      }
    } catch (e) {
      console.warn('[dsh-engine] context rotate skipped:', (e && e.message) || e);
    }

    // 同一会话内按本轮任务复杂度切模型（ACP 支持 session/set_config_option）。
    if (entry.model !== model) {
      try {
        const { resolveModelValue } = require('./dshClient');
        const value = resolveModelValue(entry.configOptions || [], model);
        await cli.setConfigOption(entry.sessionId, 'model', value);
        console.log('[dsh-engine] model switch ' + entry.model + ' → ' + model);
        entry.model = model;
      } catch (e) {
        console.warn('[dsh-engine] 模型切换失败，继续用 ' + entry.model + '：' + (e && e.message));
      }
    }
  } catch (e) {
    const em = String((e && e.message) || e);
    console.error('[dsh-engine] prepare failed:', em);
    // new49b · 结构化诊断 + 健康日志 + goal 降级计数（需求方：记录真实 exit code / 阶段 / 会话）
    let diag = null;
    try {
      const dshC = require('./dshClient');
      const le = (typeof dshC.getLastExitInfo === 'function' && dshC.getLastExitInfo()) || {};
      diag = {
        code: le.code == null ? null : le.code,
        signal: le.signal || null,
        stage: 'prepare',
        sessionKey: key,
        at: new Date().toISOString(),
        reason: le.reason || 'dsh_start_fail',
      };
    } catch { diag = { code: null, signal: null, stage: 'prepare', sessionKey: key, at: new Date().toISOString(), reason: 'dsh_start_fail' }; }
    if (goal) {
      try {
        goal.degradedTurns = (goal.degradedTurns || 0) + 1;
        goal.lastFailure = { at: diag.at, stage: 'prepare', code: diag.code, reason: diag.reason, msg: em.slice(0, 160) };
        goal.updatedAt = new Date().toISOString();
        saveGoals(cfg);
      } catch { /* ignore */ }
    }
    recordDshHealth(cfg, {
      engine: 'dsh', event: 'degrade_fallback', code: diag.code, signal: diag.signal,
      stage: 'prepare', sessionKey: key, reason: diag.reason, action: 'fallback_legacy', retries: 3,
      write_state: 'none', hasGoal: !!goal,
    });
    if (allowFallback) {
      const fe = new Error('dsh 引擎起不来：' + em.slice(0, 160));
      fe.dshStartFail = true;
      fe.dshDiag = diag;
      throw fe;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    send({ type: 'phase', phase: 'error', label: '豆芽失败：' + em });
    try { res.end(); } catch { /* ignore */ }
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });

  send({ type: 'phase', phase: 'running', label: '' });

  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  // new49b · 写回执必须活到 catch 里（失败时要用它判断"写没写/写到哪"）
  const receipts = [];
  let turnFailed = false;
  let owNotice = '';
  // new51d · 本轮开始时刻：暂停时按修改时间扫「本轮新建/改动的文件」（磁盘核对，不依赖工具回执）
  const turnStartMs = Date.now();
  const receiptViewState = () => receipts.map((rc) => {
    if (rc.state === 'ok') {
      if (!rc.path && rc.pathHint) { const pp = findDeliverableOnDisk(cwd, rc.pathHint); if (pp) rc.path = pp; }
      if (rc.path && !rc.exists) { try { rc.exists = fs.existsSync(rc.path); } catch { rc.exists = false; } }
    }
    return rc;
  });
  // new51c-2 · 执行控制（视觉自检轮数上限 / 无进展熔断 / 全任务预算）：只在 dsh 这一轮里算，到线就 ac.abort() 暂停并汇报。
  let budget = null, budgetStop = null, budgetTimer = null;
  try { budget = require('./execBudget').createExecBudget(); } catch (e) { console.warn('[exec-budget] init failed（不影响本轮）:', (e && e.message) || e); }
  // new51d · 交付状态门禁（F07）：模型正文与运行时终态分离 —— 见 deliveryStateGate.js
  //   无工具调用：原样流式；出现工具调用后：文字先进缓冲；正常结束放行，paused_budget 扣留并由运行时补暂停说明。
  let textGate = null;
  try { textGate = require('./deliveryStateGate').createTextGate(); } catch (e) { console.warn('[delivery-gate] init failed（不影响本轮）:', (e && e.message) || e); }
  let selftestNpDone = false;
  const budgetStopTurn = (stp) => {
    if (!stp || budgetStop) return;
    budgetStop = stp;
    console.log('[exec-budget] STOP reason=' + stp.reason + ' | tools=' + (budget ? budget.state.tools : 0));
    try { ac.abort(); } catch { /* ignore */ }
  };
  const budgetFeed = (b) => {
    if (!b) return;
    for (const n of (b.notices || [])) { try { send({ type: 'notice', text: n }); } catch { /* ignore */ } }
    if (b.stop) budgetStopTurn(b.stop);
  };

  try {

    let thinking = false;
    // new49b · 写回执（唯一可信的「执行过」证据）。模型文本说了什么都不算。
    const receiptOf = (id) => receipts.filter((r) => r && r.id === id)[0] || null;
    const onUpdate = (u) => {
      if (turnFailed) return;
      const up = (u && u.update) || {};
      const kind = up.sessionUpdate;
      if (kind === 'agent_thought_chunk') {
        thinking = true;
        const t = up.content && up.content.text;
        if (t) send({ type: 'reasoning', text: t });
      } else if (kind === 'agent_message_chunk') {
        const t = up.content && up.content.text;
        if (t) {
          // new51d · 交付状态门禁：还没出现工具调用 → 原样流式；出现后 → 先攒着，终态由运行时定（放行/扣留）
          let outT = t;
          try { if (textGate) outT = textGate.onText(t).flush; } catch { outT = t; }
          if (outT) send({ choices: [{ delta: { content: outT }, index: 0, finish_reason: null }] });
        }
      } else if (kind === 'tool_call') {
        // new51d · 工具调用是「过程叙述」的安全落点：放行之前攒着的文字（后面还有动作，它不可能是最终结论），此后进入缓冲态
        try {
          if (textGate) {
            const g = textGate.onToolCall();
            if (g && g.flush) send({ choices: [{ delta: { content: g.flush }, index: 0, finish_reason: null }] });
          }
        } catch { /* ignore */ }
        if (isWriteToolTitle(up.title || up.kind)) {
          receipts.push({ id: up.toolCallId || ('t' + receipts.length), title: String(up.title || up.kind || 'write').slice(0, 60), state: 'pending', at: new Date().toISOString(), path: '', exists: false, pathHint: hintPathFromUp(up) || '' });
        }
        send({ __tool__: up.title || up.kind || 'tool', id: up.toolCallId, label: up.title || up.kind || 'tool' });
        // new51c-2 · 执行控制：每个 tool_call 喂给预算（视觉自检轮数 / 无进展窗口 / 次数线）
        try {
          if (budget) {
            let ra = '';
            try { ra = JSON.stringify(up.rawInput || {}).slice(0, 600); } catch { ra = ''; }
            if (process.env.DOUYA_EXEC_DEBUG) {
              try {
                const tag = budget.state.stopped ? ('overrun#' + ((budget.state.overrun || 0) + 1)) : ('call#' + (budget.state.tools + 1));
                console.log('[exec-budget] ' + tag + ' name=' + String(up.title || up.kind || '').slice(0, 80) + ' | kind=' + String(up.kind || '') + ' | args=' + ra.slice(0, 140) + ' | rounds=' + budget.state.visualRounds + ' inRound=' + budget.state.inVisualRound);
              } catch { /* ignore */ }
            }
            budgetFeed(budget.onToolCall({ name: String(up.title || up.kind || ''), args: ra }));
            // new51d · 测试注入（仅测试用，env 开启）：DOUYA_EXEC_SELFTEST=no_progress_default
            //   用「同工具同参数、无任何写入」的合成调用把【真实默认阈值】（noProgressWindow × noProgressStrikes）的窗口喂满，
            //   走真实的 no_progress 停止路径（判定 → notice → abort → paused_budget → 交付状态门禁）。合成调用不代表模型自然行为。
            if (process.env.DOUYA_EXEC_SELFTEST === 'no_progress_default' && budget && !selftestNpDone && !budget.state.stopped) {
              selftestNpDone = true;
              const lim = budget.limits || {};
              const need = (Number(lim.noProgressWindow) || 10) * (Number(lim.noProgressStrikes) || 2) + 3;
              for (let i = 0; i < need && !budget.state.stopped; i++) {
                budgetFeed(budget.onToolCall({ name: '__selftest_no_progress__', args: '{"same":"inject"}' }));
              }
              console.log('[exec-budget][selftest] injected no-progress calls → stopped=' + (budget.state.stopped ? budget.state.stopped.reason : 'none') + ' tools=' + budget.state.tools);
            }
          }
        } catch (e) { /* 预算异常不打断本轮 */ }
      } else if (kind === 'tool_call_update' && up.status) {
        if (up.status === 'completed' || up.status === 'failed') {
          const r = receiptOf(up.toolCallId);
          // new49a-rev3 顺手修：content 必须在 if (r) 外声明——原来只在 r 命中时定义，r=null 时下方 send 会 ReferenceError
          const content = Array.isArray(up.content)
            ? up.content.map((c) => (c && (c.text || c.type)) || '').join(' ').slice(0, 500)
            : '';
          if (r) {
            r.state = (up.status === 'completed') ? 'ok' : 'failed';
            r.doneAt = new Date().toISOString();
            // 路径线索：tool_call 的 rawInput 已在建回执时存入；这里再兜底扫一遍 update 帧
            if (!r.pathHint) { const h1 = hintPathFromUp(up); if (h1) r.pathHint = h1; }
            if (!r.pathHint) {
              const pm = /([A-Za-z0-9\u4e00-\u9fff_（）()·\-【】]{1,60}\.(?:md|markdown|docx|xlsx|pptx|pdf|html?|txt|csv|json))/i.exec(content);
              if (pm) r.pathHint = pm[1];
            }
          }
          // new56 · 本任务「自己写过的文件」实时落盘（goal.touched）：中断轮也要留痕。
          //   12-29 实测：第 1 轮写到一半中断 → produced 没记 → 第 2 轮把上一轮半成品当「别人的旧稿」改道 V2，
          //   模型报的却还是原名（客户看到「乱说文件位置」）。只用于「算自己人 / 已有产出清单」，不参与交付判定。
          try {
            if (r && r.state === 'ok' && goal) {
              if (!r.path && r.pathHint) { const pt = findDeliverableOnDisk(cwd, r.pathHint); if (pt) r.path = pt; }
              if (r.path && fs.existsSync(r.path)) {
                goal.touched = Array.isArray(goal.touched) ? goal.touched : [];
                if (goal.touched.indexOf(r.path) < 0) {
                  goal.touched.push(r.path);
                  if (goal.touched.length > 12) goal.touched.splice(0, goal.touched.length - 12);
                  saveGoals(cfg);
                }
              }
            }
          } catch (e) { /* touched 记不上不影响本轮 */ }
          // new51c-2 · 无进展检测的「可验证进展」= 写类回执成功且磁盘文件 mtime/size 真的变了
          try {
            if (budget && r && r.state === 'ok') {
              if (!r.path && r.pathHint) { const pp0 = findDeliverableOnDisk(cwd, r.pathHint); if (pp0) r.path = pp0; }
              if (r.path) { try { const st0 = fs.statSync(r.path); if (st0.isFile()) budget.writeOk({ path: r.path, mtimeMs: st0.mtimeMs, size: st0.size }); } catch { /* ignore */ } }
            }
          } catch (e) { /* ignore */ }
          send({
            __tool_result__: {
              id: up.toolCallId,
              name: up.title || 'tool',
              ok: up.status !== 'failed',
              result: content || up.status,
            },
          });
        }
      } else if (kind === 'usage_update') {
        if (up.used != null && up.size != null) send({ type: 'usage', used: up.used, size: up.size });
      } else if (kind === 'plan') {
        send({ type: 'plan', steps: up.steps || [] });
      }
    };

    // new51c-2 · 全任务预算的分钟线（10 分钟提醒 / 15 分钟暂停等确认）：20s 一跳，只在 dsh 这一轮里活着
    if (budget) {
      budgetTimer = setInterval(() => {
        try { budgetFeed(budget.tick(Date.now())); } catch { /* ignore */ }
      }, 20000);
      try { if (budgetTimer && budgetTimer.unref) budgetTimer.unref(); } catch { /* ignore */ }
    }
    const r = await cli.prompt(entry.sessionId, promptText, {
      onUpdate,
      signal: ac.signal,
      timeoutMs: Number(process.env.DOUYA_DSH_TIMEOUT_MS) > 0 ? Number(process.env.DOUYA_DSH_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS,
    });
    if (budgetTimer) { try { clearInterval(budgetTimer); } catch { /* ignore */ } budgetTimer = null; }

    // new51d · 交付状态门禁：正常结束（运行时终态不是 paused_budget）→ 放行最后一段缓冲文字（模型正文）
    if (textGate) {
      try {
        const g = textGate.take('delivered');
        if (g && g.delivered) send({ choices: [{ delta: { content: g.delivered }, index: 0, finish_reason: null }] });
      } catch (e) { console.warn('[delivery-gate] flush failed:', (e && e.message) || e); }
    }

    // new31 · 长期记忆写入（旁路）；new32 起成功/失败都走 commitMemTurn（本地规则抽取，不依赖模型回复）
    await commitMemTurn(key, payload && payload.username, userText, r && r.text, '');

    // 收尾判定：模型只提问（0 工具调用 + 含问号、且不长）⇒ 视为「等你确认」，不算完成。
    // new61 · B：等确认轮（0 工具调用 + 结尾问句 / 给了 A/B 选项等用户回话，不限字数）也算等确认——
    //   否则长选项回话（>800 字）既不算提问、又被补一条「尚未生成 / 下一步继续写」硬话术，用户还没选就挨催。
    const askRound = n61On() && isAskingTurn(r);
    const questionOnly = askRound || (r.toolCalls.length === 0 && /[？?]/.test(r.text || '') && String(r.text || '').trim().length < 800);

    // new49b · write_receipt（工具回执）与 verified_artifact（磁盘确认）分开算 —— 不许并成一个布尔。
    const receiptView = receipts.map((rc) => {
      if (rc.state === 'ok') {
        if (!rc.path && rc.pathHint) { const pp = findDeliverableOnDisk(cwd, rc.pathHint); if (pp) rc.path = pp; }
        if (rc.path && !rc.exists) { try { rc.exists = fs.existsSync(rc.path); } catch { rc.exists = false; } }
      }
      return { id: rc.id, title: rc.title, state: rc.state, path: rc.path || '', exists: !!rc.exists, at: rc.at, doneAt: rc.doneAt || '' };
    });
    let verifiedArtifacts = receiptView.filter((r) => r.state === 'ok' && r.exists && r.path).map((r) => r.path);

    // new51 · 同名旧稿覆盖保护（收尾兜底）：模型没听改道指令、硬把旧稿覆盖了 → 用开轮前快照恢复旧稿，
    //   把新内容另存成 V2；回执/已核产物路径改到 V2，免得「验的是旧稿、说的是新稿」。
    try {
      if (!isChatTurn && owPlan && owPlan.snap) {
        const ow = require('./overwriteGuard');
        const enf = ow.enforce({ goal, userText, cwd, snap: owPlan.snap, protect: owPlan.protect });
        const txt = ow.describeEnforce(enf);
        if (txt) console.warn('[overwrite-guard] ' + txt);
        if (goal && (enf.restored.length || enf.authorized.length || enf.shadow.length || enf.error)) {
          goal.overwriteGuard = Object.assign({}, goal.overwriteGuard || {}, {
            enforcedAt: new Date().toISOString(),
            restored: enf.restored,
            authorized: enf.authorized.map((x) => ({ path: x.path, backup: x.backup })),
            shadow: enf.shadow,
            error: enf.error || '',
          });
        }
        if (enf.restored.length) {
          const rep = {};
          for (const r of enf.restored) rep[r.path] = r;
          for (const rc of receiptView) {
            if (rc.path && rep[rc.path]) { rc.path = rep[rc.path].v2Path; rc.exists = fs.existsSync(rc.path); rc.redirected = true; }
          }
          verifiedArtifacts = verifiedArtifacts.map((p) => (rep[p] ? rep[p].v2Path : p)).filter((p) => p && fs.existsSync(p));
          owNotice = '⚠️ 覆盖保护：' + txt + '（旧稿备份在 ' + owPlan.snap.dir + '）';
        } else if (owPlan.protect && owPlan.protect.length) {
          owNotice = '📌 覆盖保护：盘上已有同名旧稿《' + owPlan.protect.map((it) => it.name).join('、') + '》，本轮新稿另存为《' + owPlan.protect.map((it) => it.v2Name).join('、') + '》——原稿未动（备份在 ' + owPlan.snap.dir + '）。';
        } else if (enf.authorized.length) {
          owNotice = '📌 覆盖已授权：按你的授权改写了《' + enf.authorized.map((x) => x.name).join('、') + '》；旧稿已备份（' + owPlan.snap.dir + '），要回滚随时说。';
        } else if (enf.shadow && enf.shadow.length) {
          owNotice = '📌 覆盖保护：另一个目录里出现同名新稿（' + enf.shadow.slice(0, 2).map((x) => path.basename(path.dirname(x)) + '/' + path.basename(x)).join('、') + '），原稿未动。';
        }
        if (enf.error) owNotice = '⚠️ 覆盖保护出错：' + enf.error;
      }
    } catch (e) { console.warn('[overwrite-guard] enforce failed:', e && e.message); }

    // 把 DSH 工具事件映射成「成果卡 / 验收读数」并下发。
    // stopReason 必须由这里透传：它不在 toolCalls/updates 里，漏传会让每张卡都多一条"未正常结束"。
    let acc = null;
    let accFrame = null;
    let turnGate = null;   // new49c：本轮门禁结论（只读裁判；chat / clarify 轮恒为 null → gate.calls=0）
    try {
      const { buildAcceptance } = require('./dshAcceptance');
      // new48：纯对话轮不下发验收帧 —— 否则「活动方案」这类词会让成果卡报「这一轮没有生成文件」（把聊天当成派活）。
      // new49a：wantsFile 收紧 —— 只有「有 goal + needs_artifact + 明确要文件」才算，普通消息里出现"文件/方案"不再误报。
      const wantsFile = !isChatTurn && !!goal && !!goal.needs_artifact
        && /(保存|写成|导出|落盘|输出|生成|交|给我).{0,8}(文件|文档|报告|方案|表格|清单|文章|稿)/.test(userText);
      acc = buildAcceptance({
        toolCalls: r.toolCalls,
        updates: r.updates,
        stopReason: r.stopReason,
        userAskedForFile: wantsFile,
      });
      if (!isChatTurn) {
        // new49b：把「回执」与「磁盘确认」分别挂在验收帧上（字段可被渲染层忽略；验收脚本要读）
        try {
          const vaSet = {};
          for (const p of verifiedArtifacts) vaSet[p] = 1;
          for (const d of acc.deliverables || []) {
            const pp = d && d.path ? findDeliverableOnDisk(cwd, d.path) : '';
            if (pp && !vaSet[pp]) vaSet[pp] = 1;
          }
          verifiedArtifacts = Object.keys(vaSet);
        } catch { /* ignore */ }
        // new49b：验收帧延后到「交付判定」之后再发 —— 否则"本轮没写、但必交文件已在磁盘"时，
        //   验收帧会说 0 交付物，而状态条说豆芽完成，两张卡片自相矛盾。
        accFrame = {
          type: 'acceptance',
          deliverables: acc.deliverables,
          evidence: acc.evidence,
          unverified: acc.unverified,
          write_receipts: receiptView,
          verified_artifacts: verifiedArtifacts,
        };
      } else {
        console.log('[dsh-engine] chat-only turn：跳过验收帧');
      }
    } catch (e) {
      console.warn('[dsh-engine] acceptance map failed（不影响本轮）:', e && e.message);
    }

    // new47 · 交付验收（硬校验）：必交文件不看模型嘴上说，只看磁盘上有没有。
    // new48：纯对话轮（聊细节 / 问意见）不做交付验收、不追加「主任务进行中」——聊天不是交付节点。
    let goalVerdict = null;
    let goalIncomplete = false;
    let gateBlocking = false;   // new49c：门禁阻断（canDeclareDone=false）
    let backfillOnly = false;   // new49c：同轮补写（本轮不置 done）
    if (goal && !isChatTurn) {
      try {
        // new49b · produced 只收「磁盘上确实存在」的文件（verified_artifact），
        //   工具回执只进 writeReceipts 供审计；模型文本里说自己生成了 -> 一律不算。
        // new50 · P1-3：建 goal 时没抽到必交文件名（「输出一份给需求方看的报告」这类）→ 从本轮回复里补登记
        if (goal.needs_artifact && !(Array.isArray(goal.required_deliverables) && goal.required_deliverables.length)) {
          const inf0 = inferDeliverablesFromReply(r.text);
          if (inf0.length) {
            const inf = inf0.filter((n) => !!findDeliverableOnDisk(cwd, n));
            goal.required_deliverables = (inf.length ? inf : inf0).slice(0, 6);
            goal.reqInferred = true;
          }
        }
        goal.produced = Array.isArray(goal.produced) ? goal.produced : [];
        for (const pp of verifiedArtifacts) {
          if (pp && goal.produced.indexOf(pp) < 0 && fs.existsSync(pp)) goal.produced.push(pp);
        }
        for (const d of (acc && acc.deliverables) || []) {
          const pp = d && d.path ? findDeliverableOnDisk(cwd, d.path) : '';
          if (pp && goal.produced.indexOf(pp) < 0) goal.produced.push(pp);
        }
        goal.writeReceipts = receiptView.slice(-8);
        goalVerdict = checkGoalDelivery(goal, cwd, acc);
        // new50 · P1-3 兜底：回复里没报文件名（中途被 abort / 只说了「写好了」）→ 用磁盘上真有交付物反推必交文件名
        if (goal.needs_artifact && !(Array.isArray(goal.required_deliverables) && goal.required_deliverables.length)
          && goalVerdict && goalVerdict.complete && Array.isArray(goalVerdict.present) && goalVerdict.present.length) {
          const names = [];
          for (const p of goalVerdict.present) {
            const nm = p && (p.name || (p.path ? path.basename(p.path) : ''));
            if (nm && names.indexOf(nm) < 0) names.push(nm);
          }
          if (names.length) { goal.required_deliverables = names.slice(0, 6); goal.reqInferred = true; }
        }
        // new49b：必交文件"磁盘上确实存在"也要算 verified_artifact（哪怕本轮没重写它）
        if (goalVerdict && goalVerdict.complete && Array.isArray(goalVerdict.present)) {
          for (const p of goalVerdict.present) {
            const fp = p && p.path ? (findDeliverableOnDisk(cwd, p.path) || p.path) : '';
            if (fp && fs.existsSync(fp)) {
              if (verifiedArtifacts.indexOf(fp) < 0) verifiedArtifacts.push(fp);
              if (goal.produced.indexOf(fp) < 0) goal.produced.push(fp);
            }
          }
        }
        // new49c · 交付门禁（只读裁判）：必交文件「磁盘上有」≠「可以交付」。
        //   只读：只读文件 + 算结论，不落盘、不改稿；blocking → 不置 done，把问题清单+证据如实给用户。
        let gateRes = null;
        if (goalVerdict && goalVerdict.complete) {
          if (N49C_ON()) {
            try {
              const qg = require('./qualityGate');
              gateRes = qg.evaluateGate({
                goal,
                cwd,
                files: (goalVerdict.present || []).map((x) => (x && (x.path || x.name)) || '').filter(Boolean),
                delivery: goalVerdict,
                turnMode: 'work',
                userText: String(userText || ''),
                replyText: String(r.text || ''),
                appDataDir: userDataDirOf(cfg),
                nowMs: Date.now(),
              });
            } catch (e) {
              console.warn('[quality-gate] evaluate failed（不影响本轮）:', e && e.message);
              gateRes = null;
            }
            if (gateRes) {
              // new49f · 旧 goal（本补丁之前的）没有性质字段 → 用门禁同一次判定的结论回填，避免二次猜测。
              if (gateRes.nature && (goal.internal === undefined || goal.publishTarget === undefined)) {
                goal.internal = gateRes.nature.internal === true;
                goal.publishTarget = gateRes.nature.publishTarget || '';
                goal.deliverableKind = gateRes.nature.kind || goal.deliverableKind || '';
                goal.natureBasis = gateRes.nature.basis || goal.natureBasis || null;
                goal.natureAt = goal.natureAt || new Date().toISOString();
                console.log('[deliverable-nature] backfill（旧 goal 无性质字段）internal=' + goal.internal +
                  ' publishTarget=' + goal.publishTarget + ' basis=' + gateRes.levelBasis);
              }
              const prevFix = (goal.gate && goal.gate.fixAuthorizedAt) || null;
              const fixedNow = gateRes.fixAuthorized ? new Date().toISOString() : prevFix;
              goal.gate = {
                level: gateRes.level,
                blocking: gateRes.blocking,
                advisory: gateRes.advisory,
                na: gateRes.na,
                codes: gateRes.codes,
                blockingCodes: gateRes.blockingCodes,
                advisoryCodes: gateRes.advisoryCodes,
                canDeclareDone: gateRes.canDeclareDone,
                // new49f · 判定依据与待确认计数：为什么是这个级别、有几处待确认，都写进台账可查
                nature: gateRes.nature ? {
                  level: gateRes.nature.level, kind: gateRes.nature.kind, internal: gateRes.nature.internal,
                  publishTarget: gateRes.nature.publishTarget, basis: gateRes.levelBasis,
                } : null,
                pendingConfirm: (gateRes.items || []).filter((x) => x.code === 'L2_PENDING_CONFIRM').length,
                fixAuthorizedAt: fixedNow,
                at: new Date().toISOString(),
              };
              turnGate = gateRes;
              console.log('[quality-gate] level=' + gateRes.level + ' blocking=' + gateRes.blocking + ' advisory=' + gateRes.advisory +
                ' na=' + gateRes.na + ' canDeclareDone=' + gateRes.canDeclareDone + ' channel=' + gateRes.channel +
                ' nature=' + gateRes.levelBasis + ' pending=' + goal.gate.pendingConfirm +
                ' codes=' + gateRes.codes.slice(0, 10).join(',') + ' fixAuthorized=' + !!gateRes.fixAuthorized + ' calls=' + gateRes.gateCalls);
              // R-轨：用户本轮明确说「改 / 修」且指向当前产物 → 记授权时间 + 修复日志。
              //   注意：门禁照跑，不会因为「用户说要改」就放行；放行只看门禁自己的结论。
              if (gateRes.fixAuthorized || (gateRes.blocking > 0 && prevFix)) {
                goal.gateLog = Array.isArray(goal.gateLog) ? goal.gateLog : [];
                goal.gateLog.push({
                  at: goal.gate.at,
                  kind: gateRes.fixAuthorized ? 'fix_authorized' : 'fix_round',
                  blocking: gateRes.blocking,
                  codes: gateRes.blockingCodes.slice(0, 8),
                  fixAuthorizedAt: fixedNow,
                });
                if (goal.gateLog.length > 20) goal.gateLog.splice(0, goal.gateLog.length - 20);
              }
            }
          } else {
            console.log('[quality-gate] DOUYA_N49C=0 → 门禁关闭（不跑、calls=0）');
          }
        }
        gateBlocking = !!(gateRes && gateRes.canDeclareDone === false);
        // new49c · 同轮补写限制：上一轮引擎已经点名缺某个必交文件 → 本轮补出来的文件只记 produced，
        //   本轮不置 done（「等你确认｜本轮补写已生成，下一轮确认后才算完成」）。
        if (!gateBlocking && goalVerdict && goalVerdict.complete && goal.status === 'in_progress' && goal.prevNamedMissing === true) {
          const pre = Array.isArray(goal.preTurnPresent) ? goal.preTurnPresent : [];
          const present = (goalVerdict.present || []).map((x) => (x && (x.path || x.name)) || '').filter(Boolean);
          const preHit = present.some((p) => pre.indexOf(p) >= 0);
          if (present.length && !preHit) {
            backfillOnly = true;
            goal.backfillAt = new Date().toISOString();
            console.log('[task-goal] backfill：上一轮已宣布缺件，本轮补写 ' + present.length + ' 个文件 → 本轮不置 done（下一轮确认后才算完成）');
          }
        }
        if (goalVerdict && goalVerdict.complete && goal.status === 'in_progress' && !gateBlocking && !backfillOnly) {
          goal.status = 'done';
          goal.deliveredAt = new Date().toISOString();
        }
        goal.updatedAt = new Date().toISOString();
        // 记下「上一轮是否点名缺过必交文件」供下一轮的同轮补写判定用（先写再存盘，否则本轮结束没落盘）
        goal.prevNamedMissing = !!(goalVerdict && goalVerdict.complete === false && (goalVerdict.missing || []).length > 0 && (goal.required_deliverables || []).length > 0);
        saveGoals(cfg);
        goalIncomplete = !!(goalVerdict && !goalVerdict.complete && goal.status !== 'cancelled');
        if (gateBlocking) {
          console.log('[task-goal] gate blocking=' + gateRes.blocking + ' → status 保持 ' + goal.status + '（不置 done）');
        }
        console.log('[task-goal] verdict complete=' + (goalVerdict && goalVerdict.complete) +
          ' missing=' + ((goalVerdict && goalVerdict.missing) || []).join(',') + ' status=' + goal.status);
      } catch (e) {
        console.warn('[task-goal] verdict failed（不影响本轮）:', e && e.message);
        goalVerdict = null;
        goalIncomplete = false;
      }
    }
    if (accFrame) {
      try {
        accFrame.verified_artifacts = verifiedArtifacts;
        send(accFrame);
        console.log('[dsh-engine] acceptance deliverables=' + (accFrame.deliverables || []).length +
          ' unverified=' + (accFrame.unverified || []).length +
          ' receipts=' + (accFrame.write_receipts || []).filter((x) => x.state === 'ok').length + '/' + (accFrame.write_receipts || []).length +
          ' verified=' + verifiedArtifacts.length);
      } catch (e2) { console.warn('[dsh-engine] acceptance send failed:', e2 && e2.message); }
    }
    if (goalIncomplete && !askRound) {
      // new61 · B：等确认轮（askRound）不发硬话术——模型在等用户选 / 答，此时补「下一步：继续把…写出来」跟模型的话打架；
      //   状态条仍如实挂「等你确认｜主任务进行中（原始交付物尚未生成）」（见下面 questionOnly 分支）。
      // 引擎硬话术：直接写进回复正文末尾——不靠模型自觉说「还没完成」。
      try {
        const blk = buildAcceptanceBlock(goal, goalVerdict);
        if (blk) send({ choices: [{ delta: { content: blk }, index: 0, finish_reason: null }] });
      } catch (e) { console.warn('[task-goal] accept block failed:', e && e.message); }
    }

    // new49c · 门禁阻断：只给三样 —— 问题清单（file+line+code+证据）、阻断原因、执行状态（门禁只读，不替你改稿）。
    //   new49f2：不再用第一人称「我没有修改文件」代替写入事实 —— 文件可能本轮真的写过，由 describeTurnWriteFact 如实说。
    // new51 · ①（需求方 2026-12-18 实测问题 1）：门禁报告**不再追加进对话正文**（原 send({choices:[{delta:{content: blk}}]})）。
    //   正文只留模型的业务回复；门禁结论挂在状态条（交付门禁未通过 · N 类问题），完整清单+证据进一条
    //   默认收起的 notice（前缀 GATE_FOLD_MARK，渲染端 dsb-patch.js 的 foldGateNotices 渲染成 <details>）。
    //   底层证据（file / line / code / evidence / pending 原文）一条不少，只是从「正文尾巴」挪到「用户主动点开的详情」。
    const gateFoldParts = [];
    const writeFact = describeTurnWriteFact(receiptView, goal);
    if (gateBlocking && turnGate) {
      try {
        const qg = require('./qualityGate');
        const blk = qg.formatGateBlock(turnGate, { writeFact });
        if (blk) gateFoldParts.push({ kind: 'gate', text: blk });
        if (turnGate.advisoryCodes && turnGate.advisoryCodes.length) send({ type: 'notice', text: '门禁建议（不阻断）：' + turnGate.advisoryCodes.join('、') });
        if (turnGate.notices && turnGate.notices.length) send({ type: 'notice', text: turnGate.notices[0] });
        console.log('[quality-gate] writeFact=' + writeFact);
      } catch (e) { console.warn('[quality-gate] block send failed:', e && e.message); }
    } else if (turnGate && turnGate.advisoryCodes && turnGate.advisoryCodes.length) {
      try { send({ type: 'notice', text: '门禁建议（不阻断）：' + turnGate.advisoryCodes.join('、') }); } catch { /* ignore */ }
    }

    // new49f · 待确认事项（不阻断也要让用户看到具体是哪几条）：门禁只列位置+原文，不替用户定口径。
    //   new49f2：结尾不再写「我没有修改文件」，改为裁定措辞 + 真实写入事实（describeTurnWriteFact）。
    //   new51 ①：同样不再塞进正文，拼进同一条可折叠详情（状态条口径不变）。
    if (turnGate) {
      try {
        const qgP = require('./qualityGate');
        const pendBlk = qgP.formatGatePending ? qgP.formatGatePending(turnGate, { writeFact }) : '';
        if (pendBlk) {
          gateFoldParts.push({ kind: 'pending', text: pendBlk });
          const nPend = (turnGate.items || []).filter((x) => x.code === 'L2_PENDING_CONFIRM' && x.severity === 'advisory').length;
          console.log('[quality-gate] pending=' + nPend + ' writeFact=' + writeFact);
        }
      } catch (e) { console.warn('[quality-gate] pending send failed:', e && e.message); }
    }
    // 一条 notice 承载全部门禁明细（折叠）：blocking / pending 计数给标题用，parts 是两段原文。
    if (gateFoldParts.length) {
      try {
        const nPendFold = (turnGate && Array.isArray(turnGate.items))
          ? turnGate.items.filter((x) => x.code === 'L2_PENDING_CONFIRM' && x.severity === 'advisory').length : 0;
        send({ type: 'notice', text: GATE_FOLD_MARK + JSON.stringify({
          v: 1,
          blocking: (turnGate && Number(turnGate.blocking)) || 0,
          pending: nPendFold,
          parts: gateFoldParts,
        }) });
      } catch (e) { console.warn('[quality-gate] fold send failed:', e && e.message); }
    }

    // new48 · 交付体检：必交文件里还留着「内部备注 / 待补充」这类只该给自己看的话 ⇒ 不算可直接发布，明说。
    //   new49c：已被门禁 L2_INTERNAL_TALK 拦下时不再重复提示（门禁的问题清单里已经有 file+line+证据）。
    try {
      if (goal && goalVerdict && goalVerdict.complete && !gateBlocking) {
        for (const p of (goalVerdict.present || []).slice(0, 2)) {
          const fp = p && p.path;
          if (!fp || !/\.(md|markdown|txt|html?)$/i.test(fp)) continue;
          if (!fs.existsSync(fp)) continue;
          const ftxt = fs.readFileSync(fp, 'utf8');
          if (/(内部备注|发布前待补充|【发布前|请勿外发|待补充 ·)/.test(ftxt)) {
            send({ type: 'notice', text: '⚠️ 交付体检：' + path.basename(fp) + ' 里还留着「内部备注 / 待补充」这类只该给自己看的内容，直接发出去会露馅——发布前删掉。' });
            break;
          }
        }
      }
    } catch { /* ignore */ }

    // new51 · 覆盖保护结论（改了谁 / 另存成什么 / 备份在哪）—— 不许静默。
    if (owNotice) { try { send({ type: 'notice', text: owNotice }); } catch { /* ignore */ } }

    // new47 · 事实核验提醒：回复里出现「精确数字」却没给来源 ⇒ 明说按未核验处理（对应 2i 的真实风险）。
    try {
      const rt = String(r.text || '');
      if (/(MAU|月活|引用|占比|份额|渗透率|排名|指数)/.test(rt) && /\d+(?:\.\d+)?\s*(%|亿|万)/.test(rt)
        && !/(来源|出处|据.{0,12}(报告|数据|统计|官网|白皮书)|https?:\/\/|未核验|未经核验|待核|假设|估算|口径|我查|示例|举例|比如|例如|打比方)/.test(rt)) {
        send({ type: 'notice', text: '⚠️ 事实核验：上面提到的具体数字没有给出可核验来源，按「未核验」处理，别直接写进方案当依据。' });
      }
    } catch { /* ignore */ }

    // 右侧统计面板（类 Claude）：本轮结束后从会话文件算 Token 用量 / 费用 / 时间线。
    // 失败只打日志、不抛：面板是锦上添花，不能因为它把一轮正常对话判成失败。
    try {
      const { collect } = require('./sessionStats');
      const st = await collect({ sessionId: entry.sessionId });
      if (st) send({ type: 'stats', data: st });
    } catch (e) {
      console.warn('[dsh-engine] session stats skipped:', (e && e.message) || e);
    }

    // new49a-rev3 · 讨论上下文：记下「这轮在讨论什么 / 我有没有明确提议执行」，
    //   供下一轮「好，开始吧 / 就按第二套」结合上文理解（记录讨论对象 ≠ 建任务）。
    if (isChatTurn && !goal && !_guideThisTurn) {
      try { recordDiscussContext(cfg, key, pend0, String(userText || '').trim(), String(r.text || '')); } catch (e) { console.warn('[task-pending] record discuss failed:', e && e.message); }
    }
    // （new55）指路轮不跑 recordDiscussContext：模型回复里的「提议」会覆盖掉指路轮记下的候选动作，
    //   下一轮「就按这个」就接不上了（pending 是这一轮唯一的回执入口）。
    // new49b · 四元组（turn_mode / goal_state / execution / acceptance_state）挂在收尾 phase 帧上：
    //   聊天只说明"这一轮在聊"，主任务状态原样带出；不再用「豆芽回复 ⇒ goal=null」这种绝对条件。
    const tupleOf = (accState) => ({
      turn_mode: isChatTurn ? 'chat' : (questionOnly ? 'question' : (goal ? 'work' : 'chat')),
      goal_state: goal ? goal.status : 'none',
      execution: { write_receipts: receiptView.filter((x) => x.state === 'ok').length, write_state: describeWriteState(receipts, cwd, { allDone: receiptView.every((x) => x.state === 'ok' || x.state === 'failed') }).state, verified: verifiedArtifacts.length },
      acceptance_state: accState,
      // new49c：门禁读数（chat / clarify 轮恒为 level:none + calls:0 —— 聊天不跑门禁）
      gate: turnGate
        ? { level: turnGate.level, blocking: turnGate.blocking, advisory: turnGate.advisory, canDeclareDone: turnGate.canDeclareDone, calls: turnGate.gateCalls, codes: (turnGate.blockingCodes || []).slice(0, 6) }
        : { level: 'none', blocking: 0, advisory: 0, canDeclareDone: true, calls: 0 },
    });
    if (r.stopReason !== 'end_turn') {
      send(Object.assign({ type: 'phase', phase: 'error', label: '豆芽未正常结束：' + r.stopReason }, tupleOf('abnormal_end')));
    } else if (isChatTurn) {
      // new48：纯对话 / 聊细节 —— 状态条写「豆芽回复」，不要说「完成」（这一轮没派活，也就无所谓完成）。
      // new49a：主任务进行中的插问 —— 明说主任务还在，避免用户以为聊天把任务聊没了（goal 本身一字不动）。
      send(Object.assign({ type: 'phase', phase: 'done', label: '豆芽回复' + (goal ? '｜主任务进行中（不会被中断）' : '') }, tupleOf('none')));
    } else if (gateBlocking && turnGate) {
      // new49c · 门禁阻断：绝不说「豆芽完成」；把首个阻断 code 挂在状态条上。
      let lab = '交付门禁未通过';
      try { lab = require('./qualityGate').gateLabel(turnGate) || lab; } catch { /* ignore */ }
      send(Object.assign({ type: 'phase', phase: 'done', label: lab }, tupleOf('incomplete')));
      const summary = formatCompletionSummary({ acc, toolCalls: r.toolCalls, cwd });
      if (summary) send({ type: 'notice', text: summary });
    } else if (backfillOnly) {
      // new49c · 同轮补写：本轮补出来的文件只算 produced，要下一轮确认后才算完成。
      send(Object.assign({ type: 'phase', phase: 'waiting', label: '等你确认｜本轮补写已生成，下一轮确认后才算完成' }, tupleOf('incomplete')));
    } else if (questionOnly) {
      // 只提问：不标"完成"，让用户知道它在等回答，而不是默默干完了。
      send(Object.assign({
        type: 'phase',
        phase: 'waiting',
        label: '等你确认' + (goalIncomplete ? '｜主任务进行中（原始交付物尚未生成）' : ''),
      }, tupleOf('none')));
      if (goalIncomplete) {
        const summary = formatCompletionSummary({ acc, toolCalls: r.toolCalls, cwd });
        if (summary) send({ type: 'notice', text: summary });
      }
    } else if (goalIncomplete) {
      // new47：必交文件还没生成 ⇒ 不许报「豆芽完成」，把主任务状态如实挂在状态条上。
      const missShort = (goalVerdict && goalVerdict.missing || []).slice(0, 2).join('、').slice(0, 40);
      send(Object.assign({
        type: 'phase',
        phase: 'done',
        label: '主任务进行中：原始交付物尚未生成' + (missShort ? '（缺 ' + missShort + '）' : ''),
      }, tupleOf('incomplete')));
      const summary = formatCompletionSummary({ acc, toolCalls: r.toolCalls, cwd });
      if (summary) send({ type: 'notice', text: summary });
    } else {
      send(Object.assign({ type: 'phase', phase: 'done', label: '豆芽完成' }, tupleOf('delivered')));
      // 不管模型自己说不说，引擎都补一条「做完了 / 产物在哪 / 哪些没验证」的系统小字。
      // new51d6 · N-9：delivered 分支传 deliveredOk，让「本轮 0 写入但已有成果交付」的文案说人话（见 formatCompletionSummary）。
      const summary = formatCompletionSummary({ acc, toolCalls: r.toolCalls, cwd, deliveredOk: true });
      if (summary) send({ type: 'notice', text: summary });
    }
    if (_deniedThisTurn) {
      send({ type: 'notice', text: '⚠️ 默认权限：本轮有超出工作区的操作被拦截。需要读写更多位置时，点输入框上方的「允许完全访问」。' });
    }

    console.log('[dsh-engine] turn done stopReason=' + r.stopReason + ' text=' + (r.text || '').length +
      ' tools=' + r.toolCalls.length + ' thoughts=' + (r.thoughts || '').length + (thinking ? ' (流式思考)' : '') +
      (questionOnly ? ' (等确认)' : ''));
  } catch (e) {
    turnFailed = true;
    if (budgetTimer) { try { clearInterval(budgetTimer); } catch { /* ignore */ } budgetTimer = null; }
    const msg = String((e && e.message) || e);
    const aborted = ac.signal.aborted || /叫停|abort|cancel/i.test(msg);
    if (aborted) {
      if (budgetStop) {
        // new51c-2 · 预算到线 / 无进展熔断 / 视觉自检超轮：暂停 + 汇报，**不是**失败、**不是**完成
        // new51d · 交付状态门禁（F07）：paused_budget 时模型正文里最后一段（总结/完成声明）不得作为最终结果交付 ——
        //   从闸门里扣留；由运行时生成中立的暂停说明作为本轮唯一正文（只列可核对的事实：工具次数、写入回执、停止原因）。
        let withheldChars = 0;
        let draftSample = '';
        try {
          if (textGate) {
            const g = textGate.take('paused_budget');
            draftSample = String((g && g.withheld) || '');
            withheldChars = draftSample.length;
          }
        } catch { /* ignore */ }
        // new51d · 读「停止瞬间冻结的读数」（budgetStop.tools/visualRounds）：abort 生效前同一步并行发出的调用只进 overrun，别让两处数字打架
        const stopTools = (budgetStop && typeof budgetStop.tools === 'number') ? budgetStop.tools : ((budget && budget.state.tools) || 0);
        const stopRounds = (budgetStop && typeof budgetStop.visualRounds === 'number') ? budgetStop.visualRounds : ((budget && budget.state.visualRounds) || 0);
        const overrun = (budget && budget.state.overrun) || 0;
        // new51d · 磁盘核对：abort 生效前并行发出的写调用可能已经落盘（completed 回执没等到）→ 按修改时间扫本轮新建/改动的文件
        //   （≤2 层，跳过依赖/元数据目录，最多列 30 个；扫不到就当没扫到，不猜）
        let diskFiles = [];
        let diskScanned = false;
        try {
          const since = turnStartMs - 1500;
          const outDisk = [];
          const skipDir = /^(node_modules|\.git|\.dsh|\.workbuddy|\.venv|__pycache__)$/i;
          const walkDisk = (dir, depth) => {
            if (depth > 2 || outDisk.length >= 30) return;
            let ents = [];
            try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
            for (const e of ents) {
              if (outDisk.length >= 30) return;
              if (skipDir.test(e.name)) continue;
              const fp = path.join(dir, e.name);
              if (e.isDirectory()) { walkDisk(fp, depth + 1); continue; }
              try { const s0 = fs.statSync(fp); if (s0.isFile() && s0.mtimeMs >= since) outDisk.push(path.relative(cwd, fp)); } catch { /* ignore */ }
            }
          };
          walkDisk(cwd, 0);
          diskFiles = outDisk;
          diskScanned = true;
        } catch { /* ignore */ }
        // new59 · 暂停时说清「原本要做的事 + 还没做完什么」
        let pausedGoalTitle = '';
        let pausedMissing = '';
        try {
          if (goal) {
            pausedGoalTitle = String(goal.primary_goal || '');
            const reqs0 = (Array.isArray(goal.required_deliverables) ? goal.required_deliverables : []).filter(Boolean);
            if (reqs0.length) {
              const miss0 = reqs0.filter((f) => !findDeliverableOnDisk(cwd, f));
              pausedMissing = miss0.length ? ('必交交付物「' + miss0.join('、') + '」还没生成') : '必交文件已在盘上，但还没走完交付确认';
            } else if (goal.needs_artifact) {
              pausedMissing = '必交文件名还没定，可交付成品还没确认交出去（本轮写出的文件见上面磁盘核对）';
            }
          }
        } catch { /* ignore */ }
        try {
          const dsg = require('./deliveryStateGate');
          const statement = dsg.buildPausedStatement({
            label: budgetStop.label,
            reason: budgetStop.reason,
            receipts: (typeof receiptViewState === 'function') ? receiptViewState() : [],
            tools: stopTools,
            overrun,
            withheldChars,
            diskFiles,
            diskScanned,
            goalTitle: pausedGoalTitle,
            missing: pausedMissing,
          });
          send({ choices: [{ delta: { content: statement }, index: 0, finish_reason: null }] });
        } catch (e3) { console.warn('[delivery-gate] paused statement failed:', (e3 && e3.message) || e3); }
        if (withheldChars > 0) console.log('[delivery-gate] paused → model draft withheld chars=' + withheldChars + ' | head=' + draftSample.slice(0, 120).replace(/\s+/g, ' '));
        console.log('[delivery-gate] paused statement emitted withheld=' + withheldChars + ' tools=' + stopTools + ' overrun=' + overrun + ' diskScanned=' + diskScanned + ' diskFiles=' + diskFiles.length);
        try { if (goal) { goal.updatedAt = new Date().toISOString(); goal.budgetStop = { reason: budgetStop.reason, at: new Date().toISOString(), tools: stopTools, overrun, withheld_chars: withheldChars }; if (withheldChars > 0) goal.lastPausedDraft = draftSample.slice(0, 2000); saveGoals(cfg); } } catch { /* ignore */ }
        send({
          type: 'phase', phase: 'done', label: budgetStop.label,
          turn_mode: (typeof turnKind !== 'undefined' ? turnKind : 'unknown'),
          goal_state: goal ? goal.status : 'none',
          execution: { budget_stop: budgetStop.reason, tool_calls: stopTools, overrun_calls: overrun, visual_rounds: stopRounds, withheld_draft_chars: withheldChars },
          acceptance_state: 'paused_budget',
        });
        send({ type: 'notice', text: budgetStop.notice });
      } else {
        // 非预算中止（用户叫停等）：不算交付，但已写出的正文放行，不吞字
        try { if (textGate) { const g = textGate.drain(); if (g) send({ choices: [{ delta: { content: g }, index: 0, finish_reason: null }] }); } } catch { /* ignore */ }
        send({ type: 'phase', phase: 'done', label: '已停止' });
      }
    } else {
      /* new49b · 失败必须准确说清「失败在哪 + 写没写」—— 需求方的三态：
       *   none 没有发生写入 / partial 部分写入后失败 / uncertain 写入结果无法确认
       *   三态共用一句「没有任何文件写入」是不允许的（会把"可能写了"说成"没写"）。 */
      // new51d · 失败轮：缓冲的正文放行（不吞字）；失败状态由下面的 phase error + notice 说清
      try { if (textGate) { const g = textGate.drain(); if (g) send({ choices: [{ delta: { content: g }, index: 0, finish_reason: null }] }); } } catch { /* ignore */ }
      let diag = {};
      try {
        const dshC = require('./dshClient');
        diag = (typeof dshC.getLastExitInfo === 'function' && dshC.getLastExitInfo()) || {};
      } catch { /* ignore */ }
      const fail = describeFailure(diag, msg);
      const ws = describeWriteState(receiptViewState(), cwd, {});
      try { goal && (goal.lastFailure = { at: new Date().toISOString(), stage: 'turn', code: fail.code, reason: diag.reason || 'turn_fail', msg: msg.slice(0, 160), write_state: ws.state }); } catch { /* ignore */ }
      if (goal) {
        try {
          // 只把「磁盘上确实存在」的产物记进 produced；**不置 done**（失败轮永远不算完成）
          goal.produced = Array.isArray(goal.produced) ? goal.produced : [];
          for (const p of (ws.verified || [])) if (p && fs.existsSync(p) && goal.produced.indexOf(p) < 0) goal.produced.push(p);
          try {
            goal.writeReceipts = receiptViewState().slice(-8).map((r) => ({ id: r.id, title: r.title, state: r.state, path: r.path || '', exists: !!r.exists }));
          } catch { /* ignore */ }
          goal.degradedTurns = (goal.degradedTurns || 0) + 1;
          goal.updatedAt = new Date().toISOString();
          saveGoals(cfg);
        } catch { /* ignore */ }
      }
      recordDshHealth(cfg, {
        engine: 'dsh', event: 'turn_failed', code: fail.code, signal: diag.signal || null,
        stage: fail.stage, sessionKey: key, reason: diag.reason || 'turn_fail',
        action: (ws.state === 'partial' ? 'reported_partial' : (ws.state === 'uncertain' ? 'reported_uncertain' : 'reported_no_write')), write_state: ws.state, ok_receipts: ws.ok, failed_receipts: ws.failed,
        uncertain_receipts: ws.uncertain, hasGoal: !!goal,
      });
      send({
        type: 'phase', phase: 'error',
        label: '豆芽失败：' + fail.text + '｜' + ws.text,
        turn_mode: (typeof turnKind !== 'undefined' ? turnKind : 'unknown'),
        goal_state: goal ? goal.status : 'none',
        execution: { write_state: ws.state, write_receipts: ws.ok, verified: ws.verified.length },
        acceptance_state: ws.state === 'partial' ? 'partial_written' : (ws.state === 'uncertain' ? 'write_unconfirmed' : 'failed_no_write'),
      });
      send({
        type: 'notice',
        text: '⚠️ 本轮没有完成：' + fail.text + '。' + ws.text + '。' +
          (goal ? '主任务仍未完成（状态：' + (GOAL_STATUS_CN[goal.status] || goal.status) + '），修好引擎后重试即可。' : '这一轮没有任何文件产出。'),
      });
      console.error('[dsh-engine] turn failed:', msg, '| write_state=' + ws.state);
    }
    // new32 · 即使本轮模型层失败（如 dsh 起不来），用户这轮说的话也要落进长期记忆：
    //   记忆抽取是本地规则（memoryExtractor），不需要模型回复；只在失败分支记 user 消息。
    if (!aborted) await commitMemTurn(key, payload && payload.username, userText, '', 'fallback');
  } finally {
    try { res.end(); } catch { /* ignore */ }
  }
}

/** new32 · 每会话一份记忆抽取用的消息数组（跨轮复用同一引用 ⇒ runMemoryTurn 的水位线只抽新增）。 */
const memConvs = new Map();
async function commitMemTurn(key, owner, userText, assistantText, tag) {
  try {
    const backendMod = require('./backend');
    if (!owner || typeof backendMod.runMemoryTurn !== 'function') return;
    const k = String(key || '');
    let conv = memConvs.get(k);
    if (!conv) { conv = []; memConvs.set(k, conv); }
    const u = String(userText || '').trim();
    const a = String(assistantText || '').trim();
    if (u) conv.push({ role: 'user', content: u });
    if (a) conv.push({ role: 'assistant', content: a });
    if (!u && !a) return;
    if (conv.length > 60) conv.splice(0, conv.length - 60);
    const memOutcome = await backendMod.runMemoryTurn(conv, owner);
    if (memOutcome && memOutcome.status !== 'NO_CHANGE') {
      console.log('[Memory] turn' + (tag ? '(' + tag + ')' : '') + ' ' + memOutcome.status + '/' + memOutcome.reason + ' passed=' + (memOutcome.passedCount || 0) + ' rejected=' + (memOutcome.rejectedCount || 0));
    }
  } catch (e) {
    console.warn('[dsh-engine] memory turn skipped:', (e && e.message) || e);
  }
}

/** 关闭全部会话与子进程（应用退出时调用）。 */
async function disposeDshEngine() {
  sessions.clear();
  if (_client) { try { await _client.dispose(); } catch { /* ignore */ } _client = null; }
}

/** 把 chatOnce 的 messages 拍平成一段任务文本（保留 system/assistant 角色标记）。 */
function flattenMessages(payload) {
  const msgs = payload && Array.isArray(payload.messages) ? payload.messages : [];
  const parts = [];
  for (const m of msgs) {
    if (!m || !m.role) continue;
    const text = typeof m.content === 'string'
      ? m.content
      : Array.isArray(m.content)
        ? m.content.map((c) => (c && typeof c.text === 'string' ? c.text : '')).join('\n')
        : '';
    if (!text.trim()) continue;
    const label = m.role === 'system' ? '【系统设定】' : m.role === 'assistant' ? '【已有回复】' : '【任务】';
    parts.push(label + '\n' + text.trim());
  }
  const ctxText = contextTextOf(payload);
  if (ctxText.trim()) {
    parts.push('【上下文】\n' + ctxText.trim());
  }
  return parts.join('\n\n');
}

/**
 * 给「结构化补全」用的一次性 DSH 任务（/api/chat-once 的 DSH 分支）。
 * 与主对话的区别：每次新建会话、跑完即关，不保留历史；默认思考档 high（不按关键词升 max，
 * 否则每个模块助手调用都会变慢变贵）。
 *
 * @param {{payload:object, cfg:object, timeoutMs?:number}} o
 * @returns {Promise<{stopReason:string, text:string, thoughts:string, updates:Array, toolCalls:Array}>}
 */
async function runDshTask({ payload, cfg, timeoutMs }) {
  const cwd = workspaceOf(cfg);
  _fullAccess = !!((cfg || {}).dshFullAccess);
  _deniedThisTurn = false;
  let prompt = flattenMessages(payload);
  if (!prompt.trim()) throw new Error('没有可发送的消息');
  try { prompt += await buildAttachmentBlock(payload, cfg); } catch (e) { console.warn('[dsh-engine] 附件块拼装失败(task):', e && e.message); }
  const model = resolveModelRoute(cfg, resolveModel(cfg));
  const forcedEffort = (cfg && cfg.dshEffort) || process.env.DOUYA_DSH_EFFORT || 'high';
  const effort = String(forcedEffort).trim() || 'high';
  const cli = await ensureClient(cwd);
  const s = await cli.newSession({ cwd, model, effort, mcpServers: skillMcpServers(cfg) });
  try {
    const r = await cli.prompt(s.sessionId, prompt, {
      timeoutMs: Number(timeoutMs) > 0 ? Number(timeoutMs) : (Number(process.env.DOUYA_DSH_TASK_TIMEOUT_MS) > 0 ? Number(process.env.DOUYA_DSH_TASK_TIMEOUT_MS) : 5 * 60 * 1000),
    });
    return r;
  } finally {
    try { await cli.close(s.sessionId); } catch { /* ignore */ }
  }
}

async function resetDshSession(key) {
  const entry = sessions.get(String(key || ''));
  // new47：清会话同时清主任务状态（「新对话」不该带着旧主任务）。
  try { goals.delete(String(key || '')); saveGoals({}); } catch { /* ignore */ }
  if (!entry) return false;
  try { const cli = await ensureClient(entry.cwd || workspaceOf({})); await cli.close(entry.sessionId); } catch { /* ignore */ }
  sessions.delete(String(key || ''));
  return true;
}

module.exports = { runDshChatTurn, isAskingTurn, n61On, runDshTask, disposeDshEngine, resetDshSession, resolveEffort, resolveModel, resolveModelRoute, resolveTurnModel, isComplexRequest, isShortConfirmation, routeTextForModel, flattenMessages, withProtocol, formatCompletionSummary, buildPersonaPrompt, buildChatBlock, userDataDirOf, decidePermission, classifyUserTurn, extractGoalFromText, normalizeGoalTitle, inferDeliverablesFromReply, cleanDeliverableName, looksLikeTask, makeGoal, buildGoalBlock, buildAcceptanceBlock, checkGoalDelivery, findDeliverableOnDisk, getTaskGoal, clearTaskGoal, isChatIntent, extractIntentFeatures, intentOf, analyzeUtterance, e1MandateOf, e1ClauseIsOrder, hypoOfText, splitClauses, posVerdictOf, n49aLegacyDecide, readPendingAll, clearPending, pendingTtlMs, buildPending, optionPickOf, preferenceToneOf, isPureFollowup, topicOf, extractOfferFromReply, confirmToneOf, isConcreteAction, hasSpecificObject, hasTaskContent, pendingTaskSource, resolveTurnIntent, goalFromContext, recordDiscussContext, describeWriteState, describeFailure, recordDshHealth, isWriteToolTitle, hintPathFromUp,
  // new51b · 运营能力线（③④⑤）导出给单测
  buildOpsAuxBlocks, opsResearchBlock, activityNeedOf, activityBlock, designAuxBlock, designThemeAskBlock, recentUserTextOf };
