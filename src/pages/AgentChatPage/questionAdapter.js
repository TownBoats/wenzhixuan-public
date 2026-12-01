/**
 * 把会话层 question 投影转换为答题卡组件所需的 props（纯函数）。
 */

/**
 * 新 question → AnswerCard 的 `question` prop。
 * 旧 AnswerCard 吃的 `answer` 是 ContentParser 的形状——按档位为键、
 * 每档是数组、元素带 `.content`（`AnswerCard.jsx:156-161,281-290` 依赖
 * `Array.isArray` 与 `answerArray[0].content`，给字符串会导致档位行全部不渲染）。
 */
export function toAnswerCardModel(question) {
  if (!question || typeof question !== 'object') return null;
  const answer = {};
  for (const option of Array.isArray(question.options) ? question.options : []) {
    if (option && typeof option.level === 'string' && !(option.level in answer)) {
      answer[option.level] = [{ content: option.text ?? '' }];
    }
  }
  return {
    id: question.id,
    question: question.text ?? '',
    answer,
    // 候选答案为空（副模型失败/未配置）时 `answer` 是 `{}`，组件会把空对象
    // 判成「还在等」而不渲染自定义输入框，学生只能跳过此题。问题卡只在待答状态下
    // 打开，此时候选答案已定型，因此显式声明「这一轮已结束」。
    answerSettled: true,
  };
}

/**
 * AnswerCard 的 `onLevelSelect(level, content)` → `submitAnswer` 的参数。
 * `level === 'custom'` 是自定义输入路径，不带 selectedLevel。
 */
export function levelSelectToSubmission(questionId, level, content) {
  if (level === 'custom') {
    return { questionId, answer: content };
  }
  return { questionId, answer: content, selectedLevel: level };
}
