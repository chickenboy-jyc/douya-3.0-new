/* new50 · P1-3 回归单测（V1 §6 判据 3/4）+ new50 提示词存在性断言
 * 只测纯函数，不启 app。run: node _n50_p13_unit.js
 */
const fs = require('fs');
const path = require('path');
const SRC = path.join(__dirname, '..', 'src', 'main');
const E = require(path.join(SRC, 'agentEngineDsh.js'));
const P = require(path.join(SRC, 'douyaPersonaDsh.js'));

let pass = 0, fail = 0;
const ok = (name, cond, extra) => { if (cond) { pass++; console.log('  ✓ ' + name); } else { fail++; console.log('  ✗ ' + name + (extra ? ' → ' + extra : '')); } };

console.log('== M03：目标名规范化 + 必交文件名补登记 ==');
{
  const raw = '帮我分析最近一个月的客服问题记录，找出最常见的五类问题，统计占比，输出一份给需求方看的报告。';
  const ex = E.extractGoalFromText(raw);
  ok('title 含「客服问题记录分析报告」', /客服问题记录分析报告/.test(ex.title), ex.title);
  ok('title ≤ 16 字', ex.title.length <= 16, ex.title.length);
  ok('req 初始为空（句子里没有文件名）', ex.files.length === 0, JSON.stringify(ex.files));
  ok('needs_artifact=true', ex.needsArtifact === true);
  // 模拟本轮回复（模型报文件名）
  const rep = '数据已跑完：2,948 条问答，五类占比补齐。将保存为 客服问题记录分析报告.md，放到工作区。';
  const inf = E.inferDeliverablesFromReply(rep);
  ok('回复里能抽出必交文件名', inf.indexOf('客服问题记录分析报告.md') >= 0, JSON.stringify(inf));
  // 已交付后补登记（模拟引擎收尾）
  const goal = E.makeGoal(ex, raw);
  if (!goal.required_deliverables.length && inf.length) goal.required_deliverables = inf;
  ok('收尾后 required_deliverables 非空', goal.required_deliverables.length === 1, JSON.stringify(goal.required_deliverables));
}

console.log('== M06：整段照抄 → 收敛成「实施方案」 ==');
{
  const raw = '这个想法不错，帮我做一份完整的实施方案，包含数据需求、分析流程、技术依赖、实施阶段和验收指标。';
  const ex = E.extractGoalFromText(raw);
  ok('title 收敛为「实施方案」', ex.title === '实施方案', ex.title);
  ok('title ≤ 16 字（原 34 字）', ex.title.length <= 16, ex.title.length);
  ok('不再包含「包含数据需求…」修饰从句', !/包含数据需求/.test(ex.title));
}

console.log('== 不误伤：其余题目的目标名保持合理 ==');
{
  const t4 = E.extractGoalFromText('就按你刚才指出的问题，把春季活动方案修改成可执行版本，保存为春季活动方案V2b.md。');
  ok('T4 仍带出 files', t4.files.indexOf('春季活动方案V2b.md') >= 0, JSON.stringify(t4.files));
  ok('T4 title 未被乱改（含「春季活动方案」）', /春季活动方案/.test(t4.title), t4.title);
  const d1 = E.extractGoalFromText('帮我写一篇青禾芽的品牌介绍，准备放在官网。要求面向口腔诊所采购人员，突出平台能解决什么采购问题，不能编造企业资质和经营数据，控制在1200字以内。');
  ok('D01 title 不变（含品牌介绍）', /品牌介绍/.test(d1.title), d1.title);
  ok('D01 needs_artifact=false（未落文件）', d1.needsArtifact === false);
  const a = E.extractGoalFromText('帮我写一份春季活动方案');
  ok('「帮我写一份春季活动方案」→ 春季活动方案', a.title === '春季活动方案', a.title);
  ok('空句返回 null（不抛）', E.extractGoalFromText('') === null);
  ok('normalizeGoalTitle 空 title 返回空串', E.normalizeGoalTitle('x', '') === '');
  const g = E.makeGoal(E.extractGoalFromText('帮我写一份春季活动方案'), '帮我写一份春季活动方案');
  ok('makeGoal 正常建 goal', g.primary_goal === '春季活动方案' && g.status === 'in_progress');
}

console.log('== inferDeliverablesFromReply 清洗与去重 ==');
{
  ok('「写成一份 排期表.xlsx」→ 排期表.xlsx', JSON.stringify(E.inferDeliverablesFromReply('那你写成一份 排期表.xlsx 吧')) === JSON.stringify(['排期表.xlsx']), JSON.stringify(E.inferDeliverablesFromReply('那你写成一份 排期表.xlsx 吧')));
  ok('多个文件名去重', JSON.stringify(E.inferDeliverablesFromReply('A方案.md 和 B方案.md，见 A方案.md')) === JSON.stringify(['A方案.md', 'B方案.md']), JSON.stringify(E.inferDeliverablesFromReply('A方案.md 和 B方案.md，见 A方案.md')));
  ok('没有文件名 → 空数组', E.inferDeliverablesFromReply('已经全部写好了，你验收吧').length === 0);
  ok('脏字符不抛', E.inferDeliverablesFromReply('。。.md ').length >= 0);
}

console.log('== V1 判据 6：举例词豁免（M05）==');
{
  const src = fs.readFileSync(path.join(SRC, 'agentEngineDsh.js'), 'utf8');
  const m = src.match(/!\/([^\n]*?)\.test\(rt\)\)\s*\{\s*\n\s*send\(\{ type: 'notice', text: '⚠️ 事实核验/);
  const re = m ? m[1] : '';
  ok('豁免正则含 示例/举例/比如/例如', ['示例', '举例', '比如', '例如'].every((k) => re.indexOf(k) >= 0), re.slice(0, 80));
  ok('豁免正则仍含 假设/估算/口径/未核验/来源', ['假设', '估算', '口径', '未核验', '来源'].every((k) => re.indexOf(k) >= 0));
}

console.log('== new50 提示词存在性（共创分支 / 反驳与假设 / 先报文件名 / 重算）==');
{
  const chat = E.buildChatBlock();
  ok('chat 块有【共创分支】', /【共创分支/.test(chat));
  ok('共创分支要求 2~3 套真的不一样', /2~3 套真的不一样/.test(chat));
  ok('共创分支要求写风险（具体）', /最大的风险是什么/.test(chat));
  ok('共创分支要求标假设', /这是我的假设/.test(chat));
  ok('共创分支要求敢反驳', /有硬伤就直说/.test(chat));
  ok('共创分支要求改条件重算（前后对比）', /重算并列出前后对比/.test(chat));
  ok('chat 块仍保留「不得承诺执行」硬约束', /不得承诺执行/.test(chat));
  ok('chat 块仍保留「不写文件」硬约束', /不要写文件/.test(chat));
  const proto = E.withProtocol('test');
  ok('PROTOCOL 有 2j 反驳与假设', /2j\. 【反驳与假设/.test(proto));
  ok('2j 要求三档：已确认 / 假设 / 待确认', /已确认/.test(proto) && /假设/.test(proto) && /待确认/.test(proto));
  ok('2j 要求改条件在上一版上重算', /在上一版上重算/.test(proto));
  ok('PROTOCOL 有 2k 先报文件名', /2k\. 【第一次写文件前先报文件名】/.test(proto));
  const pb = P.buildPersonaBlock({ userName: '潘一琪' });
  ok('persona 有 7b 共创场合', /7b\. \*\*new50·共创场合\*\*/.test(pb));
  // new51d7 · N-11 口吻定向修订（2026-12-18 20:09 批准）：默认人设从「毒舌、每轮必吐槽」改为
  //   「直接、敢挑问题，但不表演吐槽」；DOUYA_N58_TONE=0 才回旧文案。期望按新默认改。
  ok('persona 改为直接语气（可带一点嘴损的比喻，挑问题不是表演吐槽）', /可以直接挑明，直白、可以带一点嘴损的比喻/.test(pb) && /不是表演吐槽/.test(pb));
  ok('persona 7b 共创场合不强制吐槽（最多一处）', /也别强制吐槽（最多一处）/.test(pb));
}

console.log('\n结果：pass=' + pass + ' fail=' + fail);
process.exit(fail ? 1 : 0);
