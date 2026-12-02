/**
 * ask_question 工具：校验、幂等、重复提问、模式限制、副模型降级与异常处理。
 * 直接调用 execute，不走 SDK、不联网。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CONTEXT_MAX_LENGTH,
  QUESTION_MAX_LENGTH,
  REJECT_NEEDS_FIGURE,
  REJECT_NEEDS_SCENE,
  createAskQuestionTool,
  looksStructural,
  refersToScene,
  validateAskQuestionInput,
} from '../tools/askQuestion.js';

const OPTION_CONFIG = {
  endpoint: 'https://example.invalid/v1',
  apiKey: 'test-key-should-not-leak',
  model: 'test-model',
};

const SOCRATIC = { id: 'socratic', allowsQuestions: true };
const NORMAL = { id: 'normal', allowsQuestions: false };

const READY_OPTIONS = [
  { level: 'none', text: '没听过' },
  { level: 'basic', text: '知道一点' },
  { level: 'expert', text: '很熟' },
];

function createSpy(result) {
  const calls = [];
  const fn = async (params) => {
    calls.push(params);
    if (result instanceof Error) throw result;
    return typeof result === 'function' ? result(params) : result;
  };
  return { fn, calls };
}

function createTool({
  mode = SOCRATIC,
  optionConfig = OPTION_CONFIG,
  generateOptions = createSpy({ status: 'ready', options: READY_OPTIONS }).fn,
  getRemainingMs,
} = {}) {
  return createAskQuestionTool({
    mode,
    optionConfig,
    optionSystemPrompt: '副模型提示词',
    generateOptions,
    getRemainingMs,
  });
}

test('参考答案进入选项材料，不出现在工具结果；超长截断不拒绝', async () => {
  const seen = [];
  const askTool = createAskQuestionTool({
    mode: SOCRATIC, optionConfig: OPTION_CONFIG, optionSystemPrompt: 'p',
    generateOptions: createSpy({ status: 'ready', options: READY_OPTIONS }).fn,
    buildContext: (_context, _refs, answer) => { seen.push(answer); return { text: 'm', source: 'model' }; },
  });
  const output = await askTool.execute({ question: '题', context: '无', answer: '秘密'.repeat(2000) }, { toolCallId: 'a' });
  assert.equal(output.status, 'ready');
  assert.equal(seen[0].length, 1000);
  assert.doesNotMatch(JSON.stringify(output), /秘密/);
  assert.equal((await askTool.execute({ question: '题二', context: '无', answer: 5 }, { toolCallId: 'b' })).status, 'ready');
});

test('引用异常只忽略，不拒绝问题；未接入解析时不带引用', async () => {
  for (const refs of ['x', 1, null, ['fig-aaaaaa']]) {
    const output = await createTool().execute({ question: '题', context: '无', refs }, { toolCallId: String(refs) });
    assert.equal(output.status, 'ready');
    assert.equal('refs' in output, false);
  }
});

test('正常输入 → ready，问题 ID 由程序生成，带完整 options 与 await_user', async () => {
  const spy = createSpy({ status: 'ready', options: READY_OPTIONS });
  const askTool = createTool({ generateOptions: spy.fn });

  const result = await askTool.execute(
    { question: '你听说过闭包吗？', context: '刚讲过函数作用域' },
    { toolCallId: 'call_1' },
  );

  assert.equal(result.status, 'ready');
  assert.match(result.questionId, /^q_[0-9a-z]+$/i);
  assert.equal(result.question, '你听说过闭包吗？');
  assert.deepEqual(result.options, READY_OPTIONS);
  assert.equal(result.optionsStatus, 'ready');
  assert.equal(result.nextAction, 'await_user');

  assert.equal(spy.calls.length, 1);
  assert.equal(spy.calls[0].question, '你听说过闭包吗？');
  assert.equal(spy.calls[0].context, '刚讲过函数作用域');
});

test('去空白：问题首尾空白被裁掉，只剩空白视为非法', async () => {
  const askTool = createTool();

  const ok = await askTool.execute({ question: '  闭包是什么？  ' }, { toolCallId: 'c1' });
  assert.equal(ok.question, '闭包是什么？');

  const blank = await askTool.execute({ question: '   ' }, { toolCallId: 'c2' });
  assert.equal(blank.status, 'rejected');
  assert.equal(blank.reason, 'invalid_input');
});

test('参数非法：空 / 超长 / 未知字段 / context 超长 / 类型错误', async () => {
  const askTool = createTool();
  const cases = [
    [{}, 'invalid_input'],
    [{ question: '' }, 'invalid_input'],
    [{ question: 'x'.repeat(QUESTION_MAX_LENGTH + 1) }, 'invalid_input'],
    [{ question: '正常问题', extra: '多余字段' }, 'invalid_input'],
    [{ question: '正常问题', context: 'x'.repeat(CONTEXT_MAX_LENGTH + 1) }, 'invalid_input'],
    [{ question: 123 }, 'invalid_input'],
    [{ question: '正常问题', context: 42 }, 'invalid_input'],
  ];

  for (const [input, reason] of cases) {
    const result = await askTool.execute(input, { toolCallId: `bad_${JSON.stringify(input).length}` });
    assert.equal(result.status, 'rejected', JSON.stringify(input));
    assert.equal(result.reason, reason);
  }
});

test('同一 toolCallId 重放 → 返回上次结果，且只调一次副模型', async () => {
  const spy = createSpy({ status: 'ready', options: READY_OPTIONS });
  const askTool = createTool({ generateOptions: spy.fn });

  const first = await askTool.execute({ question: '什么是闭包？' }, { toolCallId: 'call_same' });
  const second = await askTool.execute({ question: '什么是闭包？' }, { toolCallId: 'call_same' });

  assert.equal(second, first, '应返回同一个结果对象');
  assert.equal(spy.calls.length, 1);
});

test('去重排在校验之前：同一 toolCallId 第二次传非法参数也返回第一次结果', async () => {
  const askTool = createTool();
  const first = await askTool.execute({ question: '什么是闭包？' }, { toolCallId: 'call_order' });
  const second = await askTool.execute({ question: '' }, { toolCallId: 'call_order' });

  assert.equal(first.status, 'ready');
  assert.equal(second, first);
});

test('本轮已问过相同文本（不同 toolCallId）→ duplicate_question', async () => {
  const askTool = createTool();
  const first = await askTool.execute({ question: '闭包捕获的是什么？' }, { toolCallId: 'c_a' });
  const second = await askTool.execute({ question: '  闭包捕获的是什么？  ' }, { toolCallId: 'c_b' });

  assert.equal(first.status, 'ready');
  assert.deepEqual(second, { status: 'rejected', reason: 'duplicate_question' });
});

test('一轮多个调用：各自有结果，重复文本只拒那一个', async () => {
  const askTool = createTool();
  const results = await Promise.all([
    askTool.execute({ question: '你了解作用域吗？' }, { toolCallId: 'm1' }),
    askTool.execute({ question: '你了解提升吗？' }, { toolCallId: 'm2' }),
    askTool.execute({ question: '你了解作用域吗？' }, { toolCallId: 'm3' }),
  ]);

  assert.equal(results[0].status, 'ready');
  assert.equal(results[1].status, 'ready');
  assert.deepEqual(results[2], { status: 'rejected', reason: 'duplicate_question' });
  assert.notEqual(results[0].questionId, results[1].questionId);
});

test('normal 模式 → mode_not_allowed，且不调副模型', async () => {
  const spy = createSpy({ status: 'ready', options: READY_OPTIONS });
  const askTool = createTool({ mode: NORMAL, generateOptions: spy.fn });

  const result = await askTool.execute({ question: '你懂闭包吗？' }, { toolCallId: 'n1' });
  assert.deepEqual(result, { status: 'rejected', reason: 'mode_not_allowed' });
  assert.equal(spy.calls.length, 0);
});

test('未配置副模型 → ready + unavailable + not_configured，且零请求', async () => {
  const spy = createSpy({ status: 'ready', options: READY_OPTIONS });
  const askTool = createTool({ optionConfig: {}, generateOptions: spy.fn });

  const result = await askTool.execute({ question: '你懂闭包吗？' }, { toolCallId: 'u1' });

  assert.equal(result.status, 'ready');
  assert.equal(result.optionsStatus, 'unavailable');
  assert.equal(result.errorCode, 'option_model_not_configured');
  assert.deepEqual(result.options, []);
  assert.equal(result.nextAction, 'await_user');
  assert.equal(spy.calls.length, 0);
});

test('副模型失败 → 问题仍就绪，只是候选答案不可用', async () => {
  const spy = createSpy({ status: 'unavailable', errorCode: 'option_model_failed', detail: 'timeout' });
  const askTool = createTool({ generateOptions: spy.fn });

  const result = await askTool.execute({ question: '你懂闭包吗？' }, { toolCallId: 'f1' });

  assert.equal(result.status, 'ready');
  assert.equal(result.question, '你懂闭包吗？');
  assert.equal(result.optionsStatus, 'unavailable');
  assert.equal(result.errorCode, 'option_model_failed');
  assert.equal(result.nextAction, 'await_user');
});

test('程序异常 → internal_error，且不回传异常原文', async () => {
  const boom = new Error('boom at https://secret.example/v1 with key sk-xxx');
  const spy = createSpy(boom);
  const askTool = createTool({ generateOptions: spy.fn });

  const result = await askTool.execute({ question: '你懂闭包吗？' }, { toolCallId: 'e1' });

  assert.equal(result.status, 'rejected');
  assert.equal(result.reason, 'internal_error');
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes('secret.example'), false);
  assert.equal(serialized.includes('sk-xxx'), false);
});

test('把剩余时间传给副模型服务（不超过主运行预算）', async () => {
  const spy = createSpy({ status: 'ready', options: READY_OPTIONS });
  const askTool = createTool({ generateOptions: spy.fn, getRemainingMs: () => 12_345 });

  await askTool.execute({ question: '你懂闭包吗？' }, { toolCallId: 't1' });
  assert.equal(spy.calls[0].timeoutMs, 12_345);
});

test('问题 ID 两两不同', async () => {
  const askTool = createTool();
  const ids = [];
  for (let index = 0; index < 30; index += 1) {
    const result = await askTool.execute({ question: `问题 ${index}` }, { toolCallId: `id_${index}` });
    ids.push(result.questionId);
  }
  assert.equal(new Set(ids).size, ids.length);
});

test('validateAskQuestionInput 直接可用（纯函数）', () => {
  assert.deepEqual(validateAskQuestionInput({ question: '  闭包？  ' }), {
    ok: true,
    question: '闭包？',
    context: undefined,
  });
  assert.equal(validateAskQuestionInput(null).ok, false);
  assert.equal(validateAskQuestionInput([]).ok, false);
});

test('工具对象带 description 与 inputSchema（给模型看的形状）', () => {
  const askTool = createTool();
  assert.equal(typeof askTool.description, 'string');
  assert.ok(askTool.description.includes('不要在正文里写问题'));
  assert.equal(typeof askTool.inputSchema, 'object');
});

// ────────────────────────────── 先配图（2026-12-01） ──────────────────────────────

test('looksStructural：结构词或 3 个以上数字才算', () => {
  for (const text of ['二叉搜索树依次存放这些值，查找要比较几次？', '数组里第二大的数是多少？', '依次存放 10、5、15，最大值？']) {
    assert.equal(looksStructural(text), true, text);
  }
  for (const text of ['闭包捕获的是什么？', '1 和 2 哪个大？', '用自己的话说说导数的意思']) {
    assert.equal(looksStructural(text), false, text);
  }
});

test('结构类题目本轮没图：退回一次，原样重提放行；有图或有引用直接放行；不提供 hasFigure 时不检查', async () => {
  const question = '一棵二叉搜索树依次存放 10、5、15、3、7，查找 7 要比较几次？';
  const build = (hasFigure, refs = []) =>
    createAskQuestionTool({
      mode: SOCRATIC,
      optionConfig: OPTION_CONFIG,
      optionSystemPrompt: 'p',
      generateOptions: createSpy({ status: 'ready', options: READY_OPTIONS }).fn,
      resolveRefs: () => ({ refs, unknown: [] }),
      hasFigure,
    });

  const tool = build(() => false);
  const first = await tool.execute({ question, context: '无', answer: '3 次' }, { toolCallId: 'a' });
  assert.equal(first.status, 'rejected');
  assert.equal(first.reason, REJECT_NEEDS_FIGURE);
  assert.match(first.message, /latest_figure/);
  assert.equal((await tool.execute({ question: '闭包是什么？', context: '无', answer: '无' }, { toolCallId: 'b' })).status, 'ready', '非结构题不退');
  const again = await tool.execute({ question, context: '无', answer: '3 次' }, { toolCallId: 'c' });
  assert.equal(again.status, 'ready', '同一道题只退一次');

  assert.equal((await build(() => true).execute({ question, context: '无', answer: '无' }, { toolCallId: 'd' })).status, 'ready');
  assert.equal((await build(() => false, ['fig-abc123']).execute({ question, context: '无', answer: '无' }, { toolCallId: 'e' })).status, 'ready');
  assert.equal((await build(undefined).execute({ question, context: '无', answer: '无' }, { toolCallId: 'f' })).status, 'ready');
});

// ────────────────────────────── 场景可见（2026-12-02） ──────────────────────────────

test('refersToScene：具名线程与「上面的代码」「其他代码不变」这类回指才算', () => {
  for (const text of [
    '线程 2 跳出循环后打印出来的 a，有没有可能是 0？',
    '把 volatile 加在 a 上，其他代码不变，还能保证吗？',
    '上面那段代码里 flag 的作用是什么？',
    '沿用前面的例子，结果会变吗？',
    '其余都不变，再算一次？',
  ]) {
    assert.equal(refersToScene(text), true, text);
  }
  for (const text of ['两个线程各执行 10 万次 count++，结果一定是 20 万吗？', '线程一直空转会怎样？', '线程安全是什么意思？', '线程 ID 有什么用？', '闭包捕获的是什么？']) {
    assert.equal(refersToScene(text), false, text);
  }
});

test('题干指代场景却看不到代码：退回一次，原样重提放行；题干有代码或正文已贴代码直接放行；不提供 hasSceneText 时不检查', async () => {
  const question = '线程 2 跳出循环后打印出来的 a，有没有可能是 0？';
  const build = (hasSceneText) =>
    createAskQuestionTool({
      mode: SOCRATIC,
      optionConfig: OPTION_CONFIG,
      optionSystemPrompt: 'p',
      generateOptions: createSpy({ status: 'ready', options: READY_OPTIONS }).fn,
      hasSceneText,
    });

  const tool = build(() => false);
  const first = await tool.execute({ question, context: '线程 1 写 a = 1; flag = true;', answer: '可能' }, { toolCallId: 'a' });
  assert.equal(first.status, 'rejected');
  assert.equal(first.reason, REJECT_NEEDS_SCENE);
  assert.match(first.message, /代码块/);
  assert.equal((await tool.execute({ question: '闭包是什么？', context: '无', answer: '无' }, { toolCallId: 'b' })).status, 'ready', '不指代场景的题不退');
  assert.equal((await tool.execute({ question, context: '无', answer: '可能' }, { toolCallId: 'c' })).status, 'ready', '同一道题只退一次');

  const inline = '线程 1 执行 `a = 1; flag = true;`，线程 2 空转等 `flag` 后打印 `a`，可能是 0 吗？';
  assert.equal((await build(() => false).execute({ question: inline, context: '无', answer: '无' }, { toolCallId: 'd' })).status, 'ready');
  assert.equal((await build(() => true).execute({ question, context: '无', answer: '无' }, { toolCallId: 'e' })).status, 'ready');
  assert.equal((await build(undefined).execute({ question, context: '无', answer: '无' }, { toolCallId: 'f' })).status, 'ready');
});

test('字段描述写明 context 学生看不到、代码要写进题干', () => {
  const tool = createAskQuestionTool({ mode: SOCRATIC });
  const schema = tool.inputSchema.jsonSchema;
  assert.match(schema.properties.context.description, /学生看不到/);
  assert.match(schema.properties.question.description, /代码块/);
});
