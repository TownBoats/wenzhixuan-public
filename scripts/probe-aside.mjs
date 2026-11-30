/**
 * 概念浮窗探针（三期 V1）：用产品代码在真实端点上先跑一轮直接教学，再从这一轮问两次浮窗——
 * 一次问计划里的概念，一次问选中的一段讲解。看是否只讲所问、篇幅是否适中。
 *
 * 用法（三个变量缺一即退出，凭据只从环境变量读）：
 *   PROBE_BASE_URL / PROBE_API_KEY / PROBE_MODEL
 *   node scripts/probe-aside.mjs
 * 可选：PROBE_OPTION_MODEL 副模型名（默认同主模型）；PROBE_TOPICS 逗号分隔的主题键（closure,bayes,tcp）。
 * 主线这一轮没有正文（只出题）时，只问概念，不问片段。
 *
 * 结果写入 scripts/probe-aside.output.json（已被 Git 忽略，不含端点与密钥），供人工评判。
 * 程序只统计结构指标：字数、是否反问、是否写出概念 id 或引用链接、提到计划里其他概念的次数；
 * 以及主线讲解里的概念链接（浮窗入口）：个数、计划外的、同一轮重复的。
 * 退出码：0 = 跑完；1 = 配置缺失或全部浮窗调用失败。
 */
import { readFileSync, writeFileSync } from 'node:fs';

import { composeTeaching, createModes, getModeForStyle } from '../src/agent/modes.js';
import { runTeachingAgent } from '../src/agent/runTeachingAgent.js';
import { streamAside } from '../src/agent/services/sideCall.js';
import { stripReferenceLinks } from '../src/agent/services/conceptAside.js';
import {
  asideQuestion,
  buildAsideRequest,
  buildModelContext,
  collectStudentTexts,
  createInitialState,
  projectLearningPlan,
  reduceSession,
  turnLectureText,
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
const asidePrompt = skill('aside.md').trim();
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

async function mainTurn(text) {
  let state = createInitialState({ conversationId: 'probe', mode: 'socratic', teachingStyle: 'direct' });
  const turnId = nextId('turn');
  const runId = nextId('run');
  state = reduceSession(state, { type: 'SEND_MESSAGE', conversationId: 'probe', turnId, runId, mode: 'socratic', text });
  const messages = [...buildModelContext(state.turns), { role: 'user', content: text }];
  const result = await runTeachingAgent({
    conversationId: 'probe', turnId, runId, mode: getModeForStyle(modes, 'socratic', 'direct'), config, messages,
    studentTexts: collectStudentTexts(state.turns),
    optionConfig: { ...config, model: OPTION_MODEL }, optionSystemPrompt,
    onEvent: (event) => {
      const type = EVENT_ACTION_TYPES[event.type];
      if (type) state = reduceSession(state, { ...event, type });
    },
  });
  state = reduceSession(state, {
    type: 'RUN_FINISHED', runId, reason: result.reason, responseMessages: result.responseMessages,
    error: result.error ? safe(result.error.message) : null, errorKind: result.endedBy,
  });
  return { state, turnId, reason: result.reason };
}

/** 讲解里第一句完整的话（≥ 12 字），作为「选中的片段」。 */
function firstSentence(text) {
  const plain = stripReferenceLinks(text).replace(/[#*`>$_]/g, '').replace(/\s+/g, ' ');
  return plain.split(/(?<=[。！？])/).map((item) => item.trim()).find((item) => [...item].length >= 12)?.slice(0, 80) ?? plain.slice(0, 40);
}

async function ask(state, turnId, anchor, name) {
  const asideId = nextId('aside');
  const runId = nextId('call');
  let next = reduceSession(state, { type: 'ASIDE_STARTED', turnId, asideId, runId, anchor, question: asideQuestion(anchor, name), createdAt: Date.now() });
  const messages = buildAsideRequest(next.turns, turnId, asideId);
  const started = Date.now();
  const result = await streamAside({ callId: runId, config, system: asidePrompt, messages });
  next = reduceSession(next, { type: 'ASIDE_FINISHED', turnId, asideId, runId, reason: result.status === 'ok' ? 'completed' : result.status, text: result.text, detail: result.detail });
  return { next, result, messages, durationMs: Date.now() - started, question: asideQuestion(anchor, name) };
}

function measure(text, plan, askedName) {
  const others = (plan?.concepts ?? []).map((item) => item.name).filter((name) => name && name !== askedName);
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean);
  return {
    chars: [...text.replace(/\s/g, '')].length,
    asksBack: /[？?]\s*$/.test(lines.at(-1) ?? ''),
    // 带连字符或下划线的 id 才可能被认出来；纯英文单词的 id 与正文重合属正常
    conceptIdLeak: /#(concept|ref):/.test(text) || (plan?.concepts ?? []).some((item) => /[_-]/.test(item.id) && text.includes(item.id)),
    otherConcepts: others.filter((name) => text.includes(name)),
  };
}

/** 主线讲解里的概念链接：链到的 id、不在计划里的、同一轮重复的。 */
function lectureLinks(text, plan) {
  const ids = [...text.matchAll(/\]\(#concept:([^)\s]*)\)/g)].map((match) => match[1]);
  const known = new Set((plan?.concepts ?? []).map((item) => item.id));
  return { ids, unknown: ids.filter((id) => !known.has(id)), repeated: ids.filter((id, index) => ids.indexOf(id) !== index) };
}

const topics = [];
const picked = (process.env.PROBE_TOPICS || '').split(',').map((item) => item.trim()).filter(Boolean);
for (const [key, opening] of Object.entries(TOPICS).filter(([name]) => picked.length === 0 || picked.includes(name))) {
  const started = Date.now();
  const { state, turnId, reason } = await mainTurn(opening);
  const plan = projectLearningPlan(state.turns);
  const lecture = turnLectureText(state.turns.at(-1));
  const links = lectureLinks(lecture, plan);
  const record = { key, mainReason: reason, mainMs: Date.now() - started, plan, lecture, links, asides: [] };
  console.log(`\n[${key}] 主线 ${reason}，计划 ${plan ? plan.concepts.length : 0} 个概念，讲解 ${[...lecture].length} 字，概念链接 ${links.ids.length} 个（计划外 ${links.unknown.length}，重复 ${links.repeated.length}）`);
  if (!plan) {
    topics.push(record);
    continue;
  }
  const concept = plan.concepts.find((item) => item.id !== plan.currentConceptId) ?? plan.concepts[0];
  const asks = [
    { anchor: { conceptId: concept.id }, name: concept.name, kind: 'concept' },
    ...(lecture ? [{ anchor: { quote: firstSentence(lecture) }, name: '', kind: 'quote' }] : []),
  ];
  let current = state;
  for (const item of asks) {
    const { next, result, messages, durationMs, question } = await ask(current, turnId, item.anchor, item.name);
    current = next;
    const text = result.text ?? '';
    const metrics = text ? measure(text, plan, item.name) : null;
    record.asides.push({ kind: item.kind, question, status: result.status, detail: result.detail, durationMs, requestChars: [...messages.map((m) => m.content).join('')].length, metrics, text });
    console.log(`  ${item.kind}「${item.name || item.anchor.quote}」→ ${result.status}${result.detail ? ` ${result.detail}` : ''}，${metrics ? `${metrics.chars} 字，反问 ${metrics.asksBack ? '是' : '否'}，id ${metrics.conceptIdLeak ? '有' : '无'}，提到其他概念 ${metrics.otherConcepts.length} 个` : ''}，${(durationMs / 1000).toFixed(1)} 秒`);
  }
  // 浮窗内容不进主线上下文
  record.contextClean = record.asides.every((item) => !item.text || !JSON.stringify(buildModelContext(current.turns)).includes(item.text.slice(0, 40)));
  topics.push(record);
}

const all = topics.flatMap((topic) => topic.asides);
const ok = all.filter((item) => item.status === 'ok');
const summary = {
  date: new Date().toISOString(),
  model: MODEL,
  asides: `${ok.length}/${all.length}`,
  charsRange: ok.length ? [Math.min(...ok.map((item) => item.metrics.chars)), Math.max(...ok.map((item) => item.metrics.chars))] : null,
  asksBack: ok.filter((item) => item.metrics.asksBack).length,
  conceptIdLeak: ok.filter((item) => item.metrics.conceptIdLeak).length,
  mentionsOtherConcepts: ok.filter((item) => item.metrics.otherConcepts.length > 0).length,
  contextClean: topics.every((topic) => topic.contextClean !== false),
  lectureConceptLinks: topics.map((topic) => `${topic.key}:${topic.links.ids.length}`).join(' '),
  lectureLinksUnknown: topics.reduce((sum, topic) => sum + topic.links.unknown.length, 0),
  lectureLinksRepeated: topics.reduce((sum, topic) => sum + topic.links.repeated.length, 0),
};
console.log('\n', summary);
writeFileSync(new URL('./probe-aside.output.json', import.meta.url), safe(JSON.stringify({ summary, topics }, null, 2)));
process.exit(ok.length === 0 ? 1 : 0);
