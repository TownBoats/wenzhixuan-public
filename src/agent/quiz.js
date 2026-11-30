/**
 * 小测：题目清洗、判分、对掌握状态的影响、给导师的结论句（纯函数）。
 *
 * 规则（ADR-007 / E5，用户 2026-11-29 确认）：
 * - 某概念有题答错 → `gap`
 * - 某概念本次至少 2 题且全对 → `verified`，证据「小测 n/n 正确」（程序生成，不是学生原话）
 * - 只有 1 题且答对 → `unknown` / `gap` 升为 `claimed`，更高的不变
 */

export const QUIZ_MIN_QUESTIONS = 2;
export const QUIZ_MAX_QUESTIONS = 5;
export const QUIZ_MIN_OPTIONS = 3;
export const QUIZ_MAX_OPTIONS = 4;
/** 会话里最多保留几次小测。 */
export const QUIZ_KEEP = 5;

const LIMITS = Object.freeze({ text: 400, option: 150, explanation: 600 });
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/i;

const clean = (value) => (typeof value === 'string' ? value.split('​').join('').trim() : '');
const charLength = (text) => [...text].length;
const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** 「小测 n/n 正确」。 */
export const quizEvidenceText = (count) => `小测 ${count}/${count} 正确`;

/** 一道题：字段齐全、类型正确、长度合规；否则 null。 */
function normalizeQuestion(item, allowed) {
  if (!isObject(item)) return null;
  const conceptId = clean(item.conceptId);
  const text = clean(item.text ?? item.question);
  const explanation = clean(item.explanation);
  if (!ID_RE.test(conceptId) || (allowed && !allowed.has(conceptId))) return null;
  if (!text || charLength(text) > LIMITS.text || !explanation || charLength(explanation) > LIMITS.explanation) return null;
  if (!Array.isArray(item.options) || !item.options.every((option) => typeof option === 'string')) return null;
  const options = item.options.map(clean);
  if (options.length < QUIZ_MIN_OPTIONS || options.length > QUIZ_MAX_OPTIONS) return null;
  if (options.some((option) => !option || charLength(option) > LIMITS.option)) return null;
  if (new Set(options).size !== options.length) return null;
  const answerIndex = item.answerIndex;
  if (!Number.isInteger(answerIndex) || answerIndex < 0 || answerIndex >= options.length) return null;
  return { conceptId, text, options, answerIndex, explanation };
}

/**
 * 模型给出的题目 → 合格的题目列表；不足 2 题返回 null（视为失败，可重试）。
 * 概念 id 不在 `allowedConceptIds` 里的题丢弃。题目编号由程序给。
 *
 * @param {unknown} value  `{ questions: [...] }`
 * @param {Iterable<string>} [allowedConceptIds]
 */
export function normalizeQuizQuestions(value, allowedConceptIds) {
  const allowed = allowedConceptIds ? new Set(allowedConceptIds) : null;
  const list = Array.isArray(value?.questions) ? value.questions : [];
  const seen = new Set();
  const questions = [];
  for (const item of list) {
    const question = normalizeQuestion(item, allowed);
    if (!question || seen.has(question.text)) continue;
    seen.add(question.text);
    questions.push(question);
    if (questions.length === QUIZ_MAX_QUESTIONS) break;
  }
  if (questions.length < QUIZ_MIN_QUESTIONS) return null;
  return questions.map((question, index) => ({ id: `q${index + 1}`, ...question }));
}

/**
 * 打乱每题的选项（模型常把正确项放在第一个）。`random` 可注入，便于测试。
 */
export function shuffleOptions(questions, random = Math.random) {
  return questions.map((question) => {
    const order = question.options.map((_, index) => index);
    for (let i = order.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    return { ...question, options: order.map((index) => question.options[index]), answerIndex: order.indexOf(question.answerIndex) };
  });
}

/** 已存的题目（来自存储或备份）：逐题校验，不合格的丢弃；编号保留。 */
export function restoreQuizQuestions(value) {
  const seen = new Set();
  return (Array.isArray(value) ? value : []).flatMap((item) => {
    const question = normalizeQuestion(item);
    const id = clean(item?.id);
    if (!question || !id || seen.has(id)) return [];
    seen.add(id);
    return [{ id, ...question }];
  });
}

/**
 * 判分：按概念汇总对错数，顺序按概念第一次出现。
 * 未作答的题不计入（提交时要求全部作答，这里只防御）。
 *
 * @returns {{ conceptId: string, correct: number, total: number }[]}
 */
export function gradeQuiz(questions, answers) {
  const results = new Map();
  (Array.isArray(questions) ? questions : []).forEach((question, index) => {
    const picked = Array.isArray(answers) ? answers[index] : undefined;
    if (!Number.isInteger(picked)) return;
    const entry = results.get(question.conceptId) ?? { conceptId: question.conceptId, correct: 0, total: 0 };
    entry.total += 1;
    if (picked === question.answerIndex) entry.correct += 1;
    results.set(question.conceptId, entry);
  });
  return [...results.values()];
}

/** 一个概念的小测结果 → 新状态与证据；不改变时返回 null。 */
function nextStatus(concept, result) {
  if (result.total === 0) return null;
  if (result.correct < result.total) return { status: 'gap' };
  if (result.total >= 2) return { status: 'verified', evidence: quizEvidenceText(result.total) };
  if (concept.status === 'unknown' || concept.status === 'gap') return { status: 'claimed' };
  return null;
}

/**
 * 把一次小测的结果叠加到计划上（不改原对象）。计划里已不存在的概念忽略。
 */
export function applyQuizResults(plan, results) {
  if (!plan || !Array.isArray(plan.concepts)) return plan;
  const byId = new Map((Array.isArray(results) ? results : []).map((item) => [item.conceptId, item]));
  let changed = false;
  const concepts = plan.concepts.map((concept) => {
    const result = byId.get(concept.id);
    const next = result ? nextStatus(concept, result) : null;
    if (!next) return concept;
    changed = true;
    const rest = { ...concept };
    delete rest.evidence;
    return { ...rest, status: next.status, ...(next.evidence ? { evidence: next.evidence } : {}) };
  });
  return changed ? { ...plan, concepts } : plan;
}

const STATUS_LABEL = { verified: '已验证', claimed: '自称会', gap: '有缺口', unknown: '未学' };

/**
 * 发给导师的结论句（程序生成）：各概念对错数与因此记成的状态。题目全文不进入。
 *
 * @param {{ results: { conceptId: string, correct: number, total: number }[] }[]} quizzes 尚未告知导师的小测
 * @param {Map<string, string>} names 概念 id → 名称
 * @param {Object|null} plan 叠加后的计划，用于说明现在的状态
 */
export function quizConclusion(quizzes, names, plan) {
  const lines = (Array.isArray(quizzes) ? quizzes : []).map((quiz) =>
    (quiz.results ?? [])
      .map((item) => {
        const status = plan?.concepts.find((concept) => concept.id === item.conceptId)?.status;
        const name = names.get(item.conceptId) ?? item.conceptId;
        return `「${name}」${item.correct}/${item.total} 正确${status ? `（现记为${STATUS_LABEL[status]}）` : ''}`;
      })
      .join('；'),
  ).filter(Boolean);
  if (lines.length === 0) return '';
  const head = lines.length > 1 ? `学生在对话之外做了 ${lines.length} 次小测` : '学生在对话之外做了一次小测';
  return `【小测结果】${head}（程序附上，不是学生写的）：${lines.join('。另一次：')}。学习计划里的掌握状态已按结果更新。`;
}
