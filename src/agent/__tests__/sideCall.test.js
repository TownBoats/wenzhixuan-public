/**
 * 旁路调用服务：流式纯文本与结构化输出的成功、取消、超时、请求失败、输出不合格；
 * 推理内容不进返回值。使用 MockLanguageModelV3 与假 fetch，不联网。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { MockLanguageModelV3, simulateReadableStream } from 'ai/test';

import {
  SIDE_CANCELLED,
  SIDE_FAILED,
  SIDE_INVALID,
  SIDE_OK,
  SIDE_TIMEOUT,
  generateStructured,
  needsThinkingOff,
  streamAside,
} from '../services/sideCall.js';
import {
  ASIDE_CONTEXT_MAX_CHARS,
  buildAsideMaterial,
  buildAsideMessages,
  normalizeQuote,
  stripReferenceLinks,
} from '../services/conceptAside.js';

const CONFIG = { endpoint: 'https://example.invalid/v1', apiKey: 'test-key-should-not-leak', model: 'test-model' };
const USAGE = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 5, text: 5, reasoning: 0 },
};
const finish = (unified = 'stop') => ({ type: 'finish', finishReason: { unified, raw: unified }, usage: USAGE });
const MESSAGES = [{ role: 'user', content: '请讲讲「闭包」' }];

function streamModel(chunks, { delayMs } = {}) {
  return new MockLanguageModelV3({
    doStream: async () => ({
      stream: simulateReadableStream({ chunks, ...(delayMs ? { chunkDelayInMs: delayMs } : {}) }),
    }),
  });
}

/** 永不结束的流：只有取消或超时能让它停下。 */
function hangingModel() {
  return new MockLanguageModelV3({
    doStream: async () => ({
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue({ type: 'text-start', id: 't' });
          controller.enqueue({ type: 'text-delta', id: 't', delta: '先说' });
        },
      }),
    }),
  });
}

// ────────────────────────────── streamAside ──────────────────────────────

test('streamAside：成功时逐段回调正文，返回完整文本；推理内容不出现', async () => {
  const deltas = [];
  const model = streamModel([
    { type: 'reasoning-start', id: 'r' },
    { type: 'reasoning-delta', id: 'r', delta: '内部推理不该外泄' },
    { type: 'reasoning-end', id: 'r' },
    { type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', delta: '闭包是' },
    { type: 'text-delta', id: 't', delta: '函数和它的词法环境。' },
    { type: 'text-end', id: 't' },
    finish(),
  ]);
  const result = await streamAside({ callId: 'c1', config: CONFIG, system: 's', messages: MESSAGES, model, onDelta: (d) => deltas.push(d) });
  assert.deepEqual(result, { status: SIDE_OK, text: '闭包是函数和它的词法环境。' });
  assert.deepEqual(deltas, ['闭包是', '函数和它的词法环境。']);
  assert.ok(!JSON.stringify(result).includes('内部推理'));
  // 无工具：请求里不带 tools
  assert.equal(model.doStreamCalls[0].tools, undefined);
});

test('streamAside：取消返回 cancelled，与超时分开', async () => {
  const controller = new AbortController();
  const pending = streamAside({ callId: 'c2', config: CONFIG, system: 's', messages: MESSAGES, model: hangingModel(), abortSignal: controller.signal });
  setTimeout(() => controller.abort(), 20);
  assert.deepEqual(await pending, { status: SIDE_CANCELLED });
});

test('streamAside：超时返回 timeout', async () => {
  const result = await streamAside({ callId: 'c3', config: CONFIG, system: 's', messages: MESSAGES, model: hangingModel(), timeoutMs: 30 });
  assert.deepEqual(result, { status: SIDE_TIMEOUT });
});

test('streamAside：请求失败只带状态码，不带密钥或响应体', async () => {
  const baseFetch = async () =>
    new Response(JSON.stringify({ error: { message: 'bad key test-key-should-not-leak' } }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    });
  const result = await streamAside({ callId: 'c4', config: CONFIG, system: 's', messages: MESSAGES, baseFetch });
  assert.equal(result.status, SIDE_FAILED);
  assert.equal(result.detail, 'HTTP 401');
  assert.ok(!JSON.stringify(result).includes('test-key'));
});

test('streamAside：空回答算输出不合格；缺端点算请求失败', async () => {
  const empty = await streamAside({ callId: 'c5', config: CONFIG, system: 's', messages: MESSAGES, model: streamModel([finish()]) });
  assert.deepEqual(empty, { status: SIDE_INVALID, detail: 'empty' });
  const noEndpoint = await streamAside({ callId: 'c6', config: { model: 'm' }, system: 's', messages: MESSAGES });
  assert.deepEqual(noEndpoint, { status: SIDE_FAILED, detail: 'request_failed' });
});

// ────────────────────────────── generateStructured ──────────────────────────────

const SCHEMA = {
  type: 'object',
  properties: { items: { type: 'array', items: { type: 'string' } } },
  required: ['items'],
  additionalProperties: false,
};

function toolResponse(argumentsText) {
  return new Response(
    JSON.stringify({
      id: 'x',
      object: 'chat.completion',
      created: 0,
      model: 'test-model',
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: '',
            reasoning_content: '推理不该出现',
            tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'submit', arguments: argumentsText } }],
          },
          finish_reason: 'tool_calls',
        },
      ],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

const structured = (extra) =>
  generateStructured({
    config: CONFIG,
    system: 's',
    messages: MESSAGES,
    toolName: 'submit',
    description: '提交',
    schema: SCHEMA,
    ...extra,
  });

test('generateStructured：强制调用提交工具，返回清洗后的值', async () => {
  let body = null;
  const baseFetch = async (_url, init) => {
    body = JSON.parse(init.body);
    return toolResponse(JSON.stringify({ items: [' a ', 'b'] }));
  };
  const result = await structured({ baseFetch, normalize: (input) => input.items.map((item) => item.trim()) });
  assert.deepEqual(result, { status: SIDE_OK, value: ['a', 'b'] });
  assert.equal(body.tool_choice.function.name, 'submit');
  assert.equal(body.thinking, undefined);
  assert.ok(!JSON.stringify(result).includes('推理'));
});

test('generateStructured：DeepSeek 端点注入关闭思考', async () => {
  let body = null;
  const baseFetch = async (_url, init) => {
    body = JSON.parse(init.body);
    return toolResponse(JSON.stringify({ items: [] }));
  };
  await structured({ config: { ...CONFIG, endpoint: 'https://api.deepseek.com/v1' }, baseFetch });
  assert.deepEqual(body.thinking, { type: 'disabled' });
  assert.equal(needsThinkingOff('https://open.bigmodel.cn/api'), true);
  assert.equal(needsThinkingOff('https://api.openai.com/v1'), false);
});

test('generateStructured：参数不是 JSON、清洗返回 null 都算 invalid', async () => {
  const bad = await structured({ baseFetch: async () => toolResponse('not json') });
  assert.deepEqual(bad, { status: SIDE_INVALID, detail: 'invalid_output' });
  // schema 只是声明，类型由 normalize 把关
  const wrongType = await structured({
    baseFetch: async () => toolResponse('{"items": 3}'),
    normalize: (input) => (Array.isArray(input.items) ? input.items : null),
  });
  assert.deepEqual(wrongType, { status: SIDE_INVALID, detail: 'invalid_output' });
  const rejected = await structured({ baseFetch: async () => toolResponse('{"items": []}'), normalize: () => null });
  assert.deepEqual(rejected, { status: SIDE_INVALID, detail: 'invalid_output' });
});

test('generateStructured：取消、超时、请求失败分别返回', async () => {
  const slow = (_url, init) =>
    new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
    });
  const controller = new AbortController();
  const pending = structured({ baseFetch: slow, abortSignal: controller.signal });
  setTimeout(() => controller.abort(), 20);
  assert.deepEqual(await pending, { status: SIDE_CANCELLED });
  // Node 的 AbortSignal.timeout 不保活事件循环，测试里另挂一个定时器
  const keepAlive = setTimeout(() => {}, 1000);
  assert.deepEqual(await structured({ baseFetch: slow, timeoutMs: 30 }), { status: SIDE_TIMEOUT });
  clearTimeout(keepAlive);
  const failedResult = await structured({
    baseFetch: async () => new Response('{"error":{"message":"x"}}', { status: 500, headers: { 'content-type': 'application/json' } }),
  });
  assert.deepEqual(failedResult, { status: SIDE_FAILED, detail: 'HTTP 500' });
});

// ────────────────────────────── 浮窗材料 ──────────────────────────────

test('浮窗材料：引用链接只留文字，片段截到 300 字', () => {
  assert.equal(stripReferenceLinks('见[闭包](#concept:closure)与[图](#ref:fig-abc123)'), '见闭包与图');
  assert.equal(stripReferenceLinks('[AtomicInteger](#term:AtomicInteger) 用[自旋](#term)'), 'AtomicInteger 用自旋');
  assert.equal([...normalizeQuote('字'.repeat(400))].length, 300);
  assert.equal(normalizeQuote('  a \n\n b  '), 'a b');
});

test('浮窗材料：含目标、约定、概念与前置、片段与讲解，且不超预算', () => {
  const material = buildAsideMaterial({
    plan: { goal: '理解闭包', conventions: ['用 JavaScript 举例'] },
    concept: { name: '词法作用域', requires: ['变量'] },
    quote: '内部函数',
    turnText: `${'前文'.repeat(3000)}内部函数可以访问外部变量${'后文'.repeat(3000)}`,
  });
  assert.match(material, /【学习目标】\n理解闭包/);
  assert.match(material, /- 用 JavaScript 举例/);
  assert.match(material, /词法作用域\n前置概念：变量/);
  assert.match(material, /【学生选中的片段】\n内部函数/);
  // 讲解过长时以选中的片段为中心截取
  assert.match(material, /内部函数可以访问外部变量/);
  assert.ok([...material].length <= ASIDE_CONTEXT_MAX_CHARS);
});

test('浮窗消息：材料附在首问之前，之后的问答按原样排列', () => {
  const messages = buildAsideMessages({
    material: '【学习目标】\n理解闭包',
    messages: [
      { role: 'user', text: '请讲讲「闭包」' },
      { role: 'assistant', text: '闭包是……' },
      { role: 'user', text: '能举个例子吗' },
    ],
  });
  assert.equal(messages.length, 3);
  assert.match(messages[0].content, /<材料>[\s\S]*理解闭包[\s\S]*<学生的问题>\n请讲讲「闭包」/);
  assert.deepEqual(messages.slice(1), [
    { role: 'assistant', content: '闭包是……' },
    { role: 'user', content: '能举个例子吗' },
  ]);
  assert.deepEqual(buildAsideMessages({ material: 'x', messages: [] }), []);
});

test('浮窗讲解指令：存在且约束不提问、不写概念 id', () => {
  const prompt = readFileSync(new URL('../skills/aside.md', import.meta.url), 'utf8');
  assert.match(prompt, /不提问/);
  assert.match(prompt, /不写概念 id/);
});
