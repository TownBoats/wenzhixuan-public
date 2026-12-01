/**
 * 重试最后一轮（ADR-008）：整轮替换、编辑重发、教学方式、计划与小测复盘的回退、确认用的删除清单，
 * 以及 hook 层的上下文与旁路调用中止。只用纯函数与模拟运行层，不联网。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';

import {
  QUESTION_STATE,
  TURN_STATUS,
  buildModelContext,
  createInitialState,
  deriveViewState,
  projectLearningPlan,
  projectReferences,
  projectRetryImpact,
  projectTurns,
  reduceSession,
} from '../conversationState.js';
import { formatConversationText } from '../conversationText.js';
import { readFileSync } from 'node:fs';
import { composeTeaching, createModes } from '../../agent/modes.js';
import { useChatSession } from '../../hooks/useChatSession.js';

// ────────────────────────────── 夹具 ──────────────────────────────

const plan = (currentConceptId) => ({
  goal: '理解闭包',
  conventions: [],
  concepts: [
    { id: 'scope', name: '作用域', status: 'unknown', requires: [] },
    { id: 'closure', name: '闭包', status: 'unknown', requires: ['scope'] },
  ],
  currentConceptId,
  nextStep: '',
});

const planMessages = (value, id) => [
  { role: 'assistant', content: [{ type: 'tool-call', toolCallId: id, toolName: 'update_learning_plan', input: {} }] },
  { role: 'tool', content: [{ type: 'tool-result', toolCallId: id, toolName: 'update_learning_plan', output: { type: 'json', value: { status: 'ready', plan: value } } }] },
];

const FIGURE = { status: 'ready', refId: 'fig-old001', title: '旧图' };

/** 已完成的一轮：带计划、正文，可选一张图。 */
const doneTurn = (id, { conceptId = 'scope', figure = null, userMessage, extra = {} } = {}) => ({
  id,
  runId: `run-${id}`,
  modeSnapshot: 'socratic',
  status: TURN_STATUS.COMPLETED,
  userMessage: userMessage ?? { text: `问题 ${id}`, source: 'input' },
  modelMessages: [...planMessages(plan(conceptId), `p-${id}`), { role: 'assistant', content: [{ type: 'text', text: `讲解 ${id}` }] }],
  parts: [
    { type: 'tool', toolCallId: `p-${id}`, toolName: 'update_learning_plan', runId: `run-${id}`, status: 'completed', output: { status: 'ready', plan: plan(conceptId) } },
    ...(figure ? [{ type: 'tool', toolCallId: `f-${id}`, toolName: 'explain_card', runId: `run-${id}`, status: 'completed', output: figure }] : []),
    { type: 'text', partId: '0', runId: `run-${id}`, text: `讲解 ${id}` },
  ],
  questions: [],
  error: null,
  errorKind: null,
  contextUsage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
  usageModel: 'm',
  ...extra,
});

const QUIZ_QUESTIONS = [
  { id: 'q1', conceptId: 'scope', text: '题一', options: ['甲', '乙', '丙'], answerIndex: 0, explanation: '因为甲。' },
  { id: 'q2', conceptId: 'scope', text: '题二', options: ['甲', '乙', '丙'], answerIndex: 1, explanation: '因为乙。' },
];
const quiz = (id, extra = {}) => ({ id, createdAt: 1, questions: QUIZ_QUESTIONS, ...extra });
const submittedQuiz = (id, afterTurnId) =>
  quiz(id, { answers: [0, 1], results: [{ conceptId: 'scope', correct: 2, total: 2 }], submittedAt: 5, afterTurnId });

/** t1 讲作用域，t2 进入闭包并画了一张图。 */
function twoTurns(over = {}) {
  return {
    ...createInitialState({ conversationId: 'c1', mode: 'socratic' }),
    turns: [doneTurn('t1'), doneTurn('t2', { conceptId: 'closure', figure: FIGURE })],
    ...over,
  };
}

const retry = (state, extra = {}) => reduceSession(state, { type: 'RETRY_LAST_TURN', runId: 'r-new', mode: 'socratic', ...extra });

// ────────────────────────────── reducer ──────────────────────────────

test('完成的最后一轮可重试：整轮产出清空，换 runId，用户消息保留', () => {
  const before = twoTurns();
  const after = retry(before);
  const turn = after.turns.at(-1);
  assert.equal(after.turns.length, 2);
  assert.equal(turn.id, 't2');
  assert.equal(turn.runId, 'r-new');
  assert.equal(turn.status, TURN_STATUS.STREAMING);
  assert.deepEqual([turn.parts, turn.questions, turn.modelMessages], [[], [], []]);
  assert.equal(turn.contextUsage, null);
  assert.equal(turn.usageModel, null);
  assert.deepEqual(turn.userMessage, before.turns[1].userMessage);
  assert.deepEqual(after.turns[0], before.turns[0], '更早的轮次不动');
});

test('重试后旧图不再编号，计划回到上一轮；新运行的计划更新立即生效', () => {
  const before = twoTurns();
  assert.equal(projectReferences(before.turns).has('fig-old001'), true);
  assert.equal(projectLearningPlan(before.turns).currentConceptId, 'closure');

  const after = retry(before);
  assert.equal(projectReferences(after.turns).has('fig-old001'), false);
  assert.equal(projectLearningPlan(after.turns).currentConceptId, 'scope');
  assert.equal(projectTurns(after.turns).at(-1).blocks.length, 0);

  const updated = reduceSession(after, {
    type: 'TOOL_COMPLETED',
    runId: 'r-new',
    toolCallId: 'p-new',
    toolName: 'update_learning_plan',
    output: { status: 'ready', plan: { ...plan('closure'), goal: '新目标' } },
  });
  assert.equal(projectLearningPlan(updated.turns).goal, '新目标');
});

test('旧运行的迟到片段与收尾被丢弃', () => {
  const after = retry(twoTurns());
  for (const action of [
    { type: 'TEXT_DELTA', runId: 'run-t2', partId: '9', delta: '迟到' },
    { type: 'RUN_FINISHED', runId: 'run-t2', reason: 'completed', responseMessages: [] },
  ]) {
    assert.equal(reduceSession(after, action), after);
  }
});

test('生成中、没有 runId、没有用户消息时是空操作', () => {
  const running = reduceSession(createInitialState({ mode: 'socratic' }), {
    type: 'SEND_MESSAGE', conversationId: 'c1', turnId: 't1', runId: 'r1', mode: 'socratic', text: '讲讲闭包',
  });
  assert.equal(retry(running), running);
  const idle = twoTurns();
  assert.equal(reduceSession(idle, { type: 'RETRY_LAST_TURN', runId: '' }), idle);
  const empty = twoTurns({ turns: [doneTurn('t1', { extra: { userMessage: null } })] });
  assert.equal(retry(empty), empty);
  assert.equal(projectRetryImpact(empty), null);
  assert.equal(deriveViewState(empty).canRetryLastTurn, false);
});

test('等待作答、失败、取消、中断的最后一轮都能重试；旧题直接删除', () => {
  const awaiting = twoTurns();
  awaiting.turns[1] = {
    ...awaiting.turns[1],
    status: TURN_STATUS.AWAITING_USER,
    questions: [
      { id: 'a', text: '旧题一', state: QUESTION_STATE.ANSWERED, answer: '答' },
      { id: 'b', text: '旧题二', state: QUESTION_STATE.PENDING },
    ],
  };
  const after = retry(awaiting);
  assert.deepEqual(after.turns[1].questions, []);
  assert.deepEqual(deriveViewState(after).pendingQuestions, []);
  for (const status of ['failed', 'cancelled', 'interrupted']) {
    const state = twoTurns();
    state.turns[1] = { ...state.turns[1], status, error: status === 'failed' ? '坏了' : null, errorKind: status === 'failed' ? 'timeout' : null };
    const retried = retry(state);
    assert.equal(retried.turns[1].status, TURN_STATUS.STREAMING, status);
    assert.equal(retried.turns[1].error, null);
    assert.equal(retried.turns[1].errorKind, null);
  }
});

test('编辑重发：只对自己打字的消息生效，空文本无效，小测结论句保留', () => {
  const base = twoTurns();
  base.turns[1] = { ...base.turns[1], userMessage: { text: '原话', source: 'input', quizNote: '小测：作用域 2/2 正确。' } };
  const edited = retry(base, { text: '  改过的话  ' });
  assert.equal(edited.turns[1].userMessage.text, '改过的话');
  assert.equal(edited.turns[1].userMessage.quizNote, '小测：作用域 2/2 正确。');
  assert.equal(edited.turns[1].userMessage.source, 'input');
  assert.match(formatConversationText({ turns: edited.turns }), /改过的话/);

  assert.equal(retry(base, { text: '   ' }), base);
  for (const source of ['answer', 'continue', 'explain', 'plan_request', 'aside_request', 'quiz_followup']) {
    const state = twoTurns();
    state.turns[1] = { ...state.turns[1], userMessage: { text: '程序生成的消息', source } };
    assert.equal(deriveViewState(state).canEditLastTurn, false, source);
    assert.equal(retry(state, { text: '想改' }), state, source);
    assert.equal(retry(state).turns[1].userMessage.text, '程序生成的消息', `${source} 可原样重试`);
  }
  assert.equal(deriveViewState(base).canEditLastTurn, true);
});

test('教学方式取当前设置，并写回这一轮', () => {
  const toDirect = retry(twoTurns({ teachingStyle: 'direct' }));
  assert.equal(toDirect.turns[1].teachingStyle, 'direct');
  const back = twoTurns();
  back.turns[1] = { ...back.turns[1], teachingStyle: 'direct' };
  assert.equal('teachingStyle' in retry(back).turns[1], false, '当前是追问时去掉字段');
});

test('旁注、本轮之后的小测、以本轮为截止的复盘一起删除；更早的保留', () => {
  const state = twoTurns({
    quizzes: [submittedQuiz('early', 't1'), submittedQuiz('late', 't2'), quiz('open')],
    review: { summary: '复盘', concepts: [], createdAt: 9, afterTurnId: 't2' },
  });
  state.turns[1] = { ...state.turns[1], asides: [{ id: 'a1', status: 'completed', anchor: { kind: 'concept', conceptId: 'scope' }, messages: [] }] };
  state.turns[0] = { ...state.turns[0], asides: [{ id: 'a0', status: 'completed', anchor: { kind: 'concept', conceptId: 'scope' }, messages: [] }] };

  assert.deepEqual(projectRetryImpact(state), { figures: 1, answered: 0, asides: 1, quizzes: 2, review: true });
  const after = retry(state);
  assert.equal('asides' in after.turns[1], false);
  assert.equal(after.turns[0].asides.length, 1);
  assert.deepEqual(after.quizzes.map((item) => item.id), ['early']);
  assert.equal('review' in after, false);

  const keep = retry({ ...twoTurns({ quizzes: [submittedQuiz('early', 't1')] }), review: { summary: '旧', concepts: [], afterTurnId: 't1' } });
  assert.equal(keep.review.afterTurnId, 't1');
  assert.equal(keep.quizzes.length, 1);
  assert.equal('quizzes' in retry(twoTurns({ quizzes: [quiz('open')] })), false, '删空后不留空数组');
});

test('删除清单：什么都不删时全为 0，确认提示据此跳过', () => {
  const plain = { ...createInitialState({ conversationId: 'c1', mode: 'socratic' }), turns: [doneTurn('t1')] };
  assert.deepEqual(projectRetryImpact(plain), { figures: 0, answered: 0, asides: 0, quizzes: 0, review: false });
});

// ────────────────────────────── hook ──────────────────────────────

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const readSkill = (name) => readFileSync(new URL(`../../agent/skills/${name}`, import.meta.url), 'utf8');
const modes = createModes({ normal: readSkill('normal.md'), socratic: composeTeaching(readSkill('teaching-base.md'), readSkill('socratic.md')) });

function mountSession(runner, initial) {
  const view = { current: null };
  function Probe() {
    view.current = useChatSession({ config: { model: 'm' }, modes, runner });
    return null;
  }
  let root;
  ReactTestRenderer.act(() => {
    root = ReactTestRenderer.create(React.createElement(Probe));
  });
  ReactTestRenderer.act(() => {
    view.current.openConversation(initial);
  });
  return { view, unmount: () => ReactTestRenderer.act(() => root.unmount()) };
}

test('hook：重试发出的上下文 = 之前各轮 + 编辑后的消息；结束后页面只剩新回答', async () => {
  const calls = [];
  const runner = async (params) => {
    calls.push(params);
    params.onEvent({ type: 'text-delta', runId: params.runId, partId: '0', delta: '新回答' });
    return { reason: 'completed', responseMessages: [{ role: 'assistant', content: [{ type: 'text', text: '新回答' }] }], error: null };
  };
  const { view, unmount } = mountSession(runner, { conversationId: 'c1', turns: twoTurns().turns });
  assert.equal(view.current.canEditLastTurn, true);
  assert.equal(view.current.retryImpact.figures, 1);

  await ReactTestRenderer.act(async () => {
    view.current.retryLastTurn({ text: '换个问法' });
    await flush();
  });
  const sent = calls.at(-1).messages;
  assert.deepEqual(sent.slice(0, -1), buildModelContext(twoTurns().turns.slice(0, 1)));
  assert.deepEqual(sent.at(-1), { role: 'user', content: '换个问法' });
  const last = view.current.renderedTurns.at(-1);
  assert.equal(last.userText, '换个问法');
  assert.deepEqual(last.blocks.filter((block) => block.type === 'text').map((block) => block.text), ['新回答']);
  assert.equal(view.current.references.has('fig-old001'), false);
  unmount();
});
