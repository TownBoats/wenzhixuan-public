/**
 * 复盘探针（三期 V3）：用产品代码在真实端点上跑三轮追问教学（第一题用一条带典型误解的手写回答，
 * 其余点选候选答案或写“不确定”），再生成复盘，看结论是否准确、误解转述是否有据。
 *
 * 用法（三个变量缺一即退出，凭据只从环境变量读）：
 *   PROBE_BASE_URL / PROBE_API_KEY / PROBE_MODEL
 *   node scripts/probe-review.mjs
 * 可选：PROBE_OPTION_MODEL 副模型名（默认同主模型）；PROBE_TOPICS 逗号分隔的主题键（closure,bayes,tcp）；
 *   PROBE_TURNS 主线轮数（默认 3）。
 *
 * 结果写入 scripts/probe-review.output.json（已被 Git 忽略，不含端点与密钥），供人工判断。
 * 程序只统计结构指标：概念数、误解条数与来源、清洗丢弃数（概念、图、编号、照抄）、误解是否指向那条误解回答、
 * 文字里写出编号（学生看不到）或用第三人称的次数。
 * 退出码：0 = 跑完；1 = 配置缺失或全部生成失败。
 */
import { readFileSync, writeFileSync } from 'node:fs';

import { composeTeaching, createModes, getModeForStyle } from '../src/agent/modes.js';
import { runTeachingAgent } from '../src/agent/runTeachingAgent.js';
import { buildReviewMaterial, generateReview } from '../src/agent/services/generateReview.js';
import {
  buildModelContext,
  buildReviewSource,
  collectStudentTexts,
  createInitialState,
  reduceSession,
} from '../src/utils/conversationState.js';

const BASE_URL = (process.env.PROBE_BASE_URL || '').trim();
const API_KEY = (process.env.PROBE_API_KEY || '').trim();
const MODEL = (process.env.PROBE_MODEL || '').trim();
const OPTION_MODEL = (process.env.PROBE_OPTION_MODEL || MODEL).trim();
const TURNS = Math.max(1, Number(process.env.PROBE_TURNS) || 3);
if (!BASE_URL || !API_KEY || !MODEL) {
  console.error('缺少环境变量。需要 PROBE_BASE_URL / PROBE_API_KEY / PROBE_MODEL 三个都设置。');
  process.exit(1);
}

// SDK 默认会打印原始错误（可能含端点与密钥）；这里只输出脱敏后的结果
console.error = () => {};
const safe = (text) => String(text ?? '').split(API_KEY).join('***').split(BASE_URL).join('<endpoint>');

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const skill = (name) => read(`../src/agent/skills/${name}`);
const modes = createModes({
  normal: skill('normal.md'),
  socratic: composeTeaching(skill('teaching-base.md'), skill('socratic.md')),
  direct: composeTeaching(skill('teaching-base.md'), skill('direct.md')),
});
const reviewPrompt = skill('review.md').trim();
const optionSystemPrompt = JSON.parse(read('../src/locales/zh/translation.json')).SystemPrompts.optionAiMode;
const config = { endpoint: BASE_URL, apiKey: API_KEY, model: MODEL };

/** 开场白与一条带典型误解的手写回答（用在第一道题上）。 */
const TOPICS = {
  closure: {
    opening: '教我 JavaScript 的闭包，我会写基本的函数。',
    wrong: '我觉得外层函数执行完以后，它里面声明的变量就被回收了，所以之后再调用内部函数读那个变量应该会报错或者是 undefined。',
  },
  bayes: {
    opening: '教我贝叶斯公式，用疾病检测的例子。',
    wrong: '检测的准确率是 99%，那检测结果是阳性的人，就有 99% 的概率真的得了病吧。',
  },
  tcp: {
    opening: '教我 TCP 三次握手，我知道 IP 地址是什么。',
    wrong: '我觉得两次握手就够了：客户端发一个 SYN，服务器回一个 ACK，双方就都知道对方在线了。',
  },
};

const EVENT_ACTION_TYPES = {
  'run-started': 'RUN_STARTED',
  'text-delta': 'TEXT_DELTA',
  'reasoning-delta': 'REASONING_DELTA',
  'tool-input-started': 'TOOL_INPUT_STARTED',
  'tool-input-delta': 'TOOL_INPUT_DELTA',
  'tool-started': 'TOOL_STARTED',
  'tool-completed': 'TOOL_COMPLETED',
  'tool-failed': 'TOOL_FAILED',
};

let sequence = 0;
const nextId = (prefix) => `${prefix}-${(sequence += 1)}`;

/** 跑当前最后一轮（已由 reducer 建好、状态为 streaming）。 */
async function runLatest(state) {
  let next = state;
  const turn = next.turns.at(-1);
  const messages = [...buildModelContext(next.turns), { role: 'user', content: turn.userMessage.text }];
  const result = await runTeachingAgent({
    conversationId: 'probe', turnId: turn.id, runId: turn.runId, mode: getModeForStyle(modes, 'socratic', undefined), config, messages,
    studentTexts: collectStudentTexts(next.turns),
    optionConfig: { ...config, model: OPTION_MODEL }, optionSystemPrompt,
    onEvent: (event) => {
      const type = EVENT_ACTION_TYPES[event.type];
      if (type) next = reduceSession(next, { ...event, type });
    },
  });
  next = reduceSession(next, {
    type: 'RUN_FINISHED', runId: turn.runId, reason: result.reason, responseMessages: result.responseMessages,
    error: result.error ? safe(result.error.message) : null, errorKind: result.endedBy,
  });
  return { state: next, reason: result.reason };
}

/** 回答最后一轮的所有待答题：第一题（全程第一次）用误解回答，其余点选或写“不确定”。 */
function answerAll(state, wrong, used) {
  let next = state;
  const turn = next.turns.at(-1);
  const pending = turn.questions.filter((question) => question.state === 'pending');
  pending.forEach((question, index) => {
    const ids = index === pending.length - 1 ? { turnId: nextId('turn'), runId: nextId('run'), mode: 'socratic' } : {};
    if (!used.wrong) {
      used.wrong = true;
      next = reduceSession(next, { type: 'SUBMIT_ANSWER', questionId: question.id, answer: wrong, ...ids });
      return;
    }
    const option = (question.options ?? []).find((item) => item.level === 'basic') ?? question.options?.[0];
    next = option
      ? reduceSession(next, { type: 'SUBMIT_ANSWER', questionId: question.id, answer: option.text ?? option.answer ?? '不确定', selectedLevel: option.level, ...ids })
      : reduceSession(next, { type: 'SUBMIT_ANSWER', questionId: question.id, answer: '不太确定，可能和刚才讲的有关。', ...ids });
  });
  return next;
}

const topics = [];
const picked = (process.env.PROBE_TOPICS || '').split(',').map((item) => item.trim()).filter(Boolean);
for (const [key, topic] of Object.entries(TOPICS).filter(([name]) => picked.length === 0 || picked.includes(name))) {
  let state = createInitialState({ conversationId: 'probe', mode: 'socratic' });
  state = reduceSession(state, { type: 'SEND_MESSAGE', conversationId: 'probe', turnId: nextId('turn'), runId: nextId('run'), mode: 'socratic', text: topic.opening });
  const reasons = [];
  const used = { wrong: false };
  for (let i = 0; i < TURNS; i += 1) {
    const ran = await runLatest(state);
    state = ran.state;
    reasons.push(ran.reason);
    if (i === TURNS - 1 || ran.reason !== 'awaiting_user') break;
    const answered = answerAll(state, topic.wrong, used);
    if (answered.turns.length === state.turns.length) break;
    state = answered;
  }

  const source = buildReviewSource(state.turns);
  const record = { key, mainReasons: reasons, taught: source?.concepts.map((item) => item.name) ?? [], answers: source?.answers.length ?? 0 };
  console.log(`\n[${key}] 主线 ${reasons.join('/')}，讲过 ${record.taught.length} 个概念，学生作答 ${record.answers} 条`);
  if (!source) {
    topics.push(record);
    continue;
  }
  const wrongNumber = source.answers.find((answer) => answer.text === topic.wrong)?.number ?? null;
  const started = Date.now();
  const result = await generateReview({ config, system: reviewPrompt, source });
  const review = result.review;
  const misconceptions = review?.concepts.flatMap((concept) => concept.misconceptions.map((item) => ({ conceptId: concept.conceptId, ...item }))) ?? [];
  record.review = {
    status: result.status,
    detail: result.detail ? safe(result.detail) : undefined,
    durationMs: Date.now() - started,
    materialChars: [...buildReviewMaterial(source)].length,
    concepts: review?.concepts.length ?? 0,
    misconceptions: misconceptions.length,
    // 那条误解回答的来源有没有被某条误解引用
    citesWrongAnswer: wrongNumber
      ? misconceptions.some((item) => item.sources.some((src) => {
        const answer = source.answers.find((entry) => entry.number === wrongNumber);
        return src.turnId === answer.source.turnId && src.questionId === answer.source.questionId;
      }))
      : null,
    dropped: result.dropped ?? null,
    figures: review?.concepts.reduce((sum, concept) => sum + concept.figures.length, 0) ?? 0,
    openPoints: review?.concepts.reduce((sum, concept) => sum + concept.openPoints.length, 0) ?? 0,
    // 文字里写出了学生看不到的编号，或用第三人称称呼学生
    numberRefs: review ? JSON.stringify(review).match(/作答\s*\d|[第题]\s*\d+\s*[题道]?|答案\s*\d/g)?.length ?? 0 : 0,
    thirdPerson: review ? JSON.stringify(review).match(/学生|该生/g)?.length ?? 0 : 0,
    content: review ?? null,
  };
  record.wrongAnswer = topic.wrong;
  record.answerList = source.answers.map((answer) => ({ number: answer.number, kind: answer.kind, conceptId: answer.conceptId, question: answer.question, text: answer.text }));
  console.log(`  复盘 ${result.status}${result.detail ? ` ${safe(result.detail)}` : ''}，${record.review.concepts} 个概念，误解 ${record.review.misconceptions} 条（引用了误解回答：${record.review.citesWrongAnswer ? '是' : '否'}），丢弃 ${JSON.stringify(record.review.dropped)}，${(record.review.durationMs / 1000).toFixed(1)} 秒`);
  topics.push(record);
}

const reviews = topics.map((topic) => topic.review).filter(Boolean);
const ok = reviews.filter((review) => review.status === 'ok');
const summary = {
  date: new Date().toISOString(),
  model: MODEL,
  reviews: `${ok.length}/${reviews.length}`,
  concepts: ok.map((review) => review.concepts).join(' '),
  misconceptions: ok.map((review) => review.misconceptions).join(' '),
  citesWrongAnswer: ok.map((review) => (review.citesWrongAnswer ? '是' : '否')).join(' '),
  dropped: ok.map((review) => JSON.stringify(review.dropped)).join(' '),
  numberRefs: ok.map((review) => review.numberRefs).join(' '),
  thirdPerson: ok.map((review) => review.thirdPerson).join(' '),
  seconds: ok.map((review) => (review.durationMs / 1000).toFixed(1)).join(' '),
};
console.log('\n', summary);
writeFileSync(new URL('./probe-review.output.json', import.meta.url), safe(JSON.stringify({ summary, topics }, null, 2)));
process.exit(ok.length === 0 ? 1 : 0);
