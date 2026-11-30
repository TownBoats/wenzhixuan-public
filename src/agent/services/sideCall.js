/**
 * 旁路调用：主对话之外的一次模型调用（概念浮窗、小测、复盘）。
 *
 * - 只用调用方给的配置快照、system、消息与取消信号；不读存储、不依赖 React
 * - 与主运行各用各的取消信号；`maxRetries: 0`
 * - 结果按类别返回，不抛给界面：ok / cancelled / timeout / failed / invalid
 * - 推理内容不进返回值；错误只带状态码，不带响应体、端点或密钥
 *
 * 两个出口：
 *   streamAside      流式纯文本、无工具（V1 浮窗），走 `runModelTurn`
 *   generateStructured 一次 `generateText` + 强制提交工具拿 JSON（V2 小测、V3 复盘）
 */
import { generateText, jsonSchema, stepCountIs, tool } from 'ai';
import { createOpenAI } from '@ai-sdk/openai';

import { normalizeEndpoint, runModelTurn } from '../modelAdapter.js';

export const SIDE_OK = 'ok';
export const SIDE_CANCELLED = 'cancelled';
export const SIDE_TIMEOUT = 'timeout';
export const SIDE_FAILED = 'failed';
export const SIDE_INVALID = 'invalid';

/** 旁路预算：浮窗讲解与结构化调用各自的默认超时。 */
export const ASIDE_TIMEOUT_MS = 90_000;
export const STRUCTURED_TIMEOUT_MS = 90_000;

/** 在思考模式下拒绝强制 tool_choice 的端点（实测 DeepSeek；智谱同约定一并处理）。 */
const NEEDS_THINKING_OFF = /deepseek|bigmodel/i;

/** 这个端点做结构化调用时是否要关闭思考。 */
export function needsThinkingOff(endpoint) {
  return NEEDS_THINKING_OFF.test(String(endpoint ?? ''));
}

/**
 * 给 fetch 套一层请求体注入：`thinking: {type:'disabled'}`。
 * 只增不改；非 JSON 请求体保持原样。
 */
export function createThinkingOffFetch(baseFetch) {
  const fetchImpl = baseFetch || globalThis.fetch;
  return async function thinkingOffFetch(input, init) {
    let nextInit = init;
    if (init && typeof init.body === 'string') {
      try {
        const parsed = JSON.parse(init.body);
        nextInit = { ...init, body: JSON.stringify({ ...parsed, thinking: { type: 'disabled' } }) };
      } catch {
        nextInit = init;
      }
    }
    return fetchImpl(input, nextInit);
  };
}

/** 错误脱敏：只允许状态码。 */
function detailFromError(error) {
  const status = Number(error?.statusCode ?? error?.cause?.statusCode);
  if (Number.isInteger(status) && status >= 100 && status <= 599) return `HTTP ${status}`;
  return 'request_failed';
}

function resolveTimeout(timeoutMs, fallback) {
  return Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : fallback;
}

const failed = (status, detail) => (detail ? { status, detail } : { status });

/**
 * 流式纯文本旁路调用。
 *
 * @param {Object} params
 * @param {string} params.callId           这次调用的身份（随 `onDelta` 回传，供会话层丢弃迟到片段）
 * @param {Object} params.config           主模型配置快照 { endpoint, apiKey, model, thinking?, reasoningEffort? }
 * @param {string} params.system
 * @param {Array}  params.messages
 * @param {AbortSignal} [params.abortSignal]
 * @param {number} [params.timeoutMs]
 * @param {(delta: string) => void} [params.onDelta] 正文增量；推理内容不回调
 * @param {Function} [params.baseFetch]    测试用
 * @param {Object} [params.model]          测试用模型注入
 * @returns {Promise<{ status: 'ok', text: string } | { status: string, detail?: string }>}
 */
export async function streamAside({
  callId,
  config,
  system,
  messages,
  abortSignal,
  timeoutMs,
  onDelta,
  baseFetch,
  model,
} = {}) {
  if (!callId) throw new Error('streamAside: 缺少 callId');
  if (!Array.isArray(messages) || messages.length === 0) throw new Error('streamAside: messages 不能为空');

  let text = '';
  let result;
  try {
    result = await runModelTurn({
      runId: callId,
      // 旁路不沿用主运行的超时；其余配置（思考开关等）照搬
      config: { ...config, timeoutMs: resolveTimeout(timeoutMs, ASIDE_TIMEOUT_MS) },
      messages,
      system,
      abortSignal,
      baseFetch,
      model,
      onEvent: (event) => {
        if (event?.type !== 'text-delta' || typeof event.delta !== 'string') return;
        text += event.delta;
        onDelta?.(event.delta);
      },
    });
  } catch {
    // 配置快照不合法（缺端点等）：按请求失败处理，不把原文带出去
    return failed(SIDE_FAILED, 'request_failed');
  }

  if (result.endedBy === 'cancelled') return failed(SIDE_CANCELLED);
  if (result.endedBy === 'timeout') return failed(SIDE_TIMEOUT);
  if (!result.ok) return failed(SIDE_FAILED, detailFromError(result.error));
  const trimmed = text.trim();
  if (!trimmed) return failed(SIDE_INVALID, 'empty');
  return { status: SIDE_OK, text: trimmed };
}

/**
 * 结构化旁路调用：模型只能通过调用 `toolName` 提交 JSON。
 *
 * @param {Object} params
 * @param {Object} params.config           主模型配置快照
 * @param {string} params.system
 * @param {Array}  params.messages
 * @param {string} params.toolName         提交工具名
 * @param {string} params.description      提交工具说明
 * @param {Object} params.schema           JSON Schema（普通对象）。SDK 只把它发给模型、不校验类型
 * @param {(input: Object) => any} [params.normalize] 清洗并校验输入；返回 null 视为不合格
 * @param {AbortSignal} [params.abortSignal]
 * @param {number} [params.timeoutMs]
 * @param {Function} [params.baseFetch]
 * @param {Object} [params.model]
 * @returns {Promise<{ status: 'ok', value: any } | { status: string, detail?: string }>}
 */
export async function generateStructured({
  config,
  system,
  messages,
  toolName,
  description,
  schema,
  normalize = (input) => input,
  abortSignal,
  timeoutMs,
  baseFetch,
  model,
} = {}) {
  if (!toolName || !schema) throw new Error('generateStructured: 缺少 toolName 或 schema');
  if (!Array.isArray(messages) || messages.length === 0) throw new Error('generateStructured: messages 不能为空');

  const timeoutSignal = AbortSignal.timeout(resolveTimeout(timeoutMs, STRUCTURED_TIMEOUT_MS));
  const signal = abortSignal ? AbortSignal.any([abortSignal, timeoutSignal]) : timeoutSignal;

  let languageModel = model;
  if (!languageModel) {
    try {
      const endpoint = config?.endpoint ?? config?.baseURL;
      languageModel = createOpenAI({
        baseURL: normalizeEndpoint(endpoint),
        apiKey: config?.apiKey || 'placeholder',
        fetch: needsThinkingOff(endpoint) ? createThinkingOffFetch(baseFetch) : baseFetch,
      }).chat(config?.model);
    } catch {
      return failed(SIDE_FAILED, 'request_failed');
    }
  }

  const submitTool = tool({
    description,
    inputSchema: jsonSchema(schema),
    execute: async (input) => normalize(input) ?? null,
  });

  let result;
  try {
    result = await generateText({
      model: languageModel,
      ...(system ? { system } : {}),
      messages,
      tools: { [toolName]: submitTool },
      toolChoice: { type: 'tool', toolName },
      stopWhen: stepCountIs(1),
      abortSignal: signal,
      maxRetries: 0,
    });
  } catch (error) {
    if (abortSignal?.aborted) return failed(SIDE_CANCELLED);
    if (timeoutSignal.aborted) return failed(SIDE_TIMEOUT);
    return failed(SIDE_FAILED, detailFromError(error));
  }

  // 参数校验失败不会抛错，而是没有该工具的 tool-result
  const submitted = (result.steps ?? [])
    .flatMap((step) => step.toolResults ?? [])
    .find((entry) => entry.toolName === toolName);
  if (submitted?.output == null) return failed(SIDE_INVALID, 'invalid_output');
  return { status: SIDE_OK, value: submitted.output };
}
