/**
 * 小测（V2）：题目清洗、判分与 E5 状态规则、计划工具照收小测证据、出题服务、
 * reducer（出题、交卷、叠加、结论句、交给导师）、存储白名单与 TXT、保存签名，以及 hook。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';

import {
  applyQuizResults,
  gradeQuiz,
  normalizeQuizQuestions,
  QUIZ_KEEP,
  quizEvidenceText,
  shuffleOptions,
} from '../../agent/quiz.js';
import { mergePlan } from '../../agent/learningPlan.js';
import { createUpdateLearningPlanTool } from '../../agent/tools/updateLearningPlan.js';
import { buildQuizMaterial, generateQuiz } from '../../agent/services/generateQuiz.js';
import {
  buildModelContext,
  buildQuizSource,
  collectStudentTexts,
  createInitialState,
  projectLearningPlan,
  projectQuizEvidence,
  quizQuestionText,
  reduceSession,
} from '../conversationState.js';
import { sanitizeConversation } from '../historyStore.js';
import { formatConversationText } from '../conversationText.js';
import { buildSaveSignature } from '../../pages/AgentChatPage/useConversationHistory.js';
import { composeTeaching, createModes } from '../../agent/modes.js';
import { useChatSession } from '../../hooks/useChatSession.js';

// ────────────────────────────── 夹具 ──────────────────────────────

const PLAN = {
  goal: '理解闭包',
  conventions: ['用 JavaScript 举例'],
  concepts: [
    { id: 'scope', name: '作用域', status: 'unknown', requires: [] },
    { id: 'closure', name: '闭包', status: 'claimed', requires: ['scope'] },
    { id: 'counter', name: '计数器', status: 'unknown', requires: ['closure'] },
  ],
  currentConceptId: 'scope',
  nextStep: '',
};

const planResult = (plan, id = 'p') => [
  { role: 'assistant', content: [{ type: 'tool-call', toolCallId: id, toolName: 'update_learning_plan', input: {} }] },
  { role: 'tool', content: [{ type: 'tool-result', toolCallId: id, toolName: 'update_learning_plan', output: { type: 'json', value: { status: 'ready', plan } } }] },
];

const completedTurn = (id, { plan, text = `第 ${id} 轮讲解`, status = 'completed' } = {}) => ({
  id,
  runId: `run-${id}`,
  modeSnapshot: 'socratic',
  status,
  userMessage: { text: `问题 ${id}`, source: 'input' },
  modelMessages: [...(plan ? planResult(plan, `p-${id}`) : []), { role: 'assistant', content: [{ type: 'text', text }] }],
  parts: [
    ...(plan ? [{ type: 'tool', toolCallId: `p-${id}`, toolName: 'update_learning_plan', runId: `run-${id}`, status: 'completed', output: { status: 'ready', plan } }] : []),
    { type: 'text', partId: '0', runId: `run-${id}`, text },
  ],
  questions: [],
  error: null,
  errorKind: null,
  contextUsage: null,
  usageModel: null,
});

const question = (conceptId, answerIndex = 0, text = `${conceptId} 的题`) => ({
  conceptId,
  question: text,
  options: ['甲', '乙', '丙'],
  answerIndex,
  explanation: '因为甲。',
});

const QUESTIONS = normalizeQuizQuestions({
  questions: [question('scope', 0, '题一'), question('scope', 1, '题二'), question('closure', 2, '题三')],
});

function stateWithPlan() {
  return {
    ...createInitialState({ conversationId: 'c1', mode: 'socratic' }),
    turns: [completedTurn('t1', { plan: PLAN })],
  };
}

const created = (state, quizId = 'q-a') =>
  reduceSession(state, { type: 'QUIZ_CREATED', quizId, createdAt: 10, questions: QUESTIONS });
const submitted = (state, answers, quizId = 'q-a', submittedAt = 20) =>
  reduceSession(state, { type: 'QUIZ_SUBMITTED', quizId, answers, submittedAt });
const send = (state, turnId, text = '下一步') =>
  reduceSession(state, { type: 'SEND_MESSAGE', conversationId: 'c1', turnId, runId: `run-${turnId}`, mode: 'socratic', text });
const finishTurn = (state, turnId, plan) =>
  reduceSession(state, {
    type: 'RUN_FINISHED',
    runId: `run-${turnId}`,
    reason: 'completed',
    responseMessages: [...(plan ? planResult(plan, `p-${turnId}`) : []), { role: 'assistant', content: [{ type: 'text', text: '讲解' }] }],
  });
const statusOf = (plan, id) => plan.concepts.find((item) => item.id === id).status;

// ────────────────────────────── 题目与规则 ──────────────────────────────

test('题目清洗：类型、长度、选项数、重复与正确项都要合格；概念不在讲过的里丢弃；不足 2 题为 null', () => {
  const ok = normalizeQuizQuestions({ questions: [question('scope'), question('closure', 1, '另一题')] }, ['scope', 'closure']);
  assert.deepEqual(ok.map((item) => item.id), ['q1', 'q2']);
  assert.deepEqual(Object.keys(ok[0]).sort(), ['answerIndex', 'conceptId', 'explanation', 'id', 'options', 'text']);

  const bad = [
    { ...question('scope'), answerIndex: '0' },
    { ...question('scope'), answerIndex: 3 },
    { ...question('scope'), options: ['甲', '甲', '乙'] },
    { ...question('scope'), options: ['甲', '乙'] },
    { ...question('scope'), options: ['甲', 1, '乙'] },
    { ...question('scope'), explanation: '' },
    { ...question('scope'), question: 5 },
    question('unknown_id'),
  ];
  for (const item of bad) {
    assert.equal(normalizeQuizQuestions({ questions: [item, question('closure', 0, '合格题')] }, ['scope', 'closure']), null, JSON.stringify(item));
  }
  assert.equal(normalizeQuizQuestions({ questions: 'x' }), null);
  const many = normalizeQuizQuestions({ questions: Array.from({ length: 8 }, (_, i) => question('scope', 0, `题${i}`)) });
  assert.equal(many.length, 5);
});

test('打乱选项：正确项跟着走', () => {
  let n = 0;
  const shuffled = shuffleOptions(QUESTIONS, () => [0.9, 0.1, 0.5][n++ % 3]);
  shuffled.forEach((item, index) => {
    assert.equal(item.options[item.answerIndex], QUESTIONS[index].options[QUESTIONS[index].answerIndex]);
    assert.deepEqual([...item.options].sort(), [...QUESTIONS[index].options].sort());
  });
});

test('E5 规则：答错 → 待补；≥2 题全对 → 已验证（小测 n/n 正确）；仅 1 题答对只把未知/待补升为自称会', () => {
  const plan = {
    ...PLAN,
    concepts: [
      { id: 'a', name: 'A', status: 'verified', evidence: '学生原话', requires: [] },
      { id: 'b', name: 'B', status: 'unknown', requires: [] },
      { id: 'c', name: 'C', status: 'gap', requires: [] },
      { id: 'd', name: 'D', status: 'claimed', requires: [] },
      { id: 'e', name: 'E', status: 'verified', evidence: '原话', requires: [] },
      { id: 'f', name: 'F', status: 'unknown', requires: [] },
    ],
  };
  const next = applyQuizResults(plan, [
    { conceptId: 'a', correct: 1, total: 2 },
    { conceptId: 'b', correct: 3, total: 3 },
    { conceptId: 'c', correct: 1, total: 1 },
    { conceptId: 'd', correct: 1, total: 1 },
    { conceptId: 'e', correct: 1, total: 1 },
    { conceptId: 'gone', correct: 0, total: 2 },
  ]);
  assert.deepEqual(next.concepts.map((item) => [item.id, item.status, item.evidence ?? null]), [
    ['a', 'gap', null],
    ['b', 'verified', '小测 3/3 正确'],
    ['c', 'claimed', null],
    ['d', 'claimed', null],
    ['e', 'verified', '原话'],
    ['f', 'unknown', null],
  ]);
  assert.equal(plan.concepts[0].status, 'verified', '不改原对象');
  assert.deepEqual(gradeQuiz(QUESTIONS, [0, 0, 2]), [
    { conceptId: 'scope', correct: 1, total: 2 },
    { conceptId: 'closure', correct: 1, total: 1 },
  ]);
});

test('计划工具照收小测证据：同一句证据可用于多个概念；没有对应小测时仍按学生原话校验', () => {
  const base = {
    ...PLAN,
    concepts: PLAN.concepts.map((item) => ({ ...item, status: 'claimed' })),
  };
  const input = { concepts: [
    { id: 'scope', status: 'verified', evidence: quizEvidenceText(2) },
    { id: 'closure', status: 'verified', evidence: quizEvidenceText(2) },
  ] };
  const accepted = mergePlan(base, input, [], { scope: quizEvidenceText(2), closure: quizEvidenceText(2) });
  assert.equal(accepted.ok, true);
  assert.deepEqual(accepted.downgraded, []);
  assert.equal(statusOf(accepted.plan, 'closure'), 'verified');

  const without = mergePlan(base, input, []);
  assert.deepEqual(without.downgraded.map((item) => item.id), ['scope', 'closure']);
  // 证据文字对不上同一概念的小测时不照收
  const mismatched = mergePlan(base, { concepts: [{ id: 'counter', status: 'verified', evidence: quizEvidenceText(2) }] }, [], { scope: quizEvidenceText(2) });
  assert.deepEqual(mismatched.downgraded.map((item) => item.id), ['counter']);
});

test('计划工具：起点用会话层给的叠加后计划', async () => {
  const overlaid = applyQuizResults(PLAN, [{ conceptId: 'scope', correct: 2, total: 2 }]);
  const tool = createUpdateLearningPlanTool({ initialPlan: overlaid, quizEvidence: { scope: quizEvidenceText(2) } });
  const result = await tool.execute({ currentConceptId: 'closure' }, { toolCallId: 'x' });
  assert.equal(result.status, 'ready');
  assert.equal(statusOf(result.plan, 'scope'), 'verified');
  assert.equal(result.plan.concepts[0].evidence, '小测 2/2 正确');
});

// ────────────────────────────── 出题服务 ──────────────────────────────

function toolResponse(name, args) {
  return new Response(
    JSON.stringify({
      id: 'x',
      object: 'chat.completion',
      created: 0,
      model: 'm',
      choices: [{ index: 0, message: { role: 'assistant', content: '', tool_calls: [{ id: 'c', type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls' }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

const QUIZ_CONFIG = { endpoint: 'https://example.invalid/v1', apiKey: 'k', model: 'm' };

/** 假端点：出题返回 `drafted`，核对按 `checkAnswers`（题号 → 下标）作答；记下两次请求。 */
function quizFetch(drafted, checkAnswers, { checkStatus = 200 } = {}) {
  const bodies = [];
  const fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (body.tool_choice.function.name === 'submit_quiz') return toolResponse('submit_quiz', drafted);
    if (checkStatus !== 200) return new Response('{"error":{"message":"x"}}', { status: checkStatus, headers: { 'content-type': 'application/json' } });
    return toolResponse('submit_answers', {
      answers: Object.entries(checkAnswers).map(([id, answerIndex]) => ({ id, work: '推演', answerIndex })),
    });
  };
  fetch.bodies = bodies;
  return fetch;
}

test('出题服务：材料含讲过的概念与讲解开头、不含引用链接；出题后独立核对，打乱后正确项不变', async () => {
  const material = buildQuizMaterial({
    plan: PLAN,
    concepts: [{ id: 'scope', name: '作用域', status: 'unknown', lecture: '先看[作用域](#concept:scope)。' + '长'.repeat(3000) }],
  });
  assert.match(material, /【概念】作用域（id：scope；目前：还没检验）/);
  assert.ok(!material.includes('#concept:'));
  assert.ok([...material].length < 1500, '单个概念的讲解截到上限');

  const fetch = quizFetch(
    { questions: [question('scope', 0, '一'), question('scope', 2, '二'), question('closure', 0, '不在讲过的里')] },
    { q1: 0, q2: 2 },
  );
  const ok = await generateQuiz({ config: QUIZ_CONFIG, system: '出题指令', material, conceptIds: ['scope'], conventions: ['用 JavaScript 举例'], random: () => 0, baseFetch: fetch });
  const [draft, check] = fetch.bodies;
  assert.equal(draft.tool_choice.function.name, 'submit_quiz');
  assert.equal(draft.messages[0].content, '出题指令');
  assert.ok(draft.tools[0].function.parameters.properties.questions.items.required.includes('solution'), '出题要求先写解题过程');
  assert.equal(check.tool_choice.function.name, 'submit_answers');
  const checkText = check.messages.find((message) => message.role === 'user').content;
  assert.match(checkText, /【约定】/);
  assert.match(checkText, /【题目 q1】/);
  assert.ok(!checkText.includes('因为甲'), '核对看不到解析');
  assert.ok(!checkText.includes('answerIndex'), '核对看不到正确项');
  assert.equal(ok.status, 'ok');
  assert.equal(ok.dropped, 0);
  assert.equal(ok.questions.length, 2);
  assert.equal(ok.questions[0].options[ok.questions[0].answerIndex], '甲');
  assert.equal(ok.questions[1].options[ok.questions[1].answerIndex], '丙');
  assert.equal(ok.questions[0].solution, undefined, '解题过程不保存');
});

test('出题服务：核对对不上的题丢弃并重新编号；不足 2 题或核对失败都不给学生', async () => {
  const three = { questions: [question('scope', 0, '一'), question('scope', 1, '二'), question('scope', 2, '三')] };
  const run = (fetch) => generateQuiz({ config: QUIZ_CONFIG, system: 's', material: 'm', conceptIds: ['scope'], random: () => 0.9999, baseFetch: fetch });

  const partial = await run(quizFetch(three, { q1: 0, q2: 0, q3: 2 }));
  assert.equal(partial.status, 'ok');
  assert.equal(partial.dropped, 1);
  assert.deepEqual(partial.rejected.map((item) => [item.text, item.answerIndex, item.checkedIndex]), [['二', 1, 0]], '丢弃的题带核对答案，供评估');
  assert.deepEqual(partial.questions.map((item) => [item.id, item.text]), [['q1', '一'], ['q2', '三']]);

  const tooFew = await run(quizFetch(three, { q1: 0, q2: -1, q3: 1 }));
  assert.deepEqual([tooFew.status, tooFew.detail, tooFew.dropped], ['invalid', 'unverified', 2]);

  assert.equal((await run(quizFetch(three, {}, { checkStatus: 500 }))).status, 'failed');
  assert.equal((await run(quizFetch({ questions: [question('scope')] }, {}))).status, 'invalid', '出题本身不足 2 题');
});

// ────────────────────────────── reducer ──────────────────────────────

test('出题：同时只留一份没交的；最多保留 5 次；交卷要全部作答，记下交卷时的最新一轮', () => {
  let state = created(stateWithPlan(), 'q1');
  state = created(state, 'q2');
  assert.deepEqual(state.quizzes.map((item) => item.id), ['q2']);
  assert.equal(submitted(state, [0, 1], 'q2'), state, '少答一题不收');
  assert.equal(submitted(state, [0, 1, 7], 'q2'), state, '选项越界不收');
  state = submitted(state, [0, 1, 2], 'q2');
  const quiz = state.quizzes[0];
  assert.equal(quiz.afterTurnId, 't1');
  assert.deepEqual(quiz.results, [{ conceptId: 'scope', correct: 2, total: 2 }, { conceptId: 'closure', correct: 1, total: 1 }]);
  assert.equal(submitted(state, [0, 0, 0], 'q2'), state, '交过不能再交');

  for (let i = 3; i < 10; i += 1) state = submitted(created(state, `q${i}`), [0, 1, 2], `q${i}`, 20 + i);
  assert.equal(state.quizzes.length, QUIZ_KEEP);
  assert.equal(state.quizzes.at(-1).id, 'q9');
});

test('计划叠加：交卷立即生效；导师之后以叠加结果为起点更新计划，新快照为准，不重复叠加', () => {
  let state = submitted(created(stateWithPlan()), [0, 1, 0]);
  let plan = projectLearningPlan(state.turns, state.quizzes);
  assert.equal(statusOf(plan, 'scope'), 'verified');
  assert.equal(statusOf(plan, 'closure'), 'gap');
  assert.equal(statusOf(projectLearningPlan(state.turns), 'scope'), 'unknown', '不传小测时是原快照');

  // 导师下一轮没改计划：仍是叠加后的
  state = finishTurn(send(state, 't2'), 't2');
  plan = projectLearningPlan(state.turns, state.quizzes);
  assert.equal(statusOf(plan, 'scope'), 'verified');

  // 导师再下一轮基于新作答把作用域改成待补（快照由叠加后的起点合并而来）
  const tutorPlan = { ...plan, concepts: plan.concepts.map((item) => (item.id === 'scope' ? { ...item, status: 'gap', evidence: undefined } : item)) };
  state = finishTurn(send(state, 't3'), 't3', tutorPlan);
  plan = projectLearningPlan(state.turns, state.quizzes);
  assert.equal(statusOf(plan, 'scope'), 'gap', '导师的新判断不被旧小测覆盖');
  assert.equal(statusOf(plan, 'closure'), 'gap');
  assert.deepEqual(projectQuizEvidence(state.quizzes), { scope: '小测 2/2 正确' });
});

test('结论句：附在交卷后新开的第一轮，只出现一次；不算学生原话；那一轮失败则下一轮再附', () => {
  let state = submitted(created(stateWithPlan()), [0, 1, 0]);
  state = send(state, 't2', '继续讲');
  const note = state.turns[1].userMessage.quizNote;
  assert.match(note, /「作用域」2\/2 正确（现记为已验证）；「闭包」0\/1 正确（现记为有缺口）/);
  assert.match(note, /不是学生写的/);
  assert.equal(state.turns[1].userMessage.text, '继续讲');
  assert.ok(!collectStudentTexts(state.turns).some((text) => text.includes('小测')));

  // 这一轮失败：结论没送达，下一轮重新附上
  state = reduceSession(state, { type: 'RUN_FINISHED', runId: 'run-t2', reason: 'failed', responseMessages: [], error: new Error('x') });
  state = send(state, 't3', '再试');
  assert.match(state.turns[2].userMessage.quizNote, /2\/2 正确/);
  state = finishTurn(state, 't3');
  state = finishTurn(send(state, 't4', '下一步'), 't4');
  assert.equal(state.turns[3].userMessage.quizNote, undefined);

  const context = JSON.stringify(buildModelContext(state.turns));
  assert.equal(context.split('【小测结果】').length - 1, 1, '上下文里只出现一次');
  assert.ok(!context.includes('题一'), '题目全文不进入');
});

test('交给导师：新开一轮，来源 quiz_followup，带题干与所选；待答题暂缓；主运行中为空操作；不算学生原话', () => {
  let state = stateWithPlan();
  state = {
    ...state,
    turns: [{ ...state.turns[0], status: 'awaiting_user', questions: [{ id: 'k1', toolCallId: 'k1', text: '待答题', state: 'pending', options: [], refs: [] }] }],
  };
  state = submitted(created(state), [1, 1, 2]);
  const next = reduceSession(state, { type: 'QUIZ_FOLLOWUP', quizId: 'q-a', questionId: 'q1', turnId: 't2', runId: 'run-t2', mode: 'socratic' });
  const turn = next.turns[1];
  assert.equal(turn.userMessage.source, 'quiz_followup');
  assert.match(turn.userMessage.text, /小测里这道题我答错了/);
  assert.match(turn.userMessage.text, /题目：题一\nA\. 甲\nB\. 乙\nC\. 丙\n我选的是：B\. 乙\n正确答案：A\. 甲\n解析：因为甲。/);
  assert.equal(next.turns[0].questions[0].resolution, 'deferred');
  assert.ok(turn.userMessage.quizNote, '结论句也附上');
  assert.deepEqual(collectStudentTexts(next.turns), ['问题 t1']);
  assert.equal(reduceSession(next, { type: 'QUIZ_FOLLOWUP', quizId: 'q-a', questionId: 'q1', turnId: 't3', runId: 'r3' }), next);
  assert.equal(reduceSession(created(stateWithPlan()), { type: 'QUIZ_FOLLOWUP', quizId: 'q-a', questionId: 'q1', turnId: 't3', runId: 'r3' }).turns.length, 1, '没交卷不能交给导师');
});

test('打开历史：恢复小测并按作答重算结果；不重复附结论；出题材料取讲过的概念与那一轮讲解', () => {
  const live = send(submitted(created(stateWithPlan()), [0, 1, 0]), 't2');
  const stored = JSON.parse(JSON.stringify(live));
  stored.quizzes[0].results = [{ conceptId: 'scope', correct: 9, total: 9 }];
  const opened = reduceSession(createInitialState(), { type: 'OPEN_CONVERSATION', conversationId: 'c1', mode: 'socratic', turns: stored.turns, quizzes: stored.quizzes });
  assert.deepEqual(opened.quizzes[0].results, live.quizzes[0].results);
  assert.equal(opened.quizzes[0].reportedTurnId, 't2');
  assert.equal(reduceSession(createInitialState(), { type: 'OPEN_CONVERSATION', turns: [] }).quizzes, undefined);

  const source = buildQuizSource(stateWithPlan().turns);
  assert.deepEqual(source.concepts, [{ id: 'scope', name: '作用域', status: 'unknown', lecture: '第 t1 轮讲解' }]);
  assert.equal(buildQuizSource([completedTurn('x')]), null);
});

test('存储白名单与 TXT：小测、结论句、quiz_followup 保留；坏题丢弃；交过卷的题按题导出', () => {
  let state = submitted(created(stateWithPlan()), [0, 1, 0]);
  state = reduceSession(state, { type: 'QUIZ_FOLLOWUP', quizId: 'q-a', questionId: 'q3', turnId: 't2', runId: 'run-t2' });
  const record = { id: 'c1', title: '闭包', mode: 'socratic', turns: state.turns, quizzes: [...state.quizzes, { id: 'broken', questions: [{ id: 'x' }] }] };
  const clean = sanitizeConversation(JSON.parse(JSON.stringify(record)));
  assert.equal(clean.quizzes.length, 1);
  assert.deepEqual(clean.quizzes[0].answers, [0, 1, 0]);
  assert.equal(clean.turns[1].userMessage.source, 'quiz_followup');
  assert.match(clean.turns[1].userMessage.quizNote, /小测结果/);
  assert.equal(sanitizeConversation({ id: 'c2', turns: [] }).quizzes, undefined);

  const text = formatConversationText(clean);
  assert.match(text, /小测 1\/3 ✓：\n题目：题一/);
  assert.match(text, /小测 3\/3 ✗：/);
  assert.equal(quizQuestionText(clean.quizzes[0], 'missing'), '');
});

test('保存签名：出题、交卷、附给哪一轮都会变化', () => {
  const base = stateWithPlan();
  const one = created(base);
  const two = submitted(one, [0, 1, 0]);
  const three = send(two, 't2');
  const signatures = [base, one, two, three].map((state) => buildSaveSignature('c1', state.turns, undefined, state.quizzes));
  assert.equal(new Set(signatures).size, 4);
});

// ────────────────────────────── hook ──────────────────────────────

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { act, create } = ReactTestRenderer;
const readSkill = (name) => readFileSync(new URL(`../../agent/skills/${name}`, import.meta.url), 'utf8');
const modes = createModes({ normal: readSkill('normal.md'), socratic: composeTeaching(readSkill('teaching-base.md'), readSkill('socratic.md')) });
const config = { endpoint: 'https://example.invalid/v1', apiKey: 'x', model: 'demo' };

function mount(props) {
  const box = {};
  function Probe() {
    box.session = useChatSession(props);
    return null;
  }
  act(() => {
    box.renderer = create(React.createElement(Probe));
  });
  return { get current() { return box.session; }, unmount: () => act(() => box.renderer.unmount()) };
}

function mainRunner() {
  const calls = [];
  const runner = (params) => {
    calls.push(params);
    params.onEvent({ type: 'run-started', runId: params.runId });
    return Promise.resolve({
      reason: 'completed',
      responseMessages: [...(calls.length === 1 ? planResult(PLAN, 'p1') : []), { role: 'assistant', content: [{ type: 'text', text: '讲解' }] }],
    });
  };
  runner.calls = calls;
  return runner;
}

test('hook：出题用主模型配置与出题指令；交卷后主运行拿到叠加后的计划、小测证据与一次结论句', async () => {
  const runner = mainRunner();
  const quizCalls = [];
  const quizRunner = async (params) => {
    quizCalls.push(params);
    return { status: 'ok', questions: QUESTIONS };
  };
  const view = mount({ modes, mode: 'socratic', config, runner, quizPrompt: '出题指令', quizRunner });
  await act(async () => {
    await view.current.sendMessage('教我闭包');
  });
  assert.equal(runner.calls[0].initialPlan, undefined, '没有小测时不传，沿用上下文里的计划');

  let quizId;
  await act(async () => {
    quizId = await view.current.createQuiz();
  });
  assert.equal(quizCalls[0].system, '出题指令');
  assert.equal(quizCalls[0].config, config);
  assert.deepEqual(quizCalls[0].conceptIds, ['scope']);
  assert.match(quizCalls[0].material, /讲解/);
  assert.equal(view.current.quizzes[0].id, quizId);
  assert.equal(view.current.quizStatus.status, 'idle');

  act(() => {
    assert.equal(view.current.submitQuiz({ quizId, answers: [0, 1, 2] }), true);
  });
  assert.equal(statusOf(view.current.learningPlan, 'scope'), 'verified');

  await act(async () => {
    await view.current.sendMessage('继续');
  });
  const call = runner.calls[1];
  assert.equal(statusOf(call.initialPlan, 'scope'), 'verified');
  assert.deepEqual(call.quizEvidence, { scope: '小测 2/2 正确' });
  assert.match(call.messages.at(-1).content, /^继续\n\n【小测结果】/);

  await act(async () => {
    await view.current.sendMessage('再继续');
  });
  assert.equal(JSON.stringify(runner.calls[2].messages).split('【小测结果】').length - 1, 1);
  view.unmount();
});

test('hook：出题失败可重试；取消或换会话时结果丢弃', async () => {
  const runner = mainRunner();
  const pending = [];
  const quizRunner = (params) =>
    new Promise((resolve) => {
      pending.push(resolve);
      params.abortSignal.addEventListener('abort', () => resolve({ status: 'cancelled' }), { once: true });
    });
  const view = mount({ modes, mode: 'socratic', config, runner, quizRunner });
  await act(async () => {
    await view.current.sendMessage('教我闭包');
  });

  let first;
  act(() => {
    first = view.current.createQuiz();
  });
  assert.equal(view.current.quizStatus.status, 'generating');
  await act(async () => {
    assert.equal(await view.current.createQuiz(), null, '生成中再点是空操作');
    pending[0]({ status: 'invalid', detail: 'invalid_output' });
    await first;
  });
  assert.deepEqual(view.current.quizStatus, { status: 'failed', reason: 'invalid' });

  let second;
  act(() => {
    second = view.current.createQuiz();
  });
  act(() => view.current.cancelQuiz());
  await act(async () => {
    await second;
  });
  assert.equal(view.current.quizStatus.status, 'idle');
  assert.equal(view.current.quizzes.length, 0);

  let third;
  act(() => {
    third = view.current.createQuiz();
  });
  act(() => view.current.newConversation());
  await act(async () => {
    pending[2]({ status: 'ok', questions: QUESTIONS });
    await third;
  });
  assert.equal(view.current.quizzes.length, 0, '换会话后结果不落地');
  view.unmount();
});
