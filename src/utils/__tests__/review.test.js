/**
 * 复盘（V3）：校验与清洗（概念、图、作答编号、照抄原话）、恢复、材料来源与组装、生成服务、
 * reducer（替换旧份、不进上下文、不改计划）、存储白名单与保存签名，以及 hook。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';

import { copiesStudent, longestCommonRun, normalizeReview, REVIEW_COPY_LIMIT, restoreReview } from '../../agent/review.js';
import { buildReviewMaterial, generateReview } from '../../agent/services/generateReview.js';
import {
  buildModelContext,
  buildReviewSource,
  createInitialState,
  projectLearningPlan,
  reduceSession,
} from '../conversationState.js';
import { sanitizeConversation } from '../historyStore.js';
import { buildSaveSignature } from '../../pages/AgentChatPage/useConversationHistory.js';
import { composeTeaching, createModes } from '../../agent/modes.js';
import { useChatSession } from '../../hooks/useChatSession.js';

// ────────────────────────────── 夹具 ──────────────────────────────

const PLAN = (current, statuses = {}) => ({
  goal: '理解闭包',
  conventions: ['用 JavaScript 举例'],
  concepts: [
    { id: 'scope', name: '作用域', status: statuses.scope ?? 'claimed', requires: [] },
    { id: 'closure', name: '闭包', status: statuses.closure ?? 'unknown', requires: ['scope'] },
    { id: 'counter', name: '计数器', status: 'unknown', requires: ['closure'] },
  ],
  currentConceptId: current,
  nextStep: '',
});

const STUDENT_WRONG = '我以为函数执行完以后里面的变量就全部被销毁了所以内部函数读不到';

function turn(id, { current, userText, source = 'input', questions = [], figure, text = `第 ${id} 轮讲解` }) {
  const runId = `run-${id}`;
  const plan = current ? PLAN(current) : null;
  const planOutput = plan ? { status: 'ready', plan } : null;
  const figureOutput = figure ? { status: 'ready', refId: figure, title: `图${id}` } : null;
  return {
    id,
    runId,
    modeSnapshot: 'socratic',
    status: 'completed',
    userMessage: { text: userText ?? `问题 ${id}`, source },
    modelMessages: [
      ...(plan ? [
        { role: 'assistant', content: [{ type: 'tool-call', toolCallId: `p-${id}`, toolName: 'update_learning_plan', input: {} }] },
        { role: 'tool', content: [{ type: 'tool-result', toolCallId: `p-${id}`, toolName: 'update_learning_plan', output: { type: 'json', value: planOutput } }] },
      ] : []),
      { role: 'assistant', content: [{ type: 'text', text }] },
    ],
    parts: [
      ...(plan ? [{ type: 'tool', toolCallId: `p-${id}`, toolName: 'update_learning_plan', runId, status: 'completed', output: planOutput }] : []),
      ...(figure ? [{ type: 'tool', toolCallId: `f-${id}`, toolName: 'visualize', runId, status: 'completed', output: figureOutput }] : []),
      { type: 'text', partId: '0', runId, text },
    ],
    questions,
    error: null,
    errorKind: null,
    contextUsage: null,
    usageModel: null,
  };
}

const q = (id, extra) => ({ id, toolCallId: id, text: `题 ${id}`, options: [], refs: [], answer: null, selectedLevel: null, state: 'pending', ...extra });

function turns() {
  return [
    turn('t1', { current: 'scope', userText: '教我闭包', figure: 'fig-aaaaaa', questions: [q('k1', { state: 'answered', answer: '函数里的变量外面看不到' })] }),
    turn('t2', {
      current: 'closure',
      userText: '作用域我懂了',
      figure: 'fig-bbbbbb',
      questions: [
        q('k2', { state: 'answered', answer: STUDENT_WRONG }),
        q('k3', { state: 'answered', answer: '因为环境被保留', selectedLevel: 'basic' }),
        q('k4', { state: 'skipped', resolution: 'explain' }),
        q('k5', { state: 'skipped', resolution: 'superseded' }),
      ],
    }),
  ];
}

const stateWith = (list = turns()) => ({ ...createInitialState({ conversationId: 'c1', mode: 'socratic' }), turns: list });

const MODEL_REVIEW = {
  summary: '学完了作用域与闭包，闭包的“环境被保留”还需用自己的话说明。',
  concepts: [
    {
      conceptId: 'closure',
      conclusion: '闭包是函数和它定义时所在环境的组合。',
      steps: ['外层函数返回内部函数', '内部函数仍引用外层变量'],
      figureRefs: ['fig-bbbbbb', 'fig-zzzzzz'],
      misconceptions: [
        { paraphrase: '曾以为外层函数返回后局部变量随之消失，其实被内部函数引用的环境会保留。', answerNumbers: [4] },
        { paraphrase: '编号不存在的误解', answerNumbers: [99] },
        { paraphrase: STUDENT_WRONG, answerNumbers: [4] },
      ],
      openPoints: ['还没用自己的话说明环境为什么被保留'],
    },
    { conceptId: 'scope', conclusion: '变量在声明它的作用域里可见。', steps: ['内层能看到外层'], figureRefs: ['fig-aaaaaa'], misconceptions: [], openPoints: [] },
    { conceptId: 'counter', conclusion: '没讲过的概念', steps: [], figureRefs: [], misconceptions: [], openPoints: [] },
    { conceptId: 'scope', conclusion: '重复', steps: [], figureRefs: [], misconceptions: [], openPoints: [] },
  ],
};

// ────────────────────────────── 校验 ──────────────────────────────

test('照抄检查：忽略空白后逐字重合超过 20 字算照抄，20 字以内不算', () => {
  const original = '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥';
  assert.equal(longestCommonRun(original, `转述：${original.slice(0, 20)}。`), 20);
  assert.equal(copiesStudent(`转述：${original.slice(0, REVIEW_COPY_LIMIT)}`, [original]), false);
  assert.equal(copiesStudent(`转述：${original.slice(0, REVIEW_COPY_LIMIT + 1)}`, [original]), true);
  assert.equal(longestCommonRun('a b c', 'abc'), 3);
  assert.equal(copiesStudent('任何文字', []), false);
});

test('模型输出清洗：只留讲过的概念且按计划排；未知图与作答编号丢弃；照抄原话的误解丢弃', () => {
  const source = buildReviewSource(stateWith().turns);
  const answers = new Map(source.answers.map((answer) => [answer.number, answer]));
  const result = normalizeReview(MODEL_REVIEW, {
    conceptIds: source.concepts.map((concept) => concept.id),
    figureIds: source.figureIds,
    answers,
    studentTexts: source.answers.filter((answer) => answer.kind === 'written' || answer.kind === 'input').map((answer) => answer.text),
  });
  assert.deepEqual(result.concepts.map((item) => item.conceptId), ['scope', 'closure']);
  const closure = result.concepts[1];
  assert.deepEqual(closure.figures, ['fig-bbbbbb']);
  assert.equal(closure.misconceptions.length, 1);
  assert.deepEqual(closure.misconceptions[0].sources, [{ turnId: 't2', questionId: 'k2' }]);
  assert.deepEqual(result.dropped, { concepts: 2, figures: 1, misconceptions: 1, copied: 1 });

  assert.equal(normalizeReview({ ...MODEL_REVIEW, summary: '' }, { conceptIds: ['scope'] }), null);
  assert.equal(normalizeReview({ summary: '有总结', concepts: [{ conceptId: 'x', conclusion: 'y' }] }, { conceptIds: ['scope'] }), null);
  assert.equal(normalizeReview('x', {}), null);
});

test('恢复已存复盘：结构逐项校验，坏条目丢弃，缺总结或概念为 null', () => {
  const restored = restoreReview({
    createdAt: 5,
    afterTurnId: 't2',
    summary: '总结',
    concepts: [
      { conceptId: 'scope', conclusion: '结论', steps: ['一', 3, ''], figures: ['fig-aaaaaa', 'bad'], misconceptions: [{ text: '转述', sources: [{ turnId: 't1', questionId: 'k1' }, { x: 1 }] }, { text: '无来源', sources: [] }], openPoints: ['点'] },
      { conceptId: 'bad id!', conclusion: '结论' },
      { conceptId: 'closure', conclusion: '' },
    ],
  });
  assert.deepEqual(restored, {
    createdAt: 5,
    afterTurnId: 't2',
    summary: '总结',
    concepts: [{ conceptId: 'scope', conclusion: '结论', steps: ['一'], figures: ['fig-aaaaaa'], misconceptions: [{ text: '转述', sources: [{ turnId: 't1', questionId: 'k1' }] }], openPoints: ['点'] }],
  });
  assert.equal(restoreReview({ summary: '', concepts: [] }), null);
  assert.equal(restoreReview(null), null);
});

// ────────────────────────────── 材料 ──────────────────────────────

test('材料来源：作答按时间编号并区分种类；消息算到之前的概念，题目和图算到这一轮的；作废与待答不算', () => {
  const source = buildReviewSource(stateWith().turns, [
    { id: 'z', createdAt: 1, submittedAt: 2, questions: [], answers: [], results: [{ conceptId: 'scope', correct: 2, total: 2 }] },
  ]);
  assert.deepEqual(
    source.answers.map((answer) => [answer.number, answer.kind, answer.conceptId, answer.source.questionId ?? null]),
    [
      [1, 'input', '', null],
      [2, 'written', 'scope', 'k1'],
      [3, 'input', 'scope', null],
      [4, 'written', 'closure', 'k2'],
      [5, 'picked', 'closure', 'k3'],
      [6, 'explain', 'closure', 'k4'],
    ],
  );
  // 第二轮开头的消息在当前概念切到闭包之前，算到作用域
  assert.equal(source.answers[2].text, '作用域我懂了');
  assert.deepEqual(source.concepts.map((concept) => [concept.id, concept.figures.map((item) => item.refId), concept.lecture]), [
    ['scope', ['fig-aaaaaa'], '第 t1 轮讲解'],
    ['closure', ['fig-bbbbbb'], '第 t2 轮讲解'],
  ]);
  assert.deepEqual(source.concepts[0].quiz, { correct: 2, total: 2 });
  assert.deepEqual(source.concepts[1].requires, ['作用域']);
  assert.equal(buildReviewSource([turn('x', {})]), null);
});

test('材料组装：含概念 id、状态、前置、小测、图编号与作答种类；不含链接；超预算时保留最近的作答', () => {
  const source = buildReviewSource(stateWith().turns);
  const material = buildReviewMaterial(source);
  assert.match(material, /【概念】闭包（id：closure；目前：未学；前置：作用域）/);
  assert.match(material, /相关的图：「图t2」（refId：fig-bbbbbb）/);
  assert.match(material, /作答 5（点选候选答案（不是学生自己写的） · 闭包）/);
  assert.match(material, /作答 6（跳过并请求直接讲解 · 闭包）\n题目：题 k4/);
  assert.ok(!material.includes('#concept:'));

  const many = { ...source, answers: Array.from({ length: 80 }, (_, i) => ({ number: i + 1, kind: 'written', conceptId: 'scope', question: '题'.repeat(100), text: '答'.repeat(200) })) };
  const cut = buildReviewMaterial(many);
  assert.ok([...cut].length <= 8000, `${[...cut].length}`);
  assert.match(cut, /较早的 \d+ 条因篇幅省略/);
  assert.match(cut, /作答 80（/);
  assert.ok(!/作答 1（/.test(cut));
});

// ────────────────────────────── 服务 ──────────────────────────────

test('生成服务：强制提交工具、复盘指令与材料；输出经校验，带丢弃统计；不合格为 invalid', async () => {
  const source = buildReviewSource(stateWith().turns);
  let body;
  const respond = (args) =>
    new Response(
      JSON.stringify({
        id: 'x', object: 'chat.completion', created: 0, model: 'm',
        choices: [{ index: 0, message: { role: 'assistant', content: '', tool_calls: [{ id: 'c', type: 'function', function: { name: 'submit_review', arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls' }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  const config = { endpoint: 'https://example.invalid/v1', apiKey: 'k', model: 'm' };
  const ok = await generateReview({
    config,
    system: '复盘指令',
    source,
    baseFetch: async (_url, init) => {
      body = JSON.parse(init.body);
      return respond(MODEL_REVIEW);
    },
  });
  assert.equal(body.tool_choice.function.name, 'submit_review');
  assert.equal(body.messages[0].content, '复盘指令');
  assert.match(body.messages[1].content, /【学生作答】/);
  assert.equal(ok.status, 'ok');
  assert.equal(ok.review.concepts.length, 2);
  assert.equal(ok.dropped.copied, 1);
  assert.equal(ok.review.dropped, undefined);

  const bad = await generateReview({ config, system: 's', source, baseFetch: async () => respond({ summary: '', concepts: [] }) });
  assert.equal(bad.status, 'invalid');
});

// ────────────────────────────── reducer 与存储 ──────────────────────────────

const REVIEW = { summary: '总结', concepts: [{ conceptId: 'scope', conclusion: '结论', steps: [], figures: [], misconceptions: [{ text: '转述', sources: [{ turnId: 't1', questionId: 'k1' }] }], openPoints: [] }] };

test('保存复盘：只留最新一份、记下材料截止的轮次；不改计划、不进模型上下文', () => {
  const base = stateWith();
  const first = reduceSession(base, { type: 'REVIEW_CREATED', review: REVIEW, createdAt: 10, afterTurnId: 't1' });
  assert.equal(first.review.afterTurnId, 't1');
  const second = reduceSession(first, { type: 'REVIEW_CREATED', review: { ...REVIEW, summary: '新的' }, createdAt: 20, afterTurnId: 'gone' });
  assert.equal(second.review.summary, '新的');
  assert.equal(second.review.afterTurnId, 't2', '截止轮不存在时取最新一轮');
  assert.equal(reduceSession(second, { type: 'REVIEW_CREATED', review: { summary: '' }, createdAt: 30 }), second, '不合格的不替换');
  assert.deepEqual(projectLearningPlan(second.turns), projectLearningPlan(base.turns));
  assert.ok(!JSON.stringify(buildModelContext(second.turns)).includes('新的'));
  assert.deepEqual(second.turns, base.turns);
});

test('打开历史与存储白名单：复盘恢复与保留；旧会话没有复盘；保存签名随复盘变化', () => {
  const state = reduceSession(stateWith(), { type: 'REVIEW_CREATED', review: REVIEW, createdAt: 10, afterTurnId: 't2' });
  const clean = sanitizeConversation(JSON.parse(JSON.stringify({ id: 'c1', mode: 'socratic', turns: state.turns, review: { ...state.review, extra: 'x' } })));
  assert.deepEqual(clean.review, state.review);
  assert.equal(sanitizeConversation({ id: 'c2', turns: [] }).review, undefined);
  const opened = reduceSession(createInitialState(), { type: 'OPEN_CONVERSATION', conversationId: 'c1', turns: clean.turns, review: clean.review });
  assert.deepEqual(opened.review, state.review);
  assert.equal(reduceSession(createInitialState(), { type: 'OPEN_CONVERSATION', turns: [] }).review, undefined);
  assert.notEqual(buildSaveSignature('c1', state.turns, undefined, undefined, state.review), buildSaveSignature('c1', state.turns));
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

const runner = (params) => {
  params.onEvent({ type: 'run-started', runId: params.runId });
  const plan = PLAN('scope');
  return Promise.resolve({
    reason: 'completed',
    responseMessages: [
      { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'p1', toolName: 'update_learning_plan', input: {} }, { type: 'text', text: '讲解' }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'p1', toolName: 'update_learning_plan', output: { type: 'json', value: { status: 'ready', plan } } }] },
    ],
  });
};

test('hook：复盘用主模型配置与复盘指令，材料来自当前会话；失败可重试；换会话时结果丢弃；之后的主线请求不含复盘', async () => {
  const calls = [];
  const pending = [];
  const reviewRunner = (params) => {
    calls.push(params);
    return new Promise((resolve) => {
      pending.push(resolve);
      params.abortSignal.addEventListener('abort', () => resolve({ status: 'cancelled' }), { once: true });
    });
  };
  const mainCalls = [];
  const view = mount({ modes, mode: 'socratic', config, runner: (p) => { mainCalls.push(p); return runner(p); }, reviewPrompt: '复盘指令', reviewRunner });
  await act(async () => {
    await view.current.sendMessage('教我闭包');
  });

  let first;
  act(() => {
    first = view.current.createReview();
  });
  assert.equal(view.current.reviewStatus.status, 'generating');
  assert.equal(calls[0].system, '复盘指令');
  assert.equal(calls[0].config, config);
  assert.deepEqual(calls[0].source.concepts.map((concept) => concept.id), ['scope']);
  await act(async () => {
    assert.equal(await view.current.createReview(), false, '生成中再点是空操作');
    pending[0]({ status: 'failed', detail: 'HTTP 500' });
    await first;
  });
  assert.deepEqual(view.current.reviewStatus, { status: 'failed', reason: 'failed' });

  let second;
  act(() => {
    second = view.current.createReview();
  });
  await act(async () => {
    pending[1]({ status: 'ok', review: REVIEW });
    assert.equal(await second, true);
  });
  assert.equal(view.current.review.summary, '总结');
  assert.equal(view.current.review.afterTurnId, view.current.turns[0].id);

  await act(async () => {
    await view.current.sendMessage('继续');
  });
  assert.ok(!JSON.stringify(mainCalls[1].messages).includes('转述'));

  let third;
  act(() => {
    third = view.current.createReview();
  });
  act(() => view.current.newConversation());
  await act(async () => {
    pending[2]({ status: 'ok', review: { ...REVIEW, summary: '旧会话的' } });
    await third;
  });
  assert.equal(view.current.review, null);
  view.unmount();
});
