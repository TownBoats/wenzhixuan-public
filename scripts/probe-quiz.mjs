/**
 * 小测出题探针（三期 V2）：用产品代码在真实端点上先跑两轮直接教学（开场 + 继续），
 * 再按讲过的概念出一组小测，看题目是否切题、答案是否正确、解析是否可用。
 *
 * 用法（三个变量缺一即退出，凭据只从环境变量读）：
 *   PROBE_BASE_URL / PROBE_API_KEY / PROBE_MODEL
 *   node scripts/probe-quiz.mjs
 * 可选：PROBE_OPTION_MODEL 副模型名（默认同主模型）；PROBE_TOPICS 逗号分隔的主题键（closure,bayes,tcp）。
 *
 * 结果写入 scripts/probe-quiz.output.json（已被 Git 忽略，不含端点与密钥），供人工判断答案对错。
 * 出题后有一步独立核对（看不到正确项再解一遍），对不上的题丢弃；记下丢弃数。
 * 程序只统计结构指标：题数、每个概念的题数、解析是否用字母或序号指代选项、题干是否写出概念 id、
 * 模型原始的正确项位置分布（打乱前）。
 * 退出码：0 = 跑完；1 = 配置缺失或全部出题失败。
 */
import { readFileSync, writeFileSync } from 'node:fs';

import { composeTeaching, createModes, getModeForStyle } from '../src/agent/modes.js';
import { runTeachingAgent } from '../src/agent/runTeachingAgent.js';
import { buildQuizMaterial, generateQuiz } from '../src/agent/services/generateQuiz.js';
import {
  buildModelContext,
  buildQuizSource,
  collectStudentTexts,
  createInitialState,
  reduceSession,
} from '../src/utils/conversationState.js';

const BASE_URL = (process.env.PROBE_BASE_URL || '').trim();
const API_KEY = (process.env.PROBE_API_KEY || '').trim();
const MODEL = (process.env.PROBE_MODEL || '').trim();
const OPTION_MODEL = (process.env.PROBE_OPTION_MODEL || MODEL).trim();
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
const quizPrompt = skill('quiz.md').trim();
const optionSystemPrompt = JSON.parse(read('../src/locales/zh/translation.json')).SystemPrompts.optionAiMode;
const config = { endpoint: BASE_URL, apiKey: API_KEY, model: MODEL };

const TOPICS = {
  closure: '教我 JavaScript 的闭包，我会写基本的函数。',
  bayes: '教我贝叶斯公式，用疾病检测的例子。',
  tcp: '教我 TCP 三次握手，我知道 IP 地址是什么。',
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

/** 跑一轮：`action` 是开新一轮的 reducer 动作（SEND_MESSAGE 或 CONTINUE_TEACHING）。 */
async function runTurn(state, action) {
  const turnId = nextId('turn');
  const runId = nextId('run');
  let next = reduceSession(state, { ...action, conversationId: 'probe', turnId, runId, mode: 'socratic' });
  if (next === state) return { state, reason: 'not_started' };
  const turn = next.turns.at(-1);
  const messages = [...buildModelContext(next.turns), { role: 'user', content: turn.userMessage.text }];
  const result = await runTeachingAgent({
    conversationId: 'probe', turnId, runId, mode: getModeForStyle(modes, 'socratic', 'direct'), config, messages,
    studentTexts: collectStudentTexts(next.turns),
    optionConfig: { ...config, model: OPTION_MODEL }, optionSystemPrompt,
    onEvent: (event) => {
      const type = EVENT_ACTION_TYPES[event.type];
      if (type) next = reduceSession(next, { ...event, type });
    },
  });
  next = reduceSession(next, {
    type: 'RUN_FINISHED', runId, reason: result.reason, responseMessages: result.responseMessages,
    error: result.error ? safe(result.error.message) : null, errorKind: result.endedBy,
  });
  return { state: next, reason: result.reason };
}

/** 解析里用字母或序号指代选项（选项会被打乱，这样写会指错）。 */
const LETTER_REF = /(?:选|答案是|正确(?:答案|选项)?(?:是|为)?)\s*[A-D](?![a-z])|[A-D]\s*(?:项|选项)|第\s*[一二三四1-4]\s*(?:个|项)/;

const topics = [];
const picked = (process.env.PROBE_TOPICS || '').split(',').map((item) => item.trim()).filter(Boolean);
for (const [key, opening] of Object.entries(TOPICS).filter(([name]) => picked.length === 0 || picked.includes(name))) {
  let state = createInitialState({ conversationId: 'probe', mode: 'socratic', teachingStyle: 'direct' });
  const first = await runTurn(state, { type: 'SEND_MESSAGE', text: opening });
  const second = await runTurn(first.state, { type: 'CONTINUE_TEACHING' });
  state = second.state;
  const source = buildQuizSource(state.turns);
  const record = { key, mainReasons: [first.reason, second.reason], taught: source?.concepts.map((item) => item.name) ?? [] };
  console.log(`\n[${key}] 主线 ${record.mainReasons.join('/')}，讲过 ${record.taught.length} 个概念：${record.taught.join('、')}`);
  if (!source) {
    topics.push(record);
    continue;
  }

  const material = buildQuizMaterial(source);
  const conceptIds = source.concepts.map((item) => item.id);
  // 记下模型原始的正确项位置（打乱前）：用不打乱的 random（每次取 0.999 → 不换位）
  let raw = null;
  const started = Date.now();
  const result = await generateQuiz({
    config, system: quizPrompt, material, conceptIds, conventions: source.plan.conventions,
    random: () => 0.999999,
  });
  if (result.status === 'ok') raw = result.questions;
  const questions = raw ?? [];
  const perConcept = {};
  for (const item of questions) perConcept[item.conceptId] = (perConcept[item.conceptId] ?? 0) + 1;
  record.quiz = {
    status: result.status,
    detail: result.detail ? safe(result.detail) : undefined,
    durationMs: Date.now() - started,
    materialChars: [...material].length,
    count: questions.length,
    dropped: result.dropped ?? null,
    perConcept,
    singleQuestionConcepts: Object.values(perConcept).filter((count) => count === 1).length,
    answerPositions: questions.map((item) => item.answerIndex),
    letterRefs: questions.filter((item) => LETTER_REF.test(item.explanation)).map((item) => item.id),
    idLeaks: questions.filter((item) => conceptIds.some((id) => /[_-]/.test(id) && `${item.text}${item.options.join('')}${item.explanation}`.includes(id))).map((item) => item.id),
    questions,
  };
  console.log(`  出题 ${result.status}${result.detail ? ` ${safe(result.detail)}` : ''}，${questions.length} 题（核对丢弃 ${result.dropped ?? "-"}），各概念 ${JSON.stringify(perConcept)}，正确项位置 ${record.quiz.answerPositions.join('')}，字母指代 ${record.quiz.letterRefs.length}，${(record.quiz.durationMs / 1000).toFixed(1)} 秒`);
  topics.push(record);
}

const quizzes = topics.map((topic) => topic.quiz).filter(Boolean);
const ok = quizzes.filter((quiz) => quiz.status === 'ok');
const summary = {
  date: new Date().toISOString(),
  model: MODEL,
  quizzes: `${ok.length}/${quizzes.length}`,
  questions: ok.map((quiz) => quiz.count).join(' '),
  dropped: quizzes.map((quiz) => quiz.dropped ?? '-').join(' '),
  singleQuestionConcepts: ok.reduce((sum, quiz) => sum + quiz.singleQuestionConcepts, 0),
  answerPositions: ok.map((quiz) => quiz.answerPositions.join('')).join(' '),
  letterRefs: ok.reduce((sum, quiz) => sum + quiz.letterRefs.length, 0),
  idLeaks: ok.reduce((sum, quiz) => sum + quiz.idLeaks.length, 0),
  seconds: ok.map((quiz) => (quiz.durationMs / 1000).toFixed(1)).join(' '),
};
console.log('\n', summary);
writeFileSync(new URL('./probe-quiz.output.json', import.meta.url), safe(JSON.stringify({ summary, topics }, null, 2)));
process.exit(ok.length === 0 ? 1 : 0);
