/**
 * 概念浮窗（旁注，V1）：reducer 状态与迟到片段、上下文隔离、学生原话、
 * 「加进主线」、历史恢复与存储白名单、TXT、保存签名，以及 hook 的旁路调用。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';

import {
  ASIDE_MAX_QUESTIONS,
  ASIDE_STATUS,
  asideMainRequest,
  asideQuestion,
  asideTermQuestion,
  buildModelContext,
  collectStudentTexts,
  createInitialState,
  projectTurns,
  reduceSession,
  turnLectureText,
} from '../conversationState.js';
import { createHistoryStore, sanitizeConversation } from '../historyStore.js';
import { formatConversationText } from '../conversationText.js';
import { buildSaveSignature } from '../../pages/AgentChatPage/useConversationHistory.js';
import { composeTeaching, createModes } from '../../agent/modes.js';
import { useChatSession } from '../../hooks/useChatSession.js';

const ASIDE_TEXT = '旁注里的讲解不该进主线';
const ASIDE_QUESTION = '浮窗里学生写的问题';

const completedTurn = (id, text, extra = {}) => ({
  id,
  runId: `run-${id}`,
  modeSnapshot: 'socratic',
  status: 'completed',
  userMessage: { text: `问题 ${id}`, source: 'input' },
  modelMessages: [{ role: 'assistant', content: [{ type: 'text', text }] }],
  parts: [{ type: 'text', partId: '0', runId: `run-${id}`, text }],
  questions: [],
  error: null,
  errorKind: null,
  contextUsage: null,
  usageModel: null,
  ...extra,
});

function twoTurns() {
  return { ...createInitialState({ conversationId: 'c1', mode: 'socratic' }), turns: [completedTurn('t1', '第一轮讲解'), completedTurn('t2', '第二轮讲解')] };
}

const start = (state, extra) =>
  reduceSession(state, { type: 'ASIDE_STARTED', turnId: 't1', asideId: 'a1', runId: 'ar1', anchor: { conceptId: 'closure' }, question: '请讲讲「闭包」', createdAt: 5, ...extra });
const asideOf = (state, turnId = 't1') => state.turns.find((turn) => turn.id === turnId).asides?.[0];

test('旁注挂在入口所在的轮次（可以不是最后一轮），缺锚点或首问时不创建', () => {
  const state = start(twoTurns());
  assert.equal(state.turns[1].asides, undefined);
  assert.deepEqual(asideOf(state), {
    id: 'a1',
    anchor: { conceptId: 'closure' },
    messages: [{ role: 'user', text: '请讲讲「闭包」' }],
    status: ASIDE_STATUS.STREAMING,
    runId: 'ar1',
    pending: '',
    createdAt: 5,
  });
  const base = twoTurns();
  assert.equal(start(base, { anchor: {} }), base);
  assert.equal(start(base, { question: '  ' }), base);
  assert.equal(start(base, { turnId: 'missing' }), base);
  // 片段截到 300 字
  const long = start(base, { anchor: { quote: '字'.repeat(400) } });
  assert.equal([...asideOf(long).anchor.quote].length, 300);
});

test('流式片段只认本次调用；收尾后迟到的片段与结果都被丢弃', () => {
  let state = start(twoTurns());
  state = reduceSession(state, { type: 'ASIDE_DELTA', turnId: 't1', asideId: 'a1', runId: 'ar1', delta: '闭包是' });
  const stale = reduceSession(state, { type: 'ASIDE_DELTA', turnId: 't1', asideId: 'a1', runId: 'old', delta: '旧' });
  assert.equal(stale, state);
  assert.equal(asideOf(state).pending, '闭包是');

  state = reduceSession(state, { type: 'ASIDE_FINISHED', turnId: 't1', asideId: 'a1', runId: 'ar1', reason: 'completed', text: '闭包是函数加环境。' });
  assert.equal(asideOf(state).status, ASIDE_STATUS.COMPLETED);
  assert.equal(asideOf(state).pending, undefined);
  assert.deepEqual(asideOf(state).messages.at(-1), { role: 'assistant', text: '闭包是函数加环境。' });

  assert.equal(reduceSession(state, { type: 'ASIDE_DELTA', turnId: 't1', asideId: 'a1', runId: 'ar1', delta: '迟到' }), state);
  assert.equal(reduceSession(state, { type: 'ASIDE_FINISHED', turnId: 't1', asideId: 'a1', runId: 'ar1', reason: 'failed' }), state);
});

test('取消、超时、失败分别记状态，丢掉流式中间态；失败只留状态码', () => {
  for (const reason of ['cancelled', 'timeout', 'failed']) {
    let state = start(twoTurns());
    state = reduceSession(state, { type: 'ASIDE_DELTA', turnId: 't1', asideId: 'a1', runId: 'ar1', delta: '半截' });
    state = reduceSession(state, { type: 'ASIDE_FINISHED', turnId: 't1', asideId: 'a1', runId: 'ar1', reason, detail: 'HTTP 401' });
    assert.equal(asideOf(state).status, reason);
    assert.equal(asideOf(state).messages.length, 1);
    assert.equal(asideOf(state).pending, undefined);
    assert.equal(asideOf(state).detail, reason === 'failed' ? 'HTTP 401' : undefined);
  }
  let state = start(twoTurns());
  state = reduceSession(state, { type: 'ASIDE_FINISHED', turnId: 't1', asideId: 'a1', runId: 'ar1', reason: 'failed', detail: 'secret body' });
  assert.equal(asideOf(state).detail, undefined);
});

test('重试只在最后一问没得到回答时可用；追问要等上一问答完，且有次数上限', () => {
  let state = start(twoTurns());
  // 进行中：不能再开一次
  assert.equal(reduceSession(state, { type: 'ASIDE_STARTED', turnId: 't1', asideId: 'a1', runId: 'x', question: '再问' }), state);
  state = reduceSession(state, { type: 'ASIDE_FINISHED', turnId: 't1', asideId: 'a1', runId: 'ar1', reason: 'timeout' });
  // 失败后：追问不行，重试可以
  assert.equal(reduceSession(state, { type: 'ASIDE_STARTED', turnId: 't1', asideId: 'a1', runId: 'x', question: '再问' }), state);
  state = reduceSession(state, { type: 'ASIDE_STARTED', turnId: 't1', asideId: 'a1', runId: 'ar2' });
  assert.equal(asideOf(state).status, ASIDE_STATUS.STREAMING);
  assert.equal(asideOf(state).runId, 'ar2');
  state = reduceSession(state, { type: 'ASIDE_FINISHED', turnId: 't1', asideId: 'a1', runId: 'ar2', reason: 'completed', text: '答' });
  // 答完：重试不行，追问可以
  assert.equal(reduceSession(state, { type: 'ASIDE_STARTED', turnId: 't1', asideId: 'a1', runId: 'x' }), state);
  for (let i = 1; i < ASIDE_MAX_QUESTIONS; i += 1) {
    state = reduceSession(state, { type: 'ASIDE_STARTED', turnId: 't1', asideId: 'a1', runId: `f${i}`, question: `追问 ${i}` });
    state = reduceSession(state, { type: 'ASIDE_FINISHED', turnId: 't1', asideId: 'a1', runId: `f${i}`, reason: 'completed', text: '答' });
  }
  assert.equal(asideOf(state).messages.filter((item) => item.role === 'user').length, ASIDE_MAX_QUESTIONS);
  assert.equal(reduceSession(state, { type: 'ASIDE_STARTED', turnId: 't1', asideId: 'a1', runId: 'over', question: '还想问' }), state);
});

function withFinishedAside() {
  let state = start(twoTurns(), { question: ASIDE_QUESTION });
  state = reduceSession(state, { type: 'ASIDE_FINISHED', turnId: 't1', asideId: 'a1', runId: 'ar1', reason: 'completed', text: ASIDE_TEXT });
  return state;
}

test('旁注不进模型上下文，旁注里的提问也不算学生原话', () => {
  const state = withFinishedAside();
  const context = JSON.stringify(buildModelContext(state.turns));
  assert.ok(!context.includes(ASIDE_TEXT));
  assert.ok(!context.includes(ASIDE_QUESTION));
  assert.ok(!collectStudentTexts(state.turns).includes(ASIDE_QUESTION));
});

test('「加进主线」新开一轮，来源 aside_request；只有学生自己写的问题算原话', () => {
  const state = withFinishedAside();
  const next = reduceSession(state, {
    type: 'ASIDE_REQUESTED_IN_MAIN',
    turnId: 't3',
    runId: 'r3',
    mode: 'socratic',
    text: '请讲讲「闭包」\n我的问题：为什么能记住变量',
    requestText: '为什么能记住变量',
  });
  const turn = next.turns.at(-1);
  assert.equal(turn.status, 'streaming');
  assert.deepEqual(turn.userMessage, { text: '请讲讲「闭包」\n我的问题：为什么能记住变量', source: 'aside_request', requestText: '为什么能记住变量' });
  assert.ok(collectStudentTexts(next.turns).includes('为什么能记住变量'));
  // 只发一次：主运行进行中再点是空操作
  assert.equal(reduceSession(next, { type: 'ASIDE_REQUESTED_IN_MAIN', turnId: 't4', runId: 'r4', text: '请讲讲「闭包」' }), next);

  const plain = reduceSession(state, { type: 'ASIDE_REQUESTED_IN_MAIN', turnId: 't3', runId: 'r3', text: '请讲讲「闭包」' });
  assert.equal(plain.turns.at(-1).userMessage.requestText, undefined);
  assert.deepEqual(collectStudentTexts(plain.turns), ['问题 t1', '问题 t2']);
});

test('「加进主线」时有待答题：暂缓并与请求一起发出', () => {
  const state = withFinishedAside();
  state.turns[1] = {
    ...state.turns[1],
    status: 'awaiting_user',
    questions: [{ id: 'q1', toolCallId: 'k1', text: '闭包捕获什么？', options: [], state: 'pending' }],
  };
  const next = reduceSession(state, { type: 'ASIDE_REQUESTED_IN_MAIN', turnId: 't3', runId: 'r3', text: '请讲讲「闭包」' });
  assert.equal(next.turns[1].questions[0].resolution, 'deferred');
  assert.match(next.turns.at(-1).userMessage.text, /^请讲讲「闭包」\n\n针对问题「闭包捕获什么？」：（学生暂未作答/);
});

test('打开历史：恢复旁注，进行中的降为中断，流式中间态丢弃；旧会话没有旁注字段', () => {
  let state = start(twoTurns());
  state = reduceSession(state, { type: 'ASIDE_DELTA', turnId: 't1', asideId: 'a1', runId: 'ar1', delta: '半截' });
  const reopened = reduceSession(createInitialState(), { type: 'OPEN_CONVERSATION', conversationId: 'c1', turns: state.turns });
  assert.deepEqual(reopened.turns[0].asides, [
    { id: 'a1', anchor: { conceptId: 'closure' }, messages: [{ role: 'user', text: '请讲讲「闭包」' }], status: 'interrupted', createdAt: 5 },
  ]);
  assert.equal('asides' in reopened.turns[1], false);
  // 中断后可以重试
  const retried = reduceSession(reopened, { type: 'ASIDE_STARTED', turnId: 't1', asideId: 'a1', runId: 'ar9' });
  assert.equal(asideOf(retried).status, ASIDE_STATUS.STREAMING);
});

test('存储白名单：旁注与 aside_request 保留，调用身份、中间态、状态码不入库', () => {
  let state = withFinishedAside();
  state = reduceSession(state, { type: 'ASIDE_STARTED', turnId: 't2', asideId: 'a2', runId: 'ar2', anchor: { quote: '第二轮' }, question: '这段什么意思' });
  state = reduceSession(state, { type: 'ASIDE_FINISHED', turnId: 't2', asideId: 'a2', runId: 'ar2', reason: 'failed', detail: 'HTTP 500' });
  state = reduceSession(state, { type: 'ASIDE_REQUESTED_IN_MAIN', turnId: 't3', runId: 'r3', text: '请讲讲「闭包」', requestText: '为什么' });
  const record = sanitizeConversation({ id: 'c1', turns: state.turns });
  assert.deepEqual(record.turns[0].asides, [
    { id: 'a1', anchor: { conceptId: 'closure' }, messages: [{ role: 'user', text: ASIDE_QUESTION }, { role: 'assistant', text: ASIDE_TEXT }], status: 'completed', createdAt: 5 },
  ]);
  assert.deepEqual(record.turns[1].asides[0].status, 'failed');
  assert.equal('detail' in record.turns[1].asides[0], false);
  assert.deepEqual(record.turns[2].userMessage, { text: '请讲讲「闭包」', source: 'aside_request', questionId: null, selectedLevel: null, requestText: '为什么' });
  assert.equal('asides' in record.turns[2], false);
  // 非法锚点、空问答整条丢弃
  const dirty = sanitizeConversation({ id: 'c1', turns: [{ ...completedTurn('t1', 'x'), asides: [{ id: 'z', anchor: {}, messages: [{ role: 'user', text: 'q' }] }, { id: 'y', anchor: { conceptId: 'a' }, messages: [] }] }] });
  assert.equal('asides' in dirty.turns[0], false);
});

test('备份往返：保存后读回，旁注仍在', () => {
  const data = new Map();
  const storage = { getItem: (key) => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)), removeItem: (key) => data.delete(key) };
  const store = createHistoryStore(storage);
  const state = withFinishedAside();
  assert.equal(store.saveConversation({ id: 'c1', turns: state.turns }).ok, true);
  const loaded = store.loadById('c1');
  assert.equal(loaded.record.turns[0].asides[0].messages[1].text, ASIDE_TEXT);
});

test('TXT：旁注列在该轮末尾', () => {
  const state = withFinishedAside();
  const text = formatConversationText({ title: '闭包', turns: state.turns });
  const first = text.indexOf('第一轮讲解');
  const aside = text.indexOf(`旁注 · 问知轩：\n${ASIDE_TEXT}`);
  assert.ok(first >= 0 && aside > first && aside < text.indexOf('第二轮讲解'));
  assert.ok(text.includes(`旁注 · 我：\n${ASIDE_QUESTION}`));
});

test('保存签名：旧轮上的旁注结束时变化，流式片段不变化', () => {
  const base = start(twoTurns());
  const streaming = reduceSession(base, { type: 'ASIDE_DELTA', turnId: 't1', asideId: 'a1', runId: 'ar1', delta: '片段' });
  assert.equal(buildSaveSignature('c1', base.turns), buildSaveSignature('c1', streaming.turns));
  const done = reduceSession(streaming, { type: 'ASIDE_FINISHED', turnId: 't1', asideId: 'a1', runId: 'ar1', reason: 'completed', text: '答' });
  assert.notEqual(buildSaveSignature('c1', streaming.turns), buildSaveSignature('c1', done.turns));
});

test('投影：旁注带状态与流式文本；讲解正文只取最近一次运行', () => {
  const state = reduceSession(start(twoTurns()), { type: 'ASIDE_DELTA', turnId: 't1', asideId: 'a1', runId: 'ar1', delta: '片段' });
  const [first, second] = projectTurns(state.turns);
  assert.equal(first.asides[0].pending, '片段');
  assert.deepEqual(second.asides, []);
  const retried = { ...state.turns[0], runId: 'new', parts: [...state.turns[0].parts, { type: 'text', partId: '0', runId: 'new', text: '重试后的讲解' }] };
  assert.equal(turnLectureText(retried), '重试后的讲解');
});

test('首问与「加进主线」的消息：程序文案；只有学生在浮窗里写的追问算原话', () => {
  assert.equal(asideQuestion({ conceptId: 'closure' }, '闭包'), '请讲讲「闭包」。');
  assert.equal(asideQuestion({ quote: '  一段\n话 ' }), '请解释这段：「一段 话」');
  assert.equal(asideQuestion({ conceptId: 'closure' }, ''), '');
  assert.equal(asideTermQuestion(' Atomic\nInteger '), '「Atomic Integer」是什么？它在这里起什么作用？');
  assert.equal(asideTermQuestion(''), '');

  const concept = { anchor: { conceptId: 'closure' }, messages: [{ role: 'user', text: '请讲讲「闭包」。' }, { role: 'assistant', text: '答' }] };
  assert.deepEqual(asideMainRequest(concept, '闭包'), { text: '请讲讲「闭包」。', requestText: '' });
  const asked = { ...concept, messages: [...concept.messages, { role: 'user', text: '为什么能记住' }, { role: 'assistant', text: '答' }] };
  assert.deepEqual(asideMainRequest(asked, '闭包'), { text: '请讲讲「闭包」。\n我的问题：为什么能记住', requestText: '为什么能记住' });
  assert.deepEqual(asideMainRequest({ anchor: { quote: '一段话' }, messages: [] }), { text: '请讲讲这段：「一段话」', requestText: '' });
});

// ────────────────────────────── hook ──────────────────────────────

const { act, create } = ReactTestRenderer;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const readSkill = (name) => readFileSync(new URL(`../../agent/skills/${name}`, import.meta.url), 'utf8');
const modes = createModes({ normal: readSkill('normal.md'), socratic: composeTeaching(readSkill('teaching-base.md'), readSkill('socratic.md')) });
const config = { endpoint: 'https://example.invalid/v1', apiKey: 'x', model: 'demo' };

const PLAN = {
  goal: '理解闭包',
  conventions: ['用 JavaScript 举例'],
  concepts: [
    { id: 'scope', name: '作用域', status: 'claimed', requires: [] },
    { id: 'closure', name: '闭包', status: 'unknown', requires: ['scope'] },
  ],
  currentConceptId: 'closure',
  nextStep: '',
};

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

/** 主运行：讲一段并更新计划，之后不结束直到被取消或手动放行。 */
function mainRunner() {
  const calls = [];
  const runner = (params) => {
    calls.push(params);
    params.onEvent({ type: 'run-started', runId: params.runId });
    params.onEvent({ type: 'text-delta', runId: params.runId, partId: '0', delta: '[闭包](#concept:closure)是函数和环境。' });
    return Promise.resolve({
      reason: 'completed',
      responseMessages: [
        { role: 'assistant', content: [
          { type: 'tool-call', toolCallId: `p${calls.length}`, toolName: 'update_learning_plan', input: {} },
          { type: 'text', text: '闭包是函数和环境。' },
        ] },
        { role: 'tool', content: [{ type: 'tool-result', toolCallId: `p${calls.length}`, toolName: 'update_learning_plan', output: { type: 'json', value: { status: 'ready', plan: PLAN } } }] },
      ],
    });
  };
  runner.calls = calls;
  return runner;
}

/** 旁路：逐段回调，手动放行或等取消。 */
function asideRunner() {
  const calls = [];
  const runner = (params) => {
    const call = { params };
    calls.push(call);
    params.onDelta('闭包');
    return new Promise((resolve) => {
      call.finish = (text) => resolve({ status: 'ok', text });
      params.abortSignal.addEventListener('abort', () => resolve({ status: 'cancelled' }), { once: true });
    });
  };
  runner.calls = calls;
  return runner;
}

test('hook：概念浮窗用主模型配置与浮窗指令，材料来自计划与该概念那一轮；之后主线请求里没有旁注', async () => {
  const runner = mainRunner();
  const aside = asideRunner();
  const view = mount({ modes, mode: 'socratic', config, runner, asidePrompt: '浮窗指令', asideRunner: aside });
  await act(async () => {
    await view.current.sendMessage('教我闭包');
  });
  const turnId = view.current.turns[0].id;
  let asideId;
  act(() => {
    asideId = view.current.askAside({ turnId, anchor: { conceptId: 'closure' }, question: '请讲讲「闭包」' });
  });
  assert.equal(typeof asideId, 'string');
  const [call] = aside.calls;
  assert.equal(call.params.system, '浮窗指令');
  assert.equal(call.params.config, config);
  const first = call.params.messages[0].content;
  assert.match(first, /理解闭包/);
  assert.match(first, /闭包\n前置概念：作用域/);
  // 讲解里的概念链接只留文字
  assert.match(first, /闭包是函数和环境/);
  assert.ok(!first.includes('#concept:'));
  assert.equal(view.current.renderedTurns[0].asides[0].pending, '闭包');

  await act(async () => {
    call.finish(ASIDE_TEXT);
  });
  assert.equal(view.current.turns[0].asides[0].status, 'completed');

  await act(async () => {
    await view.current.sendMessage('继续');
  });
  assert.ok(!JSON.stringify(runner.calls[1].messages).includes(ASIDE_TEXT));
  view.unmount();
});

test('hook：主运行进行中也能问；取消旁注不影响主运行；新会话中止旁路调用', async () => {
  let releaseMain;
  const runner = (params) => {
    params.onEvent({ type: 'run-started', runId: params.runId });
    return new Promise((resolve) => {
      releaseMain = () => resolve({ reason: 'completed', responseMessages: [{ role: 'assistant', content: [{ type: 'text', text: '讲解' }] }] });
    });
  };
  const aside = asideRunner();
  const view = mount({ modes, mode: 'socratic', config, runner, asidePrompt: 'p', asideRunner: aside });
  act(() => {
    view.current.sendMessage('教我闭包');
  });
  assert.equal(view.current.isRunning, true);
  const turnId = view.current.turns[0].id;
  let asideId;
  act(() => {
    asideId = view.current.askAside({ turnId, anchor: { quote: '一段话' }, question: '这段什么意思' });
  });
  assert.ok(asideId);
  await act(async () => {
    view.current.cancelAside({ turnId, asideId });
  });
  assert.equal(view.current.turns[0].asides[0].status, 'cancelled');
  assert.equal(aside.calls[0].params.abortSignal.aborted, true);
  assert.equal(view.current.isRunning, true);

  // 「加进主线」在主运行进行中不可用
  act(() => {
    assert.equal(view.current.requestAsideInMain({ text: '请讲讲「一段话」' }), null);
  });
  await act(async () => {
    releaseMain();
  });

  // 重试，然后切到新会话：旁路调用被中止，状态被整体替换
  act(() => {
    view.current.continueAside({ turnId, asideId });
  });
  const retry = aside.calls[1];
  act(() => view.current.newConversation());
  assert.equal(retry.params.abortSignal.aborted, true);
  assert.equal(view.current.turns.length, 0);
  view.unmount();
});
