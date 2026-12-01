/**
 * 教学方式：切换只影响之后的轮次、「继续」的原子续轮、重试沿用原方式、存储与备份往返。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React from 'react';
import ReactTestRenderer from 'react-test-renderer';

import { composeTeaching, createModes } from '../../agent/modes.js';
import { useChatSession } from '../../hooks/useChatSession.js';
import { buildSaveSignature } from '../../pages/AgentChatPage/useConversationHistory.js';
import { formatConversationText } from '../conversationText.js';
import {
  CONTINUE_TEXT,
  continueMessage,
  collectStudentTexts,
  createInitialState,
  deriveViewState,
  projectTurns,
  reduceSession,
} from '../conversationState.js';
import { createDataBackup, importDataBackup } from '../dataBackup.js';
import { createHistoryStore, sanitizeConversation } from '../historyStore.js';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const { act, create } = ReactTestRenderer;

const reduce = (state, ...actions) => actions.reduce(reduceSession, state);
const style = (teachingStyle) => ({ type: 'CHANGE_TEACHING_STYLE', teachingStyle });
const send = (n) => ({ type: 'SEND_MESSAGE', conversationId: 'c1', text: `输入${n}`, turnId: `t${n}`, runId: `r${n}` });
const finish = (n, reason = 'completed') => ({ type: 'RUN_FINISHED', runId: `r${n}`, reason, responseMessages: [] });
const ask = (n, id) => ({
  type: 'TOOL_COMPLETED', runId: `r${n}`, toolCallId: `call-${id}`, toolName: 'ask_question',
  output: { status: 'ready', nextAction: 'await_user', questionId: id, question: `题${id}`, options: [] },
});
const goOn = (n) => ({ type: 'CONTINUE_TEACHING', turnId: `t${n}`, runId: `r${n}` });
const start = () => createInitialState({ mode: 'socratic' });
const stylesOf = (state) => state.turns.map((turn) => turn.teachingStyle);

test('切换只影响之后新建的轮次：生成中、待答、失败后都可切', () => {
  let state = reduce(start(), send(1), style('direct'));
  assert.deepEqual(stylesOf(state), [undefined]);
  assert.equal(deriveViewState(state).styleChangePending, true);
  assert.equal(deriveViewState(state).canContinue, false, '生成中不能继续');

  state = reduce(state, ask(1, 'q1'), finish(1, 'awaiting_user'));
  assert.equal(state.turns[0].questions[0].state, 'pending', '待答题保留');
  assert.equal(deriveViewState(state).styleChangePending, true);
  state = reduce(state, { type: 'SUBMIT_ANSWER', questionId: 'q1', answer: '答', turnId: 't2', runId: 'r2' });
  assert.deepEqual(stylesOf(state), [undefined, 'direct']);

  state = reduce(state, finish(2, 'failed'), style(null));
  assert.deepEqual(stylesOf(state), [undefined, 'direct']);
  state = reduce(state, send(3));
  assert.deepEqual(stylesOf(state), [undefined, 'direct', undefined]);
});

test('各入口新建的轮次都带会话方式；重复选择与未知值不产生脏字段', () => {
  const direct = reduce(start(), style('direct'));
  assert.equal(reduceSession(direct, style('direct')), direct);
  assert.equal('teachingStyle' in reduce(direct, style('lecture')), false);
  const plain = start();
  assert.equal(reduceSession(plain, style(undefined)), plain);

  const waiting = reduce(direct, send(1), ask(1, 'q1'), finish(1, 'awaiting_user'));
  const next = { turnId: 't2', runId: 'r2' };
  for (const action of [
    { type: 'SKIP_QUESTION', questionId: 'q1', ...next },
    { type: 'EXPLAIN_QUESTION', questionId: 'q1', ...next },
    { type: 'REQUEST_PLAN_CHANGE', text: '调整', ...next },
    goOn(2),
  ]) {
    assert.equal(reduceSession(waiting, action).turns[1].teachingStyle, 'direct', action.type);
  }
});

test('重试改用当前方式（ADR-008）；取消不改变会话方式', () => {
  let state = reduce(start(), style('direct'), send(1), { type: 'CANCEL_RUN', runId: 'r1' });
  assert.equal(state.teachingStyle, 'direct');
  state = reduce(state, style(null), { type: 'RETRY_LAST_TURN', runId: 'r9' });
  assert.equal('teachingStyle' in state.turns[0], false);
  assert.equal(state.teachingStyle, undefined);
});

test('继续：已答的题进入汇总，待答题暂缓，双击只生效一次', () => {
  const waiting = reduce(
    start(), style('direct'), send(1), ask(1, 'q1'), ask(1, 'q2'), finish(1, 'awaiting_user'),
    { type: 'SUBMIT_ANSWER', questionId: 'q1', answer: '我的答案', turnId: 'x', runId: 'x' },
  );
  assert.equal(deriveViewState(waiting).canContinue, true);
  const next = reduceSession(waiting, goOn(2));
  assert.equal(next.turns.length, 2);
  assert.equal(next.turns[0].status, 'completed');
  assert.deepEqual(next.turns[0].questions.map((item) => item.resolution), [undefined, 'deferred']);
  assert.equal(next.turns[1].userMessage.source, 'continue');
  assert.match(next.turns[1].userMessage.text, /^请继续讲下一步。\n\n针对问题「题q1」，我的回答是：我的答案[^]*题q2」：（学生暂未作答/);
  assert.equal(reduceSession(next, goOn(3)), next);
  assert.deepEqual(collectStudentTexts(next.turns), ['输入1', '我的答案'], '继续不算学生原话');
  assert.equal(projectTurns(next.turns)[1].userSource, 'continue');
});

test('继续：没有待答题时不重复旧答案；追问、空会话、缺身份时是空操作', () => {
  const done = reduce(start(), send(1), finish(1));
  assert.equal(reduceSession(done, goOn(2)), done);
  const direct = reduce(done, style('direct'));
  assert.equal(reduceSession(direct, goOn(2)).turns[1].userMessage.text, CONTINUE_TEXT);
  assert.equal(reduceSession(direct, { ...goOn(2), runId: '' }), direct);
  const empty = reduce(start(), style('direct'));
  assert.equal(reduceSession(empty, goOn(1)), empty);
});

test('继续：附上计划里下一个没讲过的概念；都讲过时只发固定文案', () => {
  const planTurn = (id, currentConceptId) => ({
    id, status: 'completed', parts: [], questions: [],
    modelMessages: [
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: id, toolName: 'update_learning_plan', input: {} }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: id, toolName: 'update_learning_plan', output: { type: 'json', value: { status: 'ready', plan: {
        goal: 'g', conventions: [], nextStep: '', currentConceptId,
        concepts: ['甲', '乙', '丙'].map((name, index) => ({ id: `c${index}`, name, status: 'unknown', requires: [] })),
      } } } }] },
    ],
  });
  assert.equal(continueMessage([]), CONTINUE_TEXT);
  assert.equal(continueMessage([planTurn('a', 'c0')]), `${CONTINUE_TEXT}按计划，下一个没讲过的概念是「乙」。`);
  assert.equal(continueMessage([planTurn('a', 'c0'), planTurn('b', 'c2')]), `${CONTINUE_TEXT}按计划，下一个没讲过的概念是「乙」。`, '跳过的概念仍算没讲过');
  assert.equal(continueMessage([planTurn('a', 'c0'), planTurn('b', 'c1'), planTurn('c', 'c2')]), CONTINUE_TEXT);

  const state = reduce(createInitialState({ mode: 'socratic' }), style('direct'), send(1), finish(1));
  const withPlan = { ...state, turns: [{ ...state.turns[0], modelMessages: planTurn('a', 'c0').modelMessages }] };
  const next = reduceSession(withPlan, goOn(2));
  assert.match(next.turns[1].userMessage.text, /「乙」/);
  assert.equal(projectTurns(next.turns)[1].userSource, 'continue');
  assert.deepEqual(collectStudentTexts(next.turns), ['输入1']);
});

test('打开会话：按记录恢复，不继承前一会话的方式', () => {
  const direct = reduce(start(), style('direct'), send(1), finish(1));
  const open = (teachingStyle) =>
    reduceSession(direct, { type: 'OPEN_CONVERSATION', conversationId: 'c2', mode: 'socratic', teachingStyle, turns: direct.turns });
  assert.equal(open('direct').teachingStyle, 'direct');
  assert.equal(open(undefined).teachingStyle, undefined);
  assert.equal(open('x').teachingStyle, undefined);
  assert.deepEqual(stylesOf(open(undefined)), ['direct']);
});

test('存储与备份往返保持方式；未知值清洗为追问；旧记录不多出字段', () => {
  const state = reduce(start(), style('direct'), send(1), finish(1), goOn(2), finish(2));
  const map = new Map();
  const memory = (target) => ({
    getItem: (key) => target.get(key) ?? null,
    setItem: (key, value) => target.set(key, value),
    removeItem: (key) => target.delete(key),
  });
  const storage = memory(map);
  createHistoryStore(storage).saveConversation({ id: 'c1', mode: 'socratic', teachingStyle: state.teachingStyle, turns: state.turns });
  const target = memory(new Map());
  assert.equal(importDataBackup(target, JSON.stringify(createDataBackup(storage).backup)).ok, true);
  const { record } = createHistoryStore(target).loadById('c1');
  assert.equal(record.teachingStyle, 'direct');
  assert.deepEqual(stylesOf(record), ['direct', 'direct']);
  assert.equal(record.turns[1].userMessage.source, 'continue');

  const dirty = sanitizeConversation({ id: 'c', teachingStyle: 'x', turns: [{ id: 't', teachingStyle: 1, status: 'completed' }] });
  assert.equal('teachingStyle' in dirty, false);
  assert.equal('teachingStyle' in dirty.turns[0], false);
});

test('保存签名计入会话方式', () => {
  const { turns } = reduce(start(), send(1), finish(1));
  assert.notEqual(buildSaveSignature('c1', turns, 'direct'), buildSaveSignature('c1', turns));
  assert.equal(buildSaveSignature('c1', turns, null), buildSaveSignature('c1', turns, undefined));
});

test('TXT：继续只写标签，上一轮的实际回答照常写出', () => {
  const state = reduce(
    start(), style('direct'), send(1), ask(1, 'q1'), ask(1, 'q2'), finish(1, 'awaiting_user'),
    { type: 'SUBMIT_ANSWER', questionId: 'q1', answer: '我的答案', turnId: 'x', runId: 'x' }, goOn(2),
  );
  const text = formatConversationText({ turns: state.turns }, { goOn: 'Continue' });
  assert.match(text, /我：\nContinue/);
  assert.equal(text.split('我的答案').length, 2, '只出现一次');
  assert.doesNotMatch(text, /针对问题|请继续讲/);
});

// ── hook ──
const readSkill = (name) => readFileSync(new URL(`../../agent/skills/${name}`, import.meta.url), 'utf8');
const base = readSkill('teaching-base.md');
const modes = createModes({
  normal: readSkill('normal.md'),
  socratic: composeTeaching(base, readSkill('socratic.md')),
  direct: composeTeaching(base, readSkill('direct.md')),
});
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
  return box;
}

test('hook：运行取该轮方式，切换不发请求，重试用当前方式，新会话回到追问', async () => {
  const calls = [];
  const reasons = ['completed', 'failed', 'completed', 'completed'];
  const runner = async (params) => {
    calls.push(params);
    return { reason: reasons[calls.length - 1], responseMessages: [], error: null };
  };
  const box = mount({ modes, mode: 'socratic', config, runner });
  const { socratic } = modes;

  await act(async () => { await box.session.sendMessage('开始'); });
  assert.equal(calls[0].mode, socratic);

  await act(async () => { box.session.changeTeachingStyle('direct'); });
  assert.equal(calls.length, 1);
  assert.equal(box.session.teachingStyle, 'direct');
  assert.equal(box.session.canContinue, true);

  await act(async () => {
    const first = box.session.continueTeaching();
    assert.equal(box.session.continueTeaching(), null, '双击只发一次');
    await first;
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].mode, socratic.styles.direct);
  assert.equal(calls[1].messages.at(-1).content, CONTINUE_TEXT, '没有计划时只发固定文案');
  assert.deepEqual(calls[1].studentTexts, ['开始']);

  await act(async () => { box.session.changeTeachingStyle(null); });
  await act(async () => { await box.session.retryLastTurn(); });
  assert.equal(calls[2].mode, socratic, '重试用当前方式（ADR-008）');
  await act(async () => { await box.session.sendMessage('追问'); });
  assert.equal(calls[3].mode, socratic);

  await act(async () => { box.session.changeTeachingStyle('direct'); });
  await act(async () => { box.session.newConversation(); });
  assert.equal(box.session.teachingStyle, null);
  act(() => box.renderer.unmount());
});

test('hook：生成中切换不影响当前运行；方式没有装配时以失败收尾', async () => {
  let release;
  const calls = [];
  const runner = (params) => {
    calls.push(params);
    return new Promise((resolve) => { release = () => resolve({ reason: 'completed', responseMessages: [] }); });
  };
  const box = mount({ modes, mode: 'socratic', config, runner });
  let run;
  act(() => { run = box.session.sendMessage('开始'); });
  act(() => { box.session.changeTeachingStyle('direct'); });
  assert.equal(box.session.styleChangePending, true);
  await act(async () => { release(); await run; });
  assert.equal(calls.length, 1);
  assert.equal(box.session.turns[0].teachingStyle, undefined);
  assert.equal(box.session.styleChangePending, false);
  act(() => box.renderer.unmount());

  const bare = mount({ modes: createModes({ normal: 'n', socratic: 's' }), mode: 'socratic', config, runner });
  act(() => { bare.session.changeTeachingStyle('direct'); });
  await act(async () => { await bare.session.sendMessage('x'); });
  assert.equal(bare.session.turns[0].status, 'failed');
  act(() => bare.renderer.unmount());
});
