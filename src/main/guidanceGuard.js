'use strict';
/**
 * guidanceGuard.js —— new55 · 「苍蓝星」：员工不知道怎么做的时候，指方向（v0 判据，纯函数、无 IO）
 *
 * 需求方 2026-12-28 16:57 定的方向（原话）：
 *   「后续迭代的方向 让douya更有思维扩展性 就像 指引明路的苍蓝星 ...... 不用想着替代员工干活
 *     但在员工不知道怎么做的时候指引方向 这是douya的核心能力 跟通用模型不一样的地方」
 *
 * 为什么需要这一层（2026-12-28 实测 3.0.6 源码，7 句卡壳话术）：
 *   · 5 句命中 activityBriefGuard 的活动门 → 直接弹「做成什么形态 / 给谁看谁执行 / 跟上次什么关系」
 *     3 项问卷（连「元旦活动不知道怎么搞 你帮我想想」都先弹问卷）——卡住的人答不上来这 3 题；
 *   · 「第一次做直播 完全没思路」→ intentOf 判 work/R4，活动门不认（直播不是活动）→ 直接进交付流水线，
 *     work 轮写着「必交交付物：一份可交付文件，必须在工作区里真的写出来」（agentEngineDsh.js:1561）
 *     → 没方向也被逼着硬写一份；
 *   · 「指引」目前只有共创分支一层软提示词（agentEngineDsh.js:1390-1397），没有判据、没有优先级、没有验收；
 *     agentEngineDsh.js:1493 还写着活动块优先级最高、**不要**先摆做法；
 *   · 卡住时引擎的出口是两句固定反问（agentEngineDsh.js:2160 / 2163）——把球踢回给最需要方向的人。
 *
 * 本文件 v0 只做「判据」（detect）+ 「要注入的提示词块」（guidanceBlock）。
 *   · 不改引擎：agentEngineDsh.js 未 require 本文件（tests/n55 的 W1 断言锁这一点）；
 *   · 不写状态：引擎怎么记 pending，由接线那次一起做（见 douya-guiding-star-design-v0.md §5.2）。
 *
 * 判据（确定性，不靠模型自觉）——两条同时成立才进 stuck：
 *   ① 命中卡壳信号（STUCK_RE）；② 不是「已经明确要东西」（有产物词 + 派活动词 → 那是派活，走原路）。
 * 还要排除三类误伤：
 *   · 事实询问：「我不知道预算够不够」带「不知道」，但那是说困难、不是问方向；
 *   · 评价复盘：「上次活动真不错」带「活动」，是评价不是求助；
 *   · 取消：「算了」「不用了」。
 */

/** 卡壳信号：人在说「我不知道怎么下手」（少而硬；不要往里塞泛词） */
const STUCK_RE = /(不知道|没思路|没头绪|不晓得|从哪下手|从哪开始|怎么弄|怎么搞|怎么开始|怎么做|怎么办|帮我想想|想不出来|拿不准|没经验|第一次做|没方向|没抓手|无从下手|该怎么)/;

/** 事实询问：带「不知道」但是在说「不知道某个数 / 行不行」，不是问方向 */
const FACT_Q_RE = /(不知道|不确定|不清楚|说不准|拿不准|不晓得).{0,5}(多少|几|能不能|够不够|行不行|好不好|是不是|有没有|什么时候|多少钱|要不要)/;

/** 评价 / 复盘：提到活动/事情，但是在回顾，不是求助 */
const EVAL_RE = /(不错|挺好|真好|挺成功|很成功|蛮好|成功|怎么样|如何|复盘|回顾|效果|数据|哪里有问题|有什么问题)/;

/** 取消 / 作废 */
const CANCEL_RE = /(算了|不用了|先不|取消|别弄了|不弄了|没什么)/;

/** 产物词：说得出要什么（方案 / 脚本 / 海报…） */
const ARTIFACT_RE = /(方案|脚本|海报|长图|落地页|表格|清单|排期|文案|稿子|稿|PPT|ppt|文档|计划书|策划书|SOP|流程图|话术)/;

/** 派活动词：命令式要东西（帮我写 / 给我做 / 生成 / 保存…）——注意不收裸「做个」（「老板让我做个方案」是指路场景） */
const ASK_CMD_RE = /(帮我|给我|请你|麻烦|写一?[份个段篇张]|出一?[份个张版]|生成|写成|保存|落盘|另存|导出|修改)/;

/**
 * detect(text, opts) → { stuck, reason, mode, ... }
 *   reason: 'empty' | 'cancel' | 'no-stuck-signal' | 'fact-question' | 'evaluation' | 'clear-ask' | 'stuck'
 *   mode:   'guide'（无产物：只指路，不写文件）| 'guide-then-work'（有产物但卡住：先指路再开工）
 * opts.turnKind: 'cancel' 直接不算（由调用方传入引擎判的 turnKind，可选）
 */
function detect(text, opts) {
  const t = String(text == null ? '' : text).trim();
  const o = opts || {};
  if (!t) return { stuck: false, reason: 'empty' };
  if (o.turnKind === 'cancel' || CANCEL_RE.test(t)) return { stuck: false, reason: 'cancel' };
  if (!STUCK_RE.test(t)) return { stuck: false, reason: 'no-stuck-signal' };
  if (FACT_Q_RE.test(t)) return { stuck: false, reason: 'fact-question' };
  if (EVAL_RE.test(t) && !/(怎么|如何|从哪|帮我想想|怎么办)/.test(t)) return { stuck: false, reason: 'evaluation' };
  const hasArtifact = ARTIFACT_RE.test(t);
  const hasAskCmd = ASK_CMD_RE.test(t);
  if (hasArtifact && hasAskCmd) return { stuck: false, reason: 'clear-ask', hasArtifact: true, hasAskCmd: true };
  return {
    stuck: true,
    reason: 'stuck',
    mode: hasArtifact ? 'guide-then-work' : 'guide',
    hasArtifact,
    hasAskCmd,
    // 接线用：下一轮用户若回「1 / 就按这个」要能接上，pending 该记的东西（引擎侧还没接）
    candidate: { referent: t.slice(0, 80), askCount: 1 },
  };
}

/** 要注入的提示词块（v0：5 条可验收规格 + 优先级声明 + 默认假设值） */
function guidanceBlock() {
  return '\n\n' + [
    '【卡住 · 先指方向（本块优先级最高：与「对话模式·一次最多问一个」「共创分支·给 2~3 套」「活动块·不要先摆做法」冲突时，一律以本块为准）】',
    '用户现在不知道从哪下手。这一轮不写文件、不宣布完成、不弹问卷、不要反问「你要先做哪个」。做完下面 5 件就停：',
    '1. **先给一个明确推荐**：开头一句「如果是我，我会先做 X」，并说清为什么（一句话就够）。X 必须是**今天就能动手的第一步**（不是「可以做私域」这种方向词）。',
    '2. **最多再给 1 个备选**（不是 2~3 套）：写清 做法一句 / 适合什么情况 / 最大风险或成本。',
    '3. 至少 1 处标「**这是我的假设**」：没核实的信息单列（已确认 / 假设 / 待确认），不许编数字当事实。',
    '4. 结尾收成一个能回的动作（用这几句，引擎认）：回「就按这个」我就开工 / 想换另一套就说「就按第二套」 / 都不对就说哪不对。',
    '5. 不写文件、不落盘、不宣布完成、不承诺「我现在就做」——要开工等用户回话。',
    '',
    '默认假设（他没说就按这个，明写出来让他改）：交付形态「活动方案文档」、与上次关系「新做一套」。',
    '素材优先用已知事实：企业档案 / 品牌口径 / 用户记忆里的「上次」——用不上就标假设，不许拿通用说法糊弄。',
  ].join('\n');
}

module.exports = { detect, guidanceBlock, STUCK_RE, FACT_Q_RE, EVAL_RE, CANCEL_RE, ARTIFACT_RE, ASK_CMD_RE };
