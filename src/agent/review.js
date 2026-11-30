/**
 * 复盘：模型输出的校验与清洗、已存复盘的恢复（纯函数）。
 *
 * - 概念 id 必须是讲过的概念，图的 `refId` 必须存在，误解引用的作答编号必须存在；不合格的条目丢弃
 * - 误解只用转述：与学生原话逐字重合超过 20 字的那条丢弃（E7）
 * - 复盘不改计划、不进主上下文；误解只存来源（轮次与题目），原话留在原处
 */

export const REVIEW_LIMITS = Object.freeze({
  summary: 300,
  conclusion: 200,
  step: 200,
  steps: 4,
  figures: 3,
  paraphrase: 200,
  misconceptions: 4,
  sources: 3,
  openPoint: 150,
  openPoints: 4,
});

/** 转述与原话逐字重合超过这个长度即视为照抄。 */
export const REVIEW_COPY_LIMIT = 20;

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/i;
const FIGURE_RE = /^fig-[a-z0-9]{6}$/;

const clean = (value) => (typeof value === 'string' ? value.split('​').join('').trim() : '');
const charLength = (text) => [...text].length;
const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** 合格文本（非空且不超长）；否则空串。 */
function text(value, max) {
  const result = clean(value);
  return result && charLength(result) <= max ? result : '';
}

/** 字符串数组：逐项清洗，丢掉不合格的，截到上限条数。 */
function texts(value, max, count) {
  return (Array.isArray(value) ? value : []).map((item) => text(item, max)).filter(Boolean).slice(0, count);
}

/** 比对用：折叠空白。 */
const squash = (value) => [...clean(value).replace(/\s+/g, '')];

/** 两段文字最长的逐字公共片段长度（忽略空白）。 */
export function longestCommonRun(a, b) {
  const x = squash(a);
  const y = squash(b);
  if (x.length === 0 || y.length === 0) return 0;
  let best = 0;
  let previous = new Array(y.length + 1).fill(0);
  for (let i = 1; i <= x.length; i += 1) {
    const row = new Array(y.length + 1).fill(0);
    for (let j = 1; j <= y.length; j += 1) {
      if (x[i - 1] === y[j - 1]) {
        row[j] = previous[j - 1] + 1;
        if (row[j] > best) best = row[j];
      }
    }
    previous = row;
  }
  return best;
}

/** 转述是否照抄了任一段学生原话。 */
export function copiesStudent(paraphrase, studentTexts) {
  return (Array.isArray(studentTexts) ? studentTexts : []).some((item) => longestCommonRun(paraphrase, item) > REVIEW_COPY_LIMIT);
}

const sourceOf = (value) =>
  isObject(value) && typeof value.turnId === 'string' && value.turnId
    ? { turnId: value.turnId, ...(typeof value.questionId === 'string' && value.questionId ? { questionId: value.questionId } : {}) }
    : null;

/**
 * 模型输出 → 复盘内容与丢弃统计；没有总结或没有一个合格概念时返回 null。
 *
 * @param {unknown} value `{ summary, concepts: [{ conceptId, conclusion, steps, figureRefs, misconceptions: [{ paraphrase, answerNumbers }], openPoints }] }`
 * @param {Object} context
 * @param {Iterable<string>} context.conceptIds 讲过的概念 id（按计划顺序）
 * @param {Iterable<string>} context.figureIds 存在的图编号
 * @param {Map<number, { source: Object }>} context.answers 作答编号 → 来源
 * @param {string[]} context.studentTexts 学生原话（手写作答与自己写的消息）
 * @returns {{ summary: string, concepts: Object[], dropped: Object } | null}
 */
export function normalizeReview(value, { conceptIds, figureIds, answers, studentTexts } = {}) {
  if (!isObject(value)) return null;
  const summary = text(value.summary, REVIEW_LIMITS.summary);
  const order = [...(conceptIds ?? [])];
  const figures = new Set(figureIds ?? []);
  const numbered = answers instanceof Map ? answers : new Map();
  const dropped = { concepts: 0, figures: 0, misconceptions: 0, copied: 0 };

  const byId = new Map();
  for (const item of Array.isArray(value.concepts) ? value.concepts : []) {
    const conceptId = clean(item?.conceptId);
    const conclusion = text(item?.conclusion, REVIEW_LIMITS.conclusion);
    if (!order.includes(conceptId) || byId.has(conceptId) || !conclusion) {
      dropped.concepts += 1;
      continue;
    }
    const refs = (Array.isArray(item.figureRefs) ? item.figureRefs : []).map(clean);
    const kept = [...new Set(refs.filter((ref) => figures.has(ref)))].slice(0, REVIEW_LIMITS.figures);
    dropped.figures += refs.length - refs.filter((ref) => figures.has(ref)).length;

    const misconceptions = [];
    for (const entry of Array.isArray(item.misconceptions) ? item.misconceptions : []) {
      const paraphrase = text(entry?.paraphrase, REVIEW_LIMITS.paraphrase);
      const numbers = Array.isArray(entry?.answerNumbers) ? entry.answerNumbers : [];
      const sources = [...new Set(numbers.filter((number) => Number.isInteger(number) && numbered.has(number)))]
        .slice(0, REVIEW_LIMITS.sources)
        .map((number) => numbered.get(number).source);
      if (!paraphrase || sources.length === 0) {
        dropped.misconceptions += 1;
        continue;
      }
      if (copiesStudent(paraphrase, studentTexts)) {
        dropped.copied += 1;
        continue;
      }
      if (misconceptions.length < REVIEW_LIMITS.misconceptions) misconceptions.push({ text: paraphrase, sources });
    }

    byId.set(conceptId, {
      conceptId,
      conclusion,
      steps: texts(item.steps, REVIEW_LIMITS.step, REVIEW_LIMITS.steps),
      figures: kept,
      misconceptions,
      openPoints: texts(item.openPoints, REVIEW_LIMITS.openPoint, REVIEW_LIMITS.openPoints),
    });
  }
  if (!summary || byId.size === 0) return null;
  // 按计划顺序排列
  const concepts = order.filter((id) => byId.has(id)).map((id) => byId.get(id));
  return { summary, concepts, dropped };
}

/**
 * 已保存的复盘（存储、备份）：结构逐项校验，不合格的条目丢弃；没有总结或概念时返回 null。
 * 照抄检查只在生成时做（存储层拿不到原话）。
 */
export function restoreReview(value) {
  if (!isObject(value)) return null;
  const summary = text(value.summary, REVIEW_LIMITS.summary);
  const seen = new Set();
  const concepts = (Array.isArray(value.concepts) ? value.concepts : []).flatMap((item) => {
    const conceptId = clean(item?.conceptId);
    const conclusion = text(item?.conclusion, REVIEW_LIMITS.conclusion);
    if (!ID_RE.test(conceptId) || seen.has(conceptId) || !conclusion) return [];
    seen.add(conceptId);
    const misconceptions = (Array.isArray(item.misconceptions) ? item.misconceptions : []).flatMap((entry) => {
      const paraphrase = text(entry?.text, REVIEW_LIMITS.paraphrase);
      const sources = (Array.isArray(entry?.sources) ? entry.sources : []).map(sourceOf).filter(Boolean).slice(0, REVIEW_LIMITS.sources);
      return paraphrase && sources.length ? [{ text: paraphrase, sources }] : [];
    });
    return [
      {
        conceptId,
        conclusion,
        steps: texts(item.steps, REVIEW_LIMITS.step, REVIEW_LIMITS.steps),
        figures: (Array.isArray(item.figures) ? item.figures : []).filter((ref) => typeof ref === 'string' && FIGURE_RE.test(ref)).slice(0, REVIEW_LIMITS.figures),
        misconceptions: misconceptions.slice(0, REVIEW_LIMITS.misconceptions),
        openPoints: texts(item.openPoints, REVIEW_LIMITS.openPoint, REVIEW_LIMITS.openPoints),
      },
    ];
  });
  if (!summary || concepts.length === 0) return null;
  return {
    createdAt: Number.isFinite(value.createdAt) && value.createdAt > 0 ? value.createdAt : 0,
    afterTurnId: typeof value.afterTurnId === 'string' && value.afterTurnId ? value.afterTurnId : null,
    summary,
    concepts,
  };
}
