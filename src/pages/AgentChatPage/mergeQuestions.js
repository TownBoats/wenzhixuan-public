import { RESOLUTION_DEFERRED, RESOLUTION_EXPLAIN, RESOLUTION_SUPERSEDED } from '../../utils/conversationState.js';
import { extractPartialStringField } from '../../utils/partialJsonField.js';

/** 仅展示层使用的「准备中」态：问题尚未进入 turn.questions，正在从工具参数流里生长。 */
export const PREPARING = 'preparing';

/**
 * 把「准备中的工具调用」与「已就绪问题」按调用顺序合并成一个渲染列表。
 *
 * rejected / failed 的调用既不产生问题也不产生磁贴——那一行灰字交代在
 * MessageContent 的 AskQuestionTrace 里，这里直接跳过。
 * 兜底：历史里 toolCallId 对不上 blocks 的问题原样追加，不丢。
 */
export function mergeQuestions(questions, blocks) {
  const list = Array.isArray(questions) ? questions : [];
  const byToolCallId = new Map();
  for (const question of list) {
    if (question?.toolCallId) byToolCallId.set(question.toolCallId, question);
  }

  const merged = [];
  const placed = new Set();
  for (const block of Array.isArray(blocks) ? blocks : []) {
    if (block?.type !== 'tool' || block.toolName !== 'ask_question' || !block.toolCallId) {
      continue;
    }
    const ready = byToolCallId.get(block.toolCallId);
    if (ready) {
      merged.push(ready);
      placed.add(ready);
      continue;
    }
    if (block.status === 'running') {
      const partial = extractPartialStringField(block.partialInput ?? '', 'question');
      merged.push({
        id: block.toolCallId,
        toolCallId: block.toolCallId,
        text: partial.found ? partial.value : (block.input?.question ?? ''),
        state: PREPARING,
        optionsStatus: null,
        options: [],
        answer: null,
      });
    }
  }
  for (const question of list) {
    if (question && !placed.has(question)) merged.push(question);
  }
  return merged;
}

const LABELS = {
  [PREPARING]: 'preparing',
  pending: 'pending',
  answered: 'answered',
  skipped: 'skipped',
  [RESOLUTION_SUPERSEDED]: 'superseded',
  [RESOLUTION_EXPLAIN]: 'explained',
  [RESOLUTION_DEFERRED]: 'deferred',
};

/** 题目状态的文案键：处理方式优先于状态。 */
export const questionLabelKey = (question) =>
  `AgentChat.questionGroup.${LABELS[question.resolution] ?? LABELS[question.state] ?? LABELS.pending}`;

/** 标题里的题数：重试后作废的旧题不计。 */
export const countQuestions = (merged) =>
  merged.filter((question) => question.resolution !== RESOLUTION_SUPERSEDED).length;
