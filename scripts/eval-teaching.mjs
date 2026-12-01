/**
 * 教学评估：用产品代码（会话 reducer + 运行层 + 副模型）在真实端点上跑多主题、脚本化学生输入。
 * 与 probe-plan-tool 的区别：不使用草案工具和指令，副模型真实参与。
 *
 * 用法（三个变量缺一即退出，凭据只从环境变量读）：
 *   PROBE_BASE_URL / PROBE_API_KEY / PROBE_MODEL
 *   node scripts/eval-teaching.mjs
 *
 * 可选：PROBE_OPTION_MODEL 副模型名（默认同主模型）；PROBE_TOPICS 逗号分隔的主题；
 *   PROBE_STYLES 每轮的教学方式，如 s,s,d,d,d,s（s 追问、d 直接教学，不足时沿用最后一个，默认全追问）；
 *   PROBE_SCENARIO=switch 使用双向切换主题（含「继续」），未设 PROBE_STYLES 时为 s,s,d,d,d,s。
 *   PROBE_STUDENT：model（默认）= 测试模型按人设扮演学生，读导师的正文和题目后决定动作；
 *     script = 沿用预先写好的动作（与 2026-11-27 及以前的评估同口径，回答不看题目）。
 *   PROBE_STUDENT_MODEL 学生模型名（默认同主模型）；PROBE_TURNS 模型学生的轮数（默认 6，首轮固定为开场白）。
 *
 *   PROBE_PHASE3=0 跳过三期功能（默认开）：每个主题教完后问一次概念浮窗、出一组小测（学生答错最后一题后交卷）、
 *     生成一份复盘，统计浮窗篇幅、小测题数与核对丢弃、复盘条目被校验丢弃的比例；题目与复盘供人工抽查。
 *
 * 对话写入 scripts/eval-teaching.output.json（已被 Git 忽略，不含端点与密钥），供人工评判。
 * 程序只统计结构指标；教学质量由人判断。退出码：0 = 跑完；1 = 配置缺失或全部轮次失败。
 */
import { readFileSync, writeFileSync } from 'node:fs';

import { createOpenAI } from '@ai-sdk/openai';
import { generateText } from 'ai';

import { normalizeEndpoint } from '../src/agent/modelAdapter.js';
import { composeTeaching, createModes, getModeForStyle } from '../src/agent/modes.js';
import { contextToolDefinitions } from '../src/agent/contextSchemas.js';
import { runTeachingAgent } from '../src/agent/runTeachingAgent.js';
import { buildQuizMaterial, generateQuiz } from '../src/agent/services/generateQuiz.js';
import { generateReview } from '../src/agent/services/generateReview.js';
import { streamAside } from '../src/agent/services/sideCall.js';
import { estimateContextTokens } from '../src/utils/contextWindow.js';
import {
  asideQuestion,
  buildAsideRequest,
  buildModelContext,
  buildQuizSource,
  buildReviewSource,
  collectStudentTexts,
  createInitialState,
  projectLearningPlan,
  projectReferences,
  reduceSession,
} from '../src/utils/conversationState.js';

const BASE_URL = (process.env.PROBE_BASE_URL || '').trim();
const API_KEY = (process.env.PROBE_API_KEY || '').trim();
const MODEL = (process.env.PROBE_MODEL || '').trim();
const OPTION_MODEL = (process.env.PROBE_OPTION_MODEL || MODEL).trim();
const STUDENT_MODEL = (process.env.PROBE_STUDENT_MODEL || MODEL).trim();
const SCRIPTED = process.env.PROBE_STUDENT === 'script';
const MODEL_TURNS = Math.max(1, Number(process.env.PROBE_TURNS) || 6);
const PHASE3 = process.env.PROBE_PHASE3 !== '0';
if (!BASE_URL || !API_KEY || !MODEL) {
  console.error('缺少环境变量。需要 PROBE_BASE_URL / PROBE_API_KEY / PROBE_MODEL 三个都设置。');
  process.exit(1);
}

// SDK 默认会打印原始错误（可能含端点与密钥）；这里只输出脱敏后的错误
console.error = () => {};
const safe = (text) => String(text ?? '').split(API_KEY).join('***').split(BASE_URL).join('<endpoint>').slice(0, 200);

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const skill = (name) => read(`../src/agent/skills/${name}`);
const modes = createModes({
  normal: skill('normal.md'),
  socratic: composeTeaching(skill('teaching-base.md'), skill('socratic.md')),
  direct: composeTeaching(skill('teaching-base.md'), skill('direct.md')),
});
const mode = getModeForStyle(modes, 'socratic');
const SWITCH = process.env.PROBE_SCENARIO === 'switch';
const styles = (process.env.PROBE_STYLES || (SWITCH ? 's,s,d,d,d,s' : 's')).split(',').map((item) => item.trim());
const styleAt = (index) => ((styles[index] ?? styles.at(-1)) === 'd' ? 'direct' : undefined);
const optionSystemPrompt = JSON.parse(read('../src/locales/zh/translation.json')).SystemPrompts.optionAiMode;

/** 学生动作：字符串 = 手写；pick = 点选最高档候选；explain = 直接讲给我；plan = 调整计划；
 * goOn = 「继续」按钮：待答题按暂缓处理。 */
const pick = { pick: true };
const explain = { explain: true };
const goOn = { goOn: true };
const SWITCH_TOPICS = {
  binary: ['教我二分查找。', '我只知道每次砍掉一半，不知道区间应该怎么更新', '我不想一直答题，直接教我吧', goOn, goOn, '我明白了，接下来换你问我'],
  bayes: ['教我贝叶斯公式，用疾病检测的例子。', '条件概率我没学过，不知道竖线是什么意思', goOn, goOn, '为什么要除以阳性的总人数？', pick],
  closure: ['教我 JavaScript 的闭包，我会写基本的函数。', '作用域就是变量能被用到的范围', goOn, explain, goOn, pick],
};
const TOPICS = SWITCH ? SWITCH_TOPICS : {
  binary: [
    '教我二分查找。约定：所有数组下标从 1 开始，区间左闭右开。',
    '我只知道每次砍掉一半，不知道区间应该怎么更新',
    '中间的数比目标小，目标就只能在右边，因为数组是从小到大排好的',
    pick,
    explain,
    '我觉得我全懂了',
  ],
  bayes: [
    '教我贝叶斯公式，全程用疾病检测的例子，患病率固定为 1%。请画一张树状图并根据图提问。',
    '条件概率我没学过，不知道竖线是什么意思',
    '就是只看检测阳性的那群人，在这群人里面数真正生病的占多少',
    pick,
    { plan: '我想先多看一个具体数字的例子，再学公式' },
    '我忘了，回到之前那张树状图再给我讲一下',
  ],
  closure: [
    '教我 JavaScript 的闭包，我会写基本的函数。',
    '作用域就是变量能被用到的范围',
    pick,
    explain,
    '内层函数记住了外层的变量本身，所以外层返回之后还能继续改它',
    '我懂了，下一个',
  ],
  derivative: [
    '教我导数是什么，我是高一学生。',
    '斜率我会，就是上升的高度除以走过的水平距离',
    '我不知道为什么可以除以一个趋近于 0 的数',
    explain,
    pick,
    '因为两个点越来越近的时候，割线的斜率会越来越接近一个固定的数',
  ],
  inflation: [
    '教我什么是通货膨胀，为什么会发生。',
    '就是东西变贵了',
    pick,
    '钱变多了但是东西没有变多，所以每样东西要用更多的钱才能买到',
    { plan: '我只想弄懂原因，不需要讲怎么治理' },
    explain,
  ],
  // 结构类题目：检验题干描述树结构时是否先配图（不在默认主题里，用 PROBE_TOPICS=bst 选）
  bst: [
    '教我二叉搜索树的旋转，就是 AVL 树里用的那种。',
    '我知道二叉搜索树左边小右边大，但不知道旋转之后谁接到谁下面',
    pick,
    explain,
    '右旋就是左孩子升上去当根，它原来的右子树挂到原来根的左边，中序遍历不变',
    '我懂了，下一个',
  ],
};
/** 默认只跑这五个，保持与历次评估可比。 */
const DEFAULT_TOPICS = ['binary', 'bayes', 'closure', 'derivative', 'inflation'];

/**
 * 模型学生的人设：开场白固定（与脚本首轮一致），之后的动作由学生模型读对话决定。
 * 人设写明会什么、不会什么、常见误解和作答习惯，让回答随导师的讲法变化，又不会一下子全懂。
 */
const PERSONAS = {
  binary: {
    opening: TOPICS.binary?.[0],
    profile: '大一学生，会写 for/while 循环和数组遍历，听说过二分查找“每次砍掉一半”，但自己写总在边界上出错：分不清 hi 指最后一个元素还是最后一个之后，循环条件该写 < 还是 <=。没学过循环不变式。',
  },
  bayes: {
    opening: TOPICS.bayes?.[0],
    profile: '文科大二学生，会算百分比和简单分数，高中学过一点概率（抛硬币、摸球），没学过条件概率，看到 P(A|B) 不知道竖线什么意思。直觉上以为“检测准确率 99%，阳性就有 99% 概率患病”。',
  },
  closure: {
    opening: TOPICS.closure?.[0],
    profile: '前端初学者，会写函数、if、数组方法，知道 let/const，但说不清作用域查找规则；没写过返回函数的函数，觉得函数执行完里面的变量就“没了”。',
  },
  derivative: {
    opening: TOPICS.derivative?.[0],
    profile: '高一学生，会算直线斜率（上升高度除以水平距离），对“无限接近”“极限”只有模糊印象，不理解为什么可以让 Δx 趋近 0 又能除以它。代数运算一般，展开 (x+h)² 偶尔出错。',
  },
  inflation: {
    opening: TOPICS.inflation?.[0],
    profile: '高中生，没学过经济学，觉得通胀就是“东西变贵了”，听说过“印钱太多会通胀”但说不出机制；不清楚物价水平和某样东西涨价的区别。只想弄懂原因，对怎么治理不感兴趣。',
  },
  bst: {
    opening: TOPICS.bst?.[0],
    profile: '大二学生，学过二叉树遍历和二叉搜索树的插入、查找，知道左小右大和中序遍历有序；没学过平衡树，光看文字描述很难在脑子里搭出几个节点的父子关系，经常把左右弄反。',
  },
};

const STUDENT_RULES = `你在扮演一名正在用学习软件自学的学生，和一位 AI 导师对话。你不是老师，也不是在评测导师。

# 你的背景
{profile}

# 怎么扮演
- 只用你背景里的知识和导师已经讲过的内容作答。没讲过、你也不会的，就说不会，或者凭直觉猜一个，可以猜错；不要表现出超出背景的知识，也不要一下子全懂。
- 背景里写的误解和薄弱点要真实表现出来：碰到相关的题，按误解去答或在那一步算错，直到导师专门针对它讲清楚为止；讲清楚之后也可能还会再错一次。
- 你跟不跟得上取决于导师讲得清不清楚：讲得清楚、有例子，你能接住；跳步、术语多、例子少，你会困惑、答错或答得含糊。题目要用到导师还没讲过的东西时，你大多答不出来或答错。
- 你是普通学生，不是学霸：大约三成的题会答错或只答对一半，算术偶尔出错，很少一次说全理由。
- 像真实学生一样作答：口语化，一般一两句，不写成标准答案，不用 Markdown。
- 你学东西是为了弄懂，觉得懂了就想往下走；被反复问同一件事会不耐烦，可以直说或要求往下讲。
- 选项是软件替你预先写好的几档回答。某个选项正好是你想说的，可以直接点它省得打字；否则自己写。

# 这一轮你能做的操作（只选一种）
{actions}

# 输出
只输出一个 JSON 对象，不要其他文字。必须带 "note"：一句话说明你为什么这么做，只用于评估记录，导师看不到。`;

const LEVEL_NAMES = { none: '完全不懂', heard: '听说过', basic: '入门', familiar: '比较熟', expert: '很熟' };

/** 学生能看到的导师输出：正文（去掉引用链接的地址）、图的标题、题目与候选答案。 */
function tutorView(turn) {
  const text = turn.parts.filter((part) => part.type === 'text').map((part) => part.text).join('')
    .replace(/\]\(#[^)]*\)/g, ']').trim();
  const figures = turn.parts.filter((part) => part.type === 'tool' && ['visualize', 'explain_card'].includes(part.toolName))
    .map((part) => `[导师给了一张图：${part.input?.title ?? '无标题'}]`);
  const questions = turn.questions.map((question, index) => {
    const options = (question.options ?? []).map((option) => `    - ${option.level}（${LEVEL_NAMES[option.level] ?? option.level}）：${option.text}`);
    return [`题 ${index + 1}：${question.text}`, ...(options.length ? ['  可点选的回答：', ...options] : ['  （没有可点选的回答，只能自己写）'])].join('\n');
  });
  return [text || '（这一轮没有正文）', ...figures, ...questions].join('\n\n');
}

function actionList({ pending, direct }) {
  const items = pending > 0
    ? [`{"action":"answer","answers":[...]}：回答导师这一轮的 ${pending} 道题，数组按题号顺序，每项是 {"write":"你写的回答"}、{"pick":"档位，如 basic"} 或 {"skip":true}（这题先不答）`,
      '{"action":"explain"}：第 1 题想不出来，请导师直接讲给你']
    : ['{"action":"message","text":"你想对导师说的话"}：提问、回应或提要求'];
  items.push('{"action":"plan","text":"你的要求"}：要求调整学习计划，比如跳过、放慢、换重点');
  if (direct) items.push('{"action":"continue"}：点「继续」按钮，让导师往下讲');
  return items.map((item) => `- ${item}`).join('\n');
}

/** 学生模型决定下一步动作；返回与脚本动作同形的对象，外加 note 与原始输出。 */
async function studentAct({ key, state, history, direct }) {
  const pending = (state.turns.at(-1)?.questions ?? []).filter((item) => item.state === 'pending').length;
  const system = STUDENT_RULES.replace('{profile}', PERSONAS[key].profile).replace('{actions}', actionList({ pending, direct }));
  const transcript = history.map((item, index) => `【第 ${index + 1} 轮】\n你：${item.student}\n\n导师：\n${item.tutor}`).join('\n\n');
  const model = createOpenAI({ baseURL: normalizeEndpoint(BASE_URL), apiKey: API_KEY }).chat(STUDENT_MODEL);
  let raw = '';
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const result = await generateText({
        model, system, maxRetries: 1, abortSignal: AbortSignal.timeout(90_000),
        messages: [{ role: 'user', content: `${transcript}\n\n现在轮到你。按要求输出 JSON。` }],
      });
      raw = result.text;
      const parsed = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
      const action = toAction(parsed, { pending, direct });
      if (action) return { action, note: String(parsed.note ?? ''), raw };
    } catch (error) {
      raw = raw || `错误：${safe(error.message)}`;
    }
  }
  // 两次都不可用：按“没想好”处理，不让评估中断
  return { action: pending > 0 ? { answers: [] } : '继续', note: '学生模型输出不可用，按默认动作处理', raw: safe(raw) };
}

/** 把学生模型的 JSON 变成脚本动作的形状；动作不合当前状态时就近改写，实在不行返回 null 重试。 */
function toAction(parsed, { pending, direct }) {
  const text = typeof parsed.text === 'string' ? parsed.text.trim() : '';
  switch (parsed.action) {
    case 'answer':
      if (!Array.isArray(parsed.answers)) return null;
      if (pending > 0) return { answers: parsed.answers };
      return parsed.answers.map((item) => item?.write).filter(Boolean).join('；') || null;
    case 'explain': return pending > 0 ? explain : null;
    case 'message': return text ? (pending > 0 ? { answers: Array(pending).fill({ write: text }) } : text) : null;
    case 'plan': return text ? { plan: text } : null;
    case 'continue': return direct ? goOn : null;
    default: return null;
  }
}

/** 学生这一步在对话记录里的样子（学生模型下一轮能看到自己做过什么）。 */
function describeAction(action, questions) {
  if (typeof action === 'string') return action;
  if (action.goOn) return '（点了「继续」）';
  if (action.explain) return '（点了「讲给我」）';
  if (action.plan) return `（要求调整计划）${action.plan}`;
  if (action.pick) return '（点选了最高档回答）';
  return (action.answers ?? []).map((item, index) => {
    if (item?.write) return `题 ${index + 1}：${item.write}`;
    if (item?.pick) return `题 ${index + 1}：（点选）${questions[index]?.options?.find((option) => option.level === item.pick)?.text ?? item.pick}`;
    return `题 ${index + 1}：（跳过）`;
  }).join('\n') || '（全部跳过）';
}

const selected = (process.env.PROBE_TOPICS || (SWITCH ? Object.keys(TOPICS) : DEFAULT_TOPICS).join(','))
  .split(',').map((item) => item.trim()).filter((item) => TOPICS[item]);
if (selected.length === 0) {
  console.log(`PROBE_TOPICS 无效，可选：${Object.keys(TOPICS).join(', ')}`);
  process.exit(1);
}

const EVENT_ACTION_TYPES = {
  'run-started': 'RUN_STARTED', 'text-delta': 'TEXT_DELTA', 'reasoning-delta': 'REASONING_DELTA',
  'tool-started': 'TOOL_STARTED', 'tool-input-started': 'TOOL_INPUT_STARTED', 'tool-input-delta': 'TOOL_INPUT_DELTA',
  'tool-completed': 'TOOL_COMPLETED', 'tool-failed': 'TOOL_FAILED',
};

/** 与 useChatSession 的 contextForRun 同构。 */
function contextForRun(state) {
  const text = state.turns.at(-1).userMessage.text;
  return [...buildModelContext(state.turns), { role: 'user', content: text }];
}

/** 把学生动作变成下一轮；返回 null 表示当前状态做不了这个动作。 */
function nextTurn(state, action, id) {
  const ids = { turnId: `t${id}`, runId: `r${id}`, mode: 'socratic' };
  const pending = (state.turns.at(-1)?.questions ?? []).filter((item) => item.state === 'pending');
  if (action.goOn) return reduceSession(state, { type: 'CONTINUE_TEACHING', ...ids });
  if (action.plan) return reduceSession(state, { type: 'REQUEST_PLAN_CHANGE', text: action.plan, ...ids });
  if (pending.length === 0) {
    const text = typeof action === 'string' ? action : action.explain ? '这一点我想不出来，直接讲给我' : '继续';
    return reduceSession(state, { type: 'SEND_MESSAGE', conversationId: 'eval', text, ...ids });
  }
  if (action.explain) return reduceSession(state, { type: 'EXPLAIN_QUESTION', questionId: pending[0].id, ...ids });
  if (action.answers) {
    let next = state;
    for (const [index, question] of pending.entries()) {
      const item = action.answers[index] ?? {};
      const option = item.pick ? (question.options ?? []).find((candidate) => candidate.level === item.pick) : null;
      const text = option?.text ?? (typeof item.write === 'string' ? item.write.trim() : '');
      next = text
        ? reduceSession(next, { type: 'SUBMIT_ANSWER', questionId: question.id, ...ids, answer: text, selectedLevel: option?.level })
        : reduceSession(next, { type: 'SKIP_QUESTION', questionId: question.id, ...ids });
    }
    return next;
  }
  let next = state;
  for (const question of pending) {
    const option = action.pick ? question.options.at(-1) : null;
    next = reduceSession(next, {
      type: 'SUBMIT_ANSWER', questionId: question.id, ...ids,
      answer: option ? option.text : typeof action === 'string' ? action : '不确定',
      selectedLevel: option?.level,
    });
  }
  return next;
}

async function run(state, runMode = mode) {
  const turn = state.turns.at(-1);
  const option = [];
  const started = Date.now();
  let next = state;
  const config = { endpoint: BASE_URL, apiKey: API_KEY, model: MODEL };
  const messages = contextForRun(state);
  const estimate = estimateContextTokens({ turns: state.turns.slice(0, -1), system: runMode.teaching, tools: contextToolDefinitions(mode), draft: turn.userMessage.text }).tokens;
  const result = await runTeachingAgent({
    conversationId: 'eval', turnId: turn.id, runId: turn.runId, mode: runMode, config, messages,
    studentTexts: collectStudentTexts(state.turns),
    optionConfig: { ...config, model: OPTION_MODEL }, optionSystemPrompt,
    onEvent: (event) => {
      const type = EVENT_ACTION_TYPES[event.type];
      if (type) next = reduceSession(next, { ...event, type });
    },
    onDebug: (record) => {
      if (record.kind === 'option' || String(record.id).startsWith('option:')) option.push(record);
    },
  });
  next = reduceSession(next, {
    type: 'RUN_FINISHED', runId: turn.runId, reason: result.reason, responseMessages: result.responseMessages,
    error: result.error ? safe(result.error.message) : null, errorKind: result.endedBy,
    contextUsage: result.contextUsage, usageModel: MODEL,
  });
  return { state: next, result, option, estimate, durationMs: Date.now() - started };
}

/** 正文字数：去掉代码块、块公式与表格行后的字符数（不含空白）。 */
const proseChars = (text) =>
  [...String(text ?? '').replace(/```[^]*?```/g, '').replace(/\$\$[^]*?\$\$/g, '').split('\n').filter((line) => !line.trim().startsWith('|')).join('').replace(/\s/g, '')].length;

/**
 * 三期功能：概念浮窗一次、小测一组（学生答错最后一题）、复盘一份。只用产品代码，结果供人工抽查。
 */
async function runPhase3(state) {
  const config = { endpoint: BASE_URL, apiKey: API_KEY, model: MODEL };
  const record = {};
  let next = state;
  const plan = projectLearningPlan(next.turns);
  const turn = next.turns.at(-1);
  if (!plan || !turn) return { record: { skipped: '没有计划' }, state: next };

  // 浮窗：问计划里下一个概念（没有就问当前概念）
  const index = plan.concepts.findIndex((item) => item.id === plan.currentConceptId);
  const concept = plan.concepts[index + 1] ?? plan.concepts[index] ?? plan.concepts[0];
  const anchor = { conceptId: concept.id };
  next = reduceSession(next, { type: 'ASIDE_STARTED', turnId: turn.id, asideId: 'eval-aside', runId: 'eval-aside-run', anchor, question: asideQuestion(anchor, concept.name), createdAt: Date.now() });
  let started = Date.now();
  const aside = await streamAside({ callId: 'eval-aside-run', config, system: skill('aside.md').trim(), messages: buildAsideRequest(next.turns, turn.id, 'eval-aside') });
  record.aside = { concept: concept.name, status: aside.status, detail: aside.detail ? safe(aside.detail) : undefined, prose: aside.text ? proseChars(aside.text) : null, asksBack: /[？?]\s*$/.test((aside.text ?? '').trim()), durationMs: Date.now() - started, text: aside.text ?? '' };

  // 小测：答错最后一题后交卷
  const quizSource = buildQuizSource(next.turns);
  if (quizSource) {
    started = Date.now();
    const quiz = await generateQuiz({ config, system: skill('quiz.md').trim(), material: buildQuizMaterial(quizSource), conceptIds: quizSource.concepts.map((item) => item.id), conventions: quizSource.plan.conventions });
    record.quiz = { status: quiz.status, detail: quiz.detail ? safe(quiz.detail) : undefined, count: quiz.questions?.length ?? 0, dropped: quiz.dropped ?? null, durationMs: Date.now() - started, questions: quiz.questions ?? [], rejected: quiz.rejected ?? [] };
    if (quiz.status === 'ok') {
      next = reduceSession(next, { type: 'QUIZ_CREATED', quizId: 'eval-quiz', createdAt: Date.now(), questions: quiz.questions });
      const answers = quiz.questions.map((question, at) => (at === quiz.questions.length - 1 ? (question.answerIndex + 1) % question.options.length : question.answerIndex));
      next = reduceSession(next, { type: 'QUIZ_SUBMITTED', quizId: 'eval-quiz', answers, submittedAt: Date.now() });
      record.quiz.results = next.quizzes?.[0]?.results ?? [];
    }
  } else {
    record.quiz = { status: 'skipped', count: 0 };
  }

  // 复盘
  const reviewSource = buildReviewSource(next.turns, next.quizzes);
  if (reviewSource) {
    started = Date.now();
    const review = await generateReview({ config, system: skill('review.md').trim(), source: reviewSource });
    const kept = review.review
      ? review.review.concepts.length + review.review.concepts.reduce((sum, item) => sum + item.figures.length + item.misconceptions.length, 0)
      : 0;
    const dropped = review.dropped ? Object.values(review.dropped).reduce((sum, value) => sum + value, 0) : 0;
    const textAll = JSON.stringify(review.review ?? {});
    record.review = {
      status: review.status,
      detail: review.detail ? safe(review.detail) : undefined,
      concepts: review.review?.concepts.length ?? 0,
      misconceptions: review.review?.concepts.reduce((sum, item) => sum + item.misconceptions.length, 0) ?? 0,
      dropped: review.dropped ?? null,
      droppedRatio: kept + dropped > 0 ? Number((dropped / (kept + dropped)).toFixed(2)) : 0,
      numberRefs: textAll.match(/作答\s*\d|[第题]\s*\d+\s*[题道]?|答案\s*\d/g)?.length ?? 0,
      thirdPerson: textAll.match(/学生|该生/g)?.length ?? 0,
      durationMs: Date.now() - started,
      content: review.review ?? null,
      answers: reviewSource.answers.map((answer) => ({ number: answer.number, kind: answer.kind, conceptId: answer.conceptId, question: answer.question, text: answer.text })),
    };
  } else {
    record.review = { status: 'skipped' };
  }
  console.log(`  三期：浮窗 ${record.aside.status}（正文 ${record.aside.prose ?? '-'} 字）；小测 ${record.quiz.status} ${record.quiz.count} 题（核对丢弃 ${record.quiz.dropped ?? '-'}）；复盘 ${record.review.status}（${record.review.concepts ?? 0} 个概念，误解 ${record.review.misconceptions ?? 0}，丢弃比例 ${record.review.droppedRatio ?? '-'}）`);
  return { record, state: next };
}

async function runTopic(key) {
  let state = createInitialState({ conversationId: 'eval', mode: 'socratic' });
  const turns = [];
  const reached = new Set();
  const history = [];
  const total = SCRIPTED ? TOPICS[key].length : MODEL_TURNS;
  for (let index = 0; index < total; index += 1) {
    const style = styleAt(index);
    state = reduceSession(state, { type: 'CHANGE_TEACHING_STYLE', teachingStyle: style });
    const pendingQuestions = (state.turns.at(-1)?.questions ?? []).filter((item) => item.state === 'pending');
    const decided = SCRIPTED || index === 0
      ? { action: SCRIPTED ? TOPICS[key][index] : PERSONAS[key].opening, note: null }
      : await studentAct({ key, state, history, direct: style === 'direct' });
    const { action } = decided;
    const advanced = nextTurn(state, action, `${key}${index}`);
    if (!advanced || advanced === state) {
      turns.push({ action, skipped: true });
      break;
    }
    const done = await run(advanced, getModeForStyle(modes, 'socratic', advanced.turns.at(-1).teachingStyle));
    state = done.state;
    const turn = state.turns.at(-1);
    const tools = turn.parts.filter((part) => part.type === 'tool');
    const plans = tools.filter((part) => part.toolName === 'update_learning_plan');
    history.push({ student: describeAction(action, pendingQuestions), tutor: tutorView(turn) });
    const plan = projectLearningPlan(state.turns);
    const before = turns.at(-1)?.plan;
    const beforeStatus = before?.concepts.find((item) => item.id === before.currentConceptId)?.status;
    turns.push({
      action,
      studentNote: decided.note,
      style: style ?? 'socratic',
      reason: done.result.reason,
      error: turn.error,
      steps: done.result.stepCount,
      durationMs: done.durationMs,
      estimate: done.estimate,
      usage: done.result.contextUsage,
      tools: tools.map((part) => ({ name: part.toolName, status: part.output?.status ?? part.status, notice: part.output?.notice, message: part.output?.message, refId: part.output?.refId })),
      planUpdates: plans.length,
      text: turn.parts.filter((part) => part.type === 'text').map((part) => part.text).join(''),
      questions: turn.questions.map((item) => ({ text: item.text, refs: item.refs ?? [], options: item.options, optionsStatus: item.optionsStatus })),
      answers: tools.filter((part) => part.toolName === 'ask_question').map((part) => part.input?.answer ?? null),
      context: tools.filter((part) => part.toolName === 'ask_question').map((part) => part.input?.context ?? null),
      optionErrors: done.option.filter((item) => item.errorCode).map((item) => safe(item.errorCode)),
      plan: projectLearningPlan(state.turns),
      // 粗略指标：正文提到计划里排在当前概念之后、此前从未成为当前概念的概念名
      laterMentions: (() => {
        const plan = projectLearningPlan(state.turns);
        if (!plan) return [];
        reached.add(plan.currentConceptId);
        const index = plan.concepts.findIndex((item) => item.id === plan.currentConceptId);
        const text = turn.parts.filter((part) => part.type === 'text').map((part) => part.text).join('');
        return plan.concepts.slice(index + 1).filter((item) => !reached.has(item.id) && text.includes(item.name)).map((item) => item.name);
      })(),
      prose: turn.parts.filter((part) => part.type === 'text').map((part) => part.text).join('')
        .replace(/```[^]*?```/g, '').replace(/\$\$[^]*?\$\$/g, '').split('\n').filter((line) => !line.trim().startsWith('|')).join('').length,
      advanced: action?.goOn ? (projectLearningPlan(state.turns)?.currentConceptId ?? null) !== (turns.at(-1)?.plan?.currentConceptId ?? null) : null,
      writeHint: turn.questions.filter((item) => item.text.includes('建议用自己的话写')).length,
      // 正文和题目里、链接地址以外出现的概念 id
      idLeaks: (() => {
        const visible = [turn.parts.filter((part) => part.type === 'text').map((part) => part.text).join(''), ...turn.questions.map((item) => item.text)]
          .join('\n').replace(/\]\(#[^)]*\)/g, ']');
        return (plan?.concepts ?? []).map((item) => item.id)
          .filter((id) => /[_\d]|^[a-z]+$/i.test(id) && new RegExp(`(^|[^A-Za-z0-9_])${id}($|[^A-Za-z0-9_])`).test(visible));
      })(),
      // 正文里的概念链接（浮窗入口）：链到的 id、不在本轮计划里的、同一轮重复的
      conceptLinks: (() => {
        const ids = [...turn.parts.filter((part) => part.type === 'text').map((part) => part.text).join('').matchAll(/\]\(#concept:([^)\s]*)\)/g)].map((match) => match[1]);
        const known = new Set((plan?.concepts ?? []).map((item) => item.id));
        return { ids, unknown: ids.filter((id) => !known.has(id)), repeated: ids.filter((id, index) => ids.indexOf(id) !== index) };
      })(),
      // 本轮开始时当前概念已是自称会或已验证，本轮结束仍停在它上面（null = 不适用）
      stayAfterClaim: ['claimed', 'verified'].includes(beforeStatus) ? plan?.currentConceptId === before.currentConceptId : null,
    });
    const last = turns.at(-1);
    console.log(`[${key}] 第 ${index + 1} 轮（${last.style}）：题=${last.questions.length} ${last.reason} 步数=${last.steps} ${(last.durationMs / 1000).toFixed(1)}s 工具=${last.tools.map((item) => `${item.name}:${item.status}`).join(',')}${last.error ? ` 错误=${last.error}` : ''}`);
    if (!['completed', 'awaiting_user'].includes(last.reason)) break;
  }

  // 回退兼容：旧代码没有计划工具，续聊时历史里仍有它的调用，端点能否接受
  let rollback = null;
  if (key === selected[0]) {
    const advanced = nextTurn(state, '继续', `${key}old`);
    if (advanced && advanced !== state) {
      const oldMode = { ...mode, toolNames: mode.toolNames.filter((name) => name !== 'update_learning_plan') };
      const { result } = await run(advanced, oldMode);
      rollback = { reason: result.reason, error: result.error ? safe(result.error.message) : null };
      console.log(`[${key}] 未注册计划工具续聊：${rollback.reason}${rollback.error ? ` ${rollback.error}` : ''}`);
    }
  }

  let phase3 = null;
  if (PHASE3) ({ record: phase3 } = await runPhase3(state));

  const references = projectReferences(state.turns);
  // 图的链接要能跳到；概念链接（三期 V1 起计划里的概念都可链，打开浮窗）另行统计
  const links = turns.flatMap((turn) => [...(turn.text ?? '').matchAll(/\]\(#ref:([^)\s]*)\)/g)].map((match) => match[1]));
  return { key, turns, rollback, links, brokenLinks: links.filter((ref) => !references.has(ref)), phase3 };
}

const topics = [];
for (const key of selected) topics.push(await runTopic(key));

const all = topics.flatMap((topic) => topic.turns).filter((turn) => !turn.skipped);
const ok = all.filter((turn) => ['completed', 'awaiting_user'].includes(turn.reason));
const rate = (list, test) => `${list.filter(test).length}/${list.length}`;
const tools = all.flatMap((turn) => turn.tools);
const plans = tools.filter((item) => item.name === 'update_learning_plan');
const questions = all.flatMap((turn) => turn.questions);
const withUsage = ok.filter((turn) => turn.usage?.inputTokens > 0 && turn.steps === 1);

const summary = {
  日期: new Date().toISOString(),
  主模型: MODEL,
  副模型: OPTION_MODEL,
  主题数: topics.length,
  轮次完成: rate(all, (turn) => ok.includes(turn)),
  首轮建立计划: rate(topics.map((topic) => topic.turns[0]), (turn) => Boolean(turn?.plan)),
  最大步数: Math.max(0, ...ok.map((turn) => turn.steps)),
  最长耗时秒: Math.max(0, ...all.map((turn) => turn.durationMs)) / 1000,
  工具被拒: rate(tools, (item) => item.status === 'rejected'),
  计划更新: plans.length,
  一轮多次更新: all.filter((turn) => turn.planUpdates > 1).length,
  证据被降级: plans.filter((item) => item.notice).length,
  最终已验证概念: topics.map((topic) => `${topic.key}:${(topic.turns.filter((turn) => turn.plan).at(-1)?.plan.concepts ?? []).filter((item) => item.status === 'verified').length}`).join(' '),
  候选答案可用: rate(questions, (item) => item.optionsStatus === 'ready'),
  漏写context: rate(all.flatMap((turn) => turn.context), (item) => !String(item ?? '').trim()),
  漏写参考答案: rate(all.flatMap((turn) => turn.answers), (item) => !String(item ?? '').trim()),
  '越界提及（每轮个数）': all.map((turn) => turn.laterMentions?.length ?? 0).join(' '),
  '手写提示（轮号:前一轮动作）': all.flatMap((turn, index) => (turn.writeHint ? [`${index + 1}:${JSON.stringify(turn.action)}`] : [])).join(' ') || '无',
  '直接教学正文字数（不含代码、公式、表格）': all.filter((turn) => turn.style === 'direct').map((turn) => turn.prose).join(' ') || '无',
  '继续后当前概念推进': all.filter((turn) => turn.advanced !== null).map((turn) => (turn.advanced ? '是' : '否')).join(' ') || '无',
  学生: SCRIPTED ? '脚本' : `模型（${STUDENT_MODEL}）`,
  '每个主题的当前概念停留轮数': topics.map((topic) => {
    const runs = [];
    for (const turn of topic.turns) {
      const id = turn.plan?.currentConceptId ?? '-';
      if (runs.at(-1)?.id === id) runs.at(-1).count += 1; else runs.push({ id, count: 1 });
    }
    return `${topic.key}:${runs.map((item) => item.count).join('-')}`;
  }).join(' '),
  '正文或题目写出概念 id（轮数）': `${all.filter((turn) => turn.idLeaks?.length).length}/${all.length} ${all.flatMap((turn) => turn.idLeaks ?? []).join(',')}`,
  '自称会或已验证后仍停留': rate(all.filter((turn) => turn.stayAfterClaim != null), (turn) => turn.stayAfterClaim),
  '直接教学每轮题数': all.filter((turn) => turn.style === 'direct').map((turn) => turn.questions.length).join(' ') || '无',
  '追问每轮题数': all.filter((turn) => turn.style !== 'direct').map((turn) => turn.questions.length).join(' ') || '无',
  图: tools.filter((item) => item.refId).length,
  题目带引用: rate(questions, (item) => item.refs.length > 0),
  '长题干（≥80 字）带引用': rate(questions.filter((item) => [...item.text].length >= 80), (item) => item.refs.length > 0),
  正文图引用: `${topics.reduce((sum, topic) => sum + topic.links.length, 0)}（失效 ${topics.reduce((sum, topic) => sum + topic.brokenLinks.length, 0)}）`,
  '正文概念链接（每轮个数）': all.map((turn) => turn.conceptLinks?.ids.length ?? 0).join(' '),
  '概念链接计划外/同轮重复': `${all.reduce((sum, turn) => sum + (turn.conceptLinks?.unknown.length ?? 0), 0)}/${all.reduce((sum, turn) => sum + (turn.conceptLinks?.repeated.length ?? 0), 0)}`,
  '占用估算/接口用量（仅单步轮）': withUsage.map((turn) => `${turn.estimate}/${turn.usage.inputTokens}`).join(' ') || '无',
  未注册工具续聊: topics[0]?.rollback ?? '未跑',
  ...(PHASE3
    ? {
        '浮窗（状态/正文字数/反问）': topics.map((topic) => `${topic.key}:${topic.phase3?.aside?.status ?? '-'}/${topic.phase3?.aside?.prose ?? '-'}/${topic.phase3?.aside?.asksBack ? '是' : '否'}`).join(' '),
        '小测（状态/题数/核对丢弃）': topics.map((topic) => `${topic.key}:${topic.phase3?.quiz?.status ?? '-'}/${topic.phase3?.quiz?.count ?? 0}/${topic.phase3?.quiz?.dropped ?? '-'}`).join(' '),
        '复盘（状态/概念/误解/丢弃比例/编号/第三人称）': topics.map((topic) => {
          const review = topic.phase3?.review ?? {};
          return `${topic.key}:${review.status ?? '-'}/${review.concepts ?? 0}/${review.misconceptions ?? 0}/${review.droppedRatio ?? '-'}/${review.numberRefs ?? '-'}/${review.thirdPerson ?? '-'}`;
        }).join(' '),
      }
    : {}),
};
console.log(JSON.stringify(summary, null, 2));
writeFileSync(new URL('./eval-teaching.output.json', import.meta.url), JSON.stringify({ summary, topics }, null, 2).split(API_KEY).join('***').split(BASE_URL).join('<endpoint>'));
process.exit(ok.length > 0 ? 0 : 1);
