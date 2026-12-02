/**
 * 会话状态机：`reduceSession(state, action)` 是会话状态变更的唯一实现（纯函数）。
 * 协议说明见 `docs/knowledge/agent-upgrade.md`。
 *
 * - 不访问框架、DOM 或存储，不产生随机 ID，不读时间、不打日志、不抛异常
 * - 运行事件先校验 `runId`，且该轮须仍在运行；迟到片段原样丢弃
 * - 待答问题是数组，只存在 turn 里，由 `deriveViewState` 派生
 * - 模型上下文由 `buildModelContext` 显式组装，答案用固定模板，不做通用拼接
 */

import { PLAN_TOOL_NAME, planFromMessages, planFromToolOutput } from '../agent/learningPlan.js';
import { STYLE_DIRECT } from '../agent/modes.js';
import { applyQuizResults, gradeQuiz, QUIZ_KEEP, quizConclusion, quizEvidenceText, restoreQuizQuestions } from '../agent/quiz.js';
import { restoreReview } from '../agent/review.js';
import { buildAsideMaterial, buildAsideMessages } from '../agent/services/conceptAside.js';
import { figureFromToolOutput, sanitizeRefs } from '../agent/references.js';
import { sanitizeTokenUsage } from './tokenUsage.js';

/** turn 状态。`interrupted` 只在恢复历史时出现。 */
export const TURN_STATUS = Object.freeze({
  STREAMING: 'streaming',
  AWAITING_USER: 'awaiting_user',
  COMPLETED: 'completed',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
  INTERRUPTED: 'interrupted',
});

/** 问题的三种状态。 */
export const QUESTION_STATE = Object.freeze({
  PENDING: 'pending',
  ANSWERED: 'answered',
  SKIPPED: 'skipped',
});

/**
 * 未作答问题的处理方式（附加在 skipped 上，缺省即普通跳过）。
 * 用附加字段而不是新状态：旧版本会把未知状态还原成 pending。
 *   - superseded：旧版本重试后作废的题，只保留显示，不进入答案汇总（ADR-008 起重试整轮替换，不再产生）
 *   - explain：学生请求直接讲解这一点
 *   - deferred：同轮其他题因学生的请求而暂缓
 */
export const RESOLUTION_SUPERSEDED = 'superseded';
export const RESOLUTION_EXPLAIN = 'explain';
export const RESOLUTION_DEFERRED = 'deferred';

const isSuperseded = (question) => question?.resolution === RESOLUTION_SUPERSEDED;

/** 「继续」的固定文案，不算学生原话。 */
export const CONTINUE_TEXT = '请继续讲下一步。';

/**
 * 旁注（概念浮窗）的状态。`interrupted` 只在恢复历史时出现。
 * 旁注挂在入口所在的轮次上（`turn.asides`），不进模型上下文。
 */
export const ASIDE_STATUS = Object.freeze({
  STREAMING: 'streaming',
  COMPLETED: 'completed',
  CANCELLED: 'cancelled',
  TIMEOUT: 'timeout',
  FAILED: 'failed',
  INTERRUPTED: 'interrupted',
});

/** 一个旁注里学生最多问几次（含首问）。 */
export const ASIDE_MAX_QUESTIONS = 6;

/** 一轮最多保留的旁注数；超出时最早的已结束旁注让位。 */
export const ASIDE_MAX_PER_TURN = 20;

const ASIDE_END_STATUSES = new Set([
  ASIDE_STATUS.COMPLETED,
  ASIDE_STATUS.CANCELLED,
  ASIDE_STATUS.TIMEOUT,
  ASIDE_STATUS.FAILED,
  ASIDE_STATUS.INTERRUPTED,
]);
const ASIDE_CONCEPT_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/i;
const ASIDE_QUOTE_MAX = 300;
const ASIDE_QUIZ_MAX = 1500;

/**
 * 旁注锚点：概念 id、选中的片段或答错的小测题（程序整理的题干、选项、所选与解析），至少一个；
 * 不合法返回 null。
 */
export function normalizeAsideAnchor(anchor) {
  if (!anchor || typeof anchor !== 'object') return null;
  const conceptId = typeof anchor.conceptId === 'string' && ASIDE_CONCEPT_RE.test(anchor.conceptId) ? anchor.conceptId : '';
  const quote = [...stripGate(anchor.quote).replace(/\s+/g, ' ').trim()].slice(0, ASIDE_QUOTE_MAX).join('');
  const quiz = [...stripGate(anchor.quiz).trim()].slice(0, ASIDE_QUIZ_MAX).join('');
  if (!conceptId && !quote && !quiz) return null;
  return { ...(conceptId ? { conceptId } : {}), ...(quote ? { quote } : {}), ...(quiz ? { quiz } : {}) };
}

/**
 * 浮窗的首问（程序生成，不算学生原话）：概念问名字，片段问这段话。
 * @param {{ conceptId?: string, quote?: string }} anchor
 * @param {string} [conceptName]
 */
export function asideQuestion(anchor, conceptName) {
  const name = stripGate(conceptName).trim();
  if (normalizeAsideAnchor(anchor)?.quiz) return '这道小测题我答错了，请讲讲为什么。';
  if (anchor?.conceptId && name) return `请讲讲「${name}」。`;
  const quote = normalizeAsideAnchor(anchor)?.quote;
  return quote ? `请解释这段：「${quote}」` : '';
}

/**
 * 点开术语链接时浮窗的首问。术语按片段锚点保存（`{ quote: 术语 }`），不新增存储字段。
 * @param {string} term
 */
export function asideTermQuestion(term) {
  const quote = normalizeAsideAnchor({ quote: term })?.quote;
  return quote ? `「${quote}」是什么？它在这里起什么作用？` : '';
}

/**
 * 「加进主线」发给导师的消息与学生原话。
 * 学生在浮窗里自己写过追问时，附上最近一条，并把它作为 `requestText`。
 * @returns {{ text: string, requestText: string }}
 */
export function asideMainRequest(aside, conceptName) {
  const name = stripGate(conceptName).trim();
  const quote = aside?.anchor?.quote;
  const quiz = aside?.anchor?.quiz;
  // 导师看不到浮窗里的问答，消息只说要讲什么
  const lead = quiz
    ? `这道小测题我答错了，请讲讲：\n${quiz}`
    : aside?.anchor?.conceptId && name
      ? `请讲讲「${name}」。`
      : quote
        ? `请讲讲这段：「${quote}」`
        : '';
  const asked = (Array.isArray(aside?.messages) ? aside.messages : []).filter((item) => item?.role === 'user').slice(1);
  const requestText = stripGate(asked.at(-1)?.text).trim();
  return { text: [lead, requestText ? `我的问题：${requestText}` : ''].filter(Boolean).join('\n'), requestText };
}

/** 已保存的旁注：只留结束态与问答；运行中的降为中断，丢掉流式中间态。 */
export function restoreAside(aside) {
  if (!aside || typeof aside !== 'object' || typeof aside.id !== 'string' || !aside.id) return null;
  const anchor = normalizeAsideAnchor(aside.anchor);
  if (!anchor) return null;
  const messages = (Array.isArray(aside.messages) ? aside.messages : [])
    .filter((item) => (item?.role === 'user' || item?.role === 'assistant') && stripGate(item.text).trim())
    .map((item) => ({ role: item.role, text: stripGate(item.text).trim() }));
  if (messages.length === 0 || messages[0].role !== 'user') return null;
  const status = ASIDE_END_STATUSES.has(aside.status) ? aside.status : ASIDE_STATUS.INTERRUPTED;
  return {
    id: aside.id,
    anchor,
    messages,
    status,
    createdAt: Number.isFinite(aside.createdAt) && aside.createdAt > 0 ? aside.createdAt : 0,
  };
}

// ────────────────────────────── 小测 ──────────────────────────────

const OPTION_LETTERS = 'ABCD';

/**
 * 已保存的小测：题目逐题校验；作答与结果只在提交过且与题目对得上时保留。
 * `{ id, createdAt, questions, answers?, results?, submittedAt?, afterTurnId?, reportedTurnId? }`
 */
export function restoreQuiz(quiz) {
  if (!quiz || typeof quiz !== 'object' || typeof quiz.id !== 'string' || !quiz.id) return null;
  const questions = restoreQuizQuestions(quiz.questions);
  if (questions.length < 2) return null;
  const base = {
    id: quiz.id,
    createdAt: Number.isFinite(quiz.createdAt) && quiz.createdAt > 0 ? quiz.createdAt : 0,
    questions,
  };
  const answers = Array.isArray(quiz.answers) ? quiz.answers : [];
  const submitted =
    Number.isFinite(quiz.submittedAt) &&
    quiz.submittedAt > 0 &&
    answers.length === questions.length &&
    answers.every((value, index) => Number.isInteger(value) && value >= 0 && value < questions[index].options.length);
  if (!submitted) return base;
  return {
    ...base,
    answers: [...answers],
    // 结果由题目与作答重新算出，不信任存储里的
    results: gradeQuiz(questions, answers),
    submittedAt: quiz.submittedAt,
    afterTurnId: typeof quiz.afterTurnId === 'string' && quiz.afterTurnId ? quiz.afterTurnId : null,
    ...(typeof quiz.reportedTurnId === 'string' && quiz.reportedTurnId ? { reportedTurnId: quiz.reportedTurnId } : {}),
  };
}

/** 会话的小测列表（缺省即没有）。 */
const quizzesOf = (state) => (Array.isArray(state?.quizzes) ? state.quizzes : []);
const isSubmitted = (quiz) => Array.isArray(quiz?.results) && Number.isFinite(quiz?.submittedAt);

/** 只有非空时才带 `quizzes` 字段，旧会话保持原样。 */
function withQuizzes(state, quizzes) {
  const rest = { ...state };
  delete rest.quizzes;
  return quizzes.length > 0 ? { ...rest, quizzes } : rest;
}

/** 新出的一组题：同时只留一份没交的；总数超过上限时最早的让位。 */
function createQuiz(state, action) {
  const quiz = restoreQuiz({ id: action.quizId, createdAt: action.createdAt, questions: action.questions });
  if (!quiz || quizzesOf(state).some((item) => item.id === quiz.id)) return state;
  const kept = quizzesOf(state).filter(isSubmitted);
  return withQuizzes(state, [...kept, quiz].slice(-QUIZ_KEEP));
}

/** 交卷：全部作答才收；记下交卷时的最新一轮，结果叠加在此轮及之后的计划快照上。 */
function submitQuiz(state, action) {
  const quizzes = quizzesOf(state);
  const index = quizzes.findIndex((item) => item.id === action.quizId);
  const quiz = quizzes[index];
  if (!quiz || isSubmitted(quiz)) return state;
  const restored = restoreQuiz({
    ...quiz,
    answers: action.answers,
    submittedAt: action.submittedAt,
    afterTurnId: currentTurn(state)?.id ?? null,
  });
  if (!isSubmitted(restored)) return state;
  return withQuizzes(state, quizzes.map((item, at) => (at === index ? restored : item)));
}

/** 一道小测题的文字版（给导师或浮窗）：题干、选项、学生所选、正确答案与解析。 */
export function quizQuestionText(quiz, questionId) {
  const index = (quiz?.questions ?? []).findIndex((item) => item.id === questionId);
  const question = quiz?.questions?.[index];
  if (!question) return '';
  const letter = (at) => OPTION_LETTERS[at] ?? String(at + 1);
  const picked = quiz.answers?.[index];
  return [
    `题目：${question.text}`,
    ...question.options.map((option, at) => `${letter(at)}. ${option}`),
    Number.isInteger(picked) ? `我选的是：${letter(picked)}. ${question.options[picked]}` : '',
    `正确答案：${letter(question.answerIndex)}. ${question.options[question.answerIndex]}`,
    `解析：${question.explanation}`,
  ]
    .filter(Boolean)
    .join('\n');
}

/** 「交给导师」：答错的题作为一轮发到主对话（程序整理的文字，不算学生原话）。 */
function quizFollowup(state, action) {
  const quiz = quizzesOf(state).find((item) => item.id === action.quizId);
  if (!isSubmitted(quiz)) return state;
  const text = quizQuestionText(quiz, action.questionId);
  if (!text) return state;
  return startRequestTurn(state, action, `小测里这道题我答错了，请给我讲讲：\n${text}`, { source: 'quiz_followup' });
}

/**
 * 还没告知导师的小测：已交卷，且没有附在一条会进上下文的消息上
 * （附过的那一轮失败、取消或已不存在时，要再附一次）。
 */
function unreportedQuizzes(state) {
  const turns = new Map(state.turns.map((turn) => [turn.id, turn]));
  return quizzesOf(state).filter((quiz) => {
    if (!isSubmitted(quiz)) return false;
    const reported = quiz.reportedTurnId ? turns.get(quiz.reportedTurnId) : null;
    return !reported || !(CONTEXT_ELIGIBLE_STATUSES.has(reported.status) || reported.status === TURN_STATUS.STREAMING);
  });
}

/**
 * 新开一轮时附上小测结论句（`userMessage.quizNote`，程序生成，不算学生原话），
 * 并记下附在哪一轮。只在本次动作新建了轮次时生效。
 */
function attachQuizNote(previous, next) {
  if (next === previous || !Array.isArray(next?.turns)) return next;
  const turn = currentTurn(next);
  if (!turn || turn.status !== TURN_STATUS.STREAMING || previous.turns.some((item) => item.id === turn.id)) return next;
  const pending = unreportedQuizzes(next);
  if (pending.length === 0) return next;
  const plan = projectLearningPlan(next.turns, quizzesOf(next));
  const names = new Map((plan?.concepts ?? []).map((concept) => [concept.id, concept.name]));
  const note = quizConclusion(pending, names, plan);
  if (!note) return next;
  const ids = new Set(pending.map((quiz) => quiz.id));
  return withQuizzes(
    replaceLastTurn(next, { ...turn, userMessage: { ...turn.userMessage, quizNote: note } }),
    quizzesOf(next).map((quiz) => (ids.has(quiz.id) ? { ...quiz, reportedTurnId: turn.id } : quiz)),
  );
}

/** 一轮发给模型的用户消息：学生消息 + 程序附上的小测结论句。 */
export function turnUserContent(turn) {
  const text = stripGate(turn?.userMessage?.text ?? '').trim();
  const note = stripGate(turn?.userMessage?.quizNote ?? '').trim();
  return [text, note].filter(Boolean).join('\n\n');
}

/**
 * 计划工具可照收的小测证据：概念 id → 「小测 n/n 正确」（各概念最近一次全对且至少 2 题的那次）。
 */
export function projectQuizEvidence(quizzes) {
  const evidence = {};
  for (const quiz of (Array.isArray(quizzes) ? quizzes : []).filter(isSubmitted)) {
    for (const item of quiz.results) {
      if (item.total >= 2 && item.correct === item.total) evidence[item.conceptId] = quizEvidenceText(item.total);
    }
  }
  return evidence;
}

/** 教学方式只存 `direct`；缺失或未知即追问，此时不带字段。 */
export function teachingStyleField(value) {
  return value === STYLE_DIRECT ? { teachingStyle: STYLE_DIRECT } : {};
}

/** 工具的三种状态（只用于 `parts` 里的卡片展示，不进协议消息）。 */
export const TOOL_PART_STATUS = Object.freeze({
  RUNNING: 'running',
  COMPLETED: 'completed',
  FAILED: 'failed',
});

/**
 * 单个工具的挂起标记（U+200B）。
 *
 * 清洗的第一现场在模型适配层。这里再清一次是**防御性**的：本层是协议消息
 * 进入上下文的最后一道关口，而 `parts` / `userMessage` 里的文本也可能来自别处
 * （历史恢复、测试、将来的迁移脚本）。代价是一次字符串扫描，收益是「上下文无 U+200B」不会被绕过。
 */
const GATE_MARKER = '\u200B';

/** 去掉挂起标记；非字符串一律当空串处理。 */
function stripGate(text) {
  if (typeof text !== 'string') return '';
  return text.split(GATE_MARKER).join('');
}

/** 只有这两种状态的 turn 才进上下文（已配对、已完成）。 */
const CONTEXT_ELIGIBLE_STATUSES = new Set([TURN_STATUS.AWAITING_USER, TURN_STATUS.COMPLETED]);

/** `run-finished` 的结束原因 → turn 状态。 */
const REASON_TO_STATUS = Object.freeze({
  completed: TURN_STATUS.COMPLETED,
  awaiting_user: TURN_STATUS.AWAITING_USER,
  failed: TURN_STATUS.FAILED,
  cancelled: TURN_STATUS.CANCELLED,
  // turn 状态里没有 limit_reached：被步数上限截断属于「正常收尾但没问完」，
  // 界面表现为一段可继续的正文，因此归到 completed，不新造状态。
  limit_reached: TURN_STATUS.COMPLETED,
});

// ────────────────────────────── 初始状态 ──────────────────────────────

/**
 * 会话初始状态。
 *
 * `mode` 是「当前选择的模式」，用于下一条 `SEND_MESSAGE` 的 `modeSnapshot`；
 * 每一轮实际用的模式记在 `turn.modeSnapshot` 里，两处不共用同一份真相。
 * `teachingStyle` 同理：会话上的是「下一轮用哪种方式」，轮次上的是该轮创建时的方式。
 */
export function createInitialState({ conversationId = null, mode = null, teachingStyle } = {}) {
  return {
    conversationId,
    mode,
    ...teachingStyleField(teachingStyle),
    turns: [],
  };
}

// ────────────────────────────── 内部工具 ──────────────────────────────

function currentTurn(state) {
  const turns = state?.turns;
  if (!Array.isArray(turns) || turns.length === 0) return null;
  return turns[turns.length - 1];
}

/** 只替换最后一条 turn，其余 turn 引用不变（浅拷贝，便于上层做引用比较）。 */
function replaceLastTurn(state, turn) {
  return { ...state, turns: [...state.turns.slice(0, -1), turn] };
}

/**
 * 运行事件守卫：`runId` 对上、且该 turn 仍在运行。
 * 不匹配 = 迟到 / 过期事件，原样返回状态。
 */
function isStreamingRun(state, action) {
  const turn = currentTurn(state);
  if (!turn) return false;
  if (!action?.runId || turn.runId !== action.runId) return false;
  return turn.status === TURN_STATUS.STREAMING;
}

/**
 * 收尾事件的守卫：`runId` 对上即可，另外允许 `cancelled`——
 * 用户点取消时 `CANCEL_RUN` 会先把状态置为 cancelled，随后的 `run-finished` 仍要落盘
 * （否则 `modelMessages` 与错误信息会丢）。重复到达的 `run-finished` 仍被丢弃。
 */
function isFinishingRun(state, action) {
  const turn = currentTurn(state);
  if (!turn) return false;
  if (!action?.runId || turn.runId !== action.runId) return false;
  return turn.status === TURN_STATUS.STREAMING || turn.status === TURN_STATUS.CANCELLED;
}

function createTurn({ id, runId, modeSnapshot, teachingStyle, userMessage, status }) {
  return {
    id,
    runId,
    modeSnapshot: modeSnapshot ?? null,
    ...teachingStyleField(teachingStyle),
    status: status ?? TURN_STATUS.STREAMING,
    userMessage: userMessage ?? null,
    modelMessages: [],
    parts: [],
    questions: [],
    error: null,
    // 失败类别：'timeout' | 'failed' | null。取消一律 null（取消不是错误）
    errorKind: null,
    contextUsage: null,
    usageModel: null,
  };
}

/** 从后往前找工具卡：重试产生的新卡片应覆盖旧卡片，而不是被旧卡片挡住。 */
function findToolPartIndex(parts, toolCallId) {
  if (!toolCallId) return -1;
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index];
    if (part && part.type === 'tool' && part.toolCallId === toolCallId) return index;
  }
  return -1;
}

/** Error 不进状态（不可序列化，且原文可能带端点/密钥），只留一行可展示的信息。 */
function toErrorText(error) {
  if (!error) return null;
  if (typeof error === 'string') return stripGate(error);
  if (typeof error.message === 'string') return stripGate(error.message);
  return '工具执行失败';
}

/**
 * 把 `ask_question` 的工具结果翻译成问题记录。
 * 只有 `status:'ready'` 且 `nextAction:'await_user'` 才算「问题已就绪」；
 * `rejected` 不产生卡片，理由留在工具卡的 `output.reason` 里。
 */
function questionFromToolResult(toolCallId, output) {
  if (!output || typeof output !== 'object') return null;
  if (output.status !== 'ready' || output.nextAction !== 'await_user') return null;

  const options = Array.isArray(output.options) ? output.options : [];
  const refs = sanitizeRefs(output.refs);
  return {
    toolCallId,
    id: output.questionId,
    text: stripGate(output.question),
    options,
    optionsStatus: output.optionsStatus ?? (options.length > 0 ? 'ready' : 'unavailable'),
    ...(refs.length > 0 ? { refs } : {}),
    answer: null,
    selectedLevel: null,
    state: QUESTION_STATE.PENDING,
  };
}

/**
 * 一轮的答案按固定模板连续排列。跳过必须写成**显式**的一条记录，
 * 不能留缺口——否则模型会把「没有回应」读成默认同意。
 *
 * 注意这里不用「遍历对象所有值再拼成字符串」这类通用拼接：
 * 字段顺序会变，字段名和内部 ID 也会被顺手带进上下文。
 */
function serializeAnswers(questions) {
  return questions
    .map((question) => {
      const text = stripGate(question.text);
      if (question.resolution === RESOLUTION_EXPLAIN) {
        return `针对问题「${text}」：（学生想不出来，希望直接讲解这一点，未作答）`;
      }
      if (question.resolution === RESOLUTION_DEFERRED) {
        return `针对问题「${text}」：（学生暂未作答，先处理其他请求；之后可按需重新提问）`;
      }
      if (question.state === QUESTION_STATE.SKIPPED) {
        return `针对问题「${text}」：（学生选择了跳过，未作答）`;
      }
      const answer = stripGate(question.answer);
      const level = question.selectedLevel ? stripGate(question.selectedLevel) : '手动输入';
      return `针对问题「${text}」，我的回答是：${answer}\n（来自选项：${level}）`;
    })
    .join('\n\n');
}

// ────────────────────────────── 事件处理 ──────────────────────────────

/** 追加一段正文 / 推理。同一 `partId` 且同一运行内相邻的片段合并成一个块。 */
function appendDelta(state, action, type) {
  if (!isStreamingRun(state, action)) return state;

  const delta = stripGate(action.delta);
  if (!delta) return state; // 空片段不产生空块

  const turn = currentTurn(state);
  const partId = action.partId ?? `${type}:${turn.runId}`;
  const parts = [...turn.parts];
  const last = parts[parts.length - 1];

  if (
    last &&
    last.type === type &&
    last.partId === partId &&
    last.runId === turn.runId
  ) {
    parts[parts.length - 1] = { ...last, text: last.text + delta };
  } else {
    // `runId` 记在片段上：重试时旧内容保留，新运行的片段另起一块，不会拼到旧文本后面。
    parts.push({ type, partId, runId: turn.runId, text: delta });
  }

  return replaceLastTurn(state, { ...turn, parts });
}

/**
 * `run-started`：确认身份并固定本轮模式。
 *
 * 正常情况下 turn 已由 `SEND_MESSAGE` / `SUBMIT_ANSWER` 创建；只有事件先到时才补建
 * （脚本的假运行层会直接推事件）。**若已有 turn 但 `runId` 不同则丢弃**——
 * 否则一个迟到的旧运行会凭空造出第二条 turn。
 */
function handleRunStarted(state, action) {
  const turn = currentTurn(state);

  if (turn) {
    if (!action?.runId || turn.runId !== action.runId) return state;
    // 重复到达的 started 不能把已收尾（completed / failed / interrupted）的 turn 拉回运行中
    if (turn.status !== TURN_STATUS.STREAMING && turn.status !== TURN_STATUS.CANCELLED) return state;
    return replaceLastTurn(state, {
      ...turn,
      modeSnapshot: action.mode ?? turn.modeSnapshot,
      // 已取消的轮次不因为一个迟到/重复的 started 复活
      status: turn.status === TURN_STATUS.CANCELLED ? TURN_STATUS.CANCELLED : TURN_STATUS.STREAMING,
    });
  }

  if (!action?.runId || !action?.turnId) return state;
  return {
    ...state,
    conversationId: state.conversationId ?? action.conversationId ?? null,
    turns: [
      createTurn({
        id: action.turnId,
        runId: action.runId,
        modeSnapshot: action.mode ?? state.mode,
        teachingStyle: state.teachingStyle,
        userMessage: null,
      }),
    ],
  };
}

/**
 * `tool-input-started`：参数开始流出，比 `tool-call` 早得多。
 * 提前把「运行中」卡片摆出来；完整 input 要等 TOOL_STARTED 才有。
 */
function handleToolInputStarted(state, action) {
  if (!isStreamingRun(state, action)) return state;
  if (!action.toolCallId) return state; // 没有身份的输入事件不建卡（上游已过滤，双保险）

  const turn = currentTurn(state);
  const parts = [...turn.parts];
  const index = findToolPartIndex(parts, action.toolCallId);

  if (index >= 0) {
    const existing = parts[index];
    parts[index] = { ...existing, toolName: action.toolName ?? existing.toolName };
  } else {
    parts.push({
      type: 'tool',
      toolCallId: action.toolCallId,
      toolName: action.toolName ?? null,
      input: null,
      partialInput: '',
      status: TOOL_PART_STATUS.RUNNING,
      output: null,
      error: null,
      runId: turn.runId,
    });
  }

  return replaceLastTurn(state, { ...turn, parts });
}

/**
 * `tool-input-delta`：参数 JSON 的逐字增量，累积到 `partialInput`。
 * 找不到卡片时补建（与 completed/failed 同纪律：不静默丢弃）。
 * `partialInput` 是瞬态字段：TOOL_COMPLETED / TOOL_FAILED 时清空，不进历史。
 */
function handleToolInputDelta(state, action) {
  if (!isStreamingRun(state, action)) return state;
  if (!action.toolCallId) return state;
  if (typeof action.delta !== 'string' || !action.delta) return state;

  const turn = currentTurn(state);
  const parts = [...turn.parts];
  let index = findToolPartIndex(parts, action.toolCallId);

  if (index < 0) {
    parts.push({
      type: 'tool',
      toolCallId: action.toolCallId,
      toolName: null,
      input: null,
      partialInput: '',
      status: TOOL_PART_STATUS.RUNNING,
      output: null,
      error: null,
      runId: turn.runId,
    });
    index = parts.length - 1;
  }

  const existing = parts[index];
  // 已完结的卡片不再累积增量（迟到事件防御；正常时序下 delta 先于 tool-call 到达）
  if (existing.status !== TOOL_PART_STATUS.RUNNING) return state;
  parts[index] = { ...existing, partialInput: (existing.partialInput ?? '') + action.delta };
  return replaceLastTurn(state, { ...turn, parts });
}

/** `tool-started`：同一 `toolCallId` 视为更新，不追加第二张卡。 */
function handleToolStarted(state, action) {  if (!isStreamingRun(state, action)) return state;

  const turn = currentTurn(state);
  const parts = [...turn.parts];
  const index = findToolPartIndex(parts, action.toolCallId);

  if (index >= 0) {
    const existing = parts[index];
    parts[index] = {
      ...existing,
      toolName: action.toolName ?? existing.toolName,
      input: action.input ?? existing.input,
      // 已经完成的卡不因为一次重复的 started 退回 running
      status:
        existing.status === TOOL_PART_STATUS.COMPLETED || existing.status === TOOL_PART_STATUS.FAILED
          ? existing.status
          : TOOL_PART_STATUS.RUNNING,
    };
  } else {
    parts.push({
      type: 'tool',
      toolCallId: action.toolCallId,
      toolName: action.toolName ?? null,
      input: action.input ?? null,
      status: TOOL_PART_STATUS.RUNNING,
      output: null,
      error: null,
      runId: turn.runId,
    });
  }

  return replaceLastTurn(state, { ...turn, parts });
}

/**
 * `tool-completed`：更新卡片；找不到卡片时**先补建再更新**。
 * 补建分支的意义：SDK 的顺序可能与我们的假设不同，静默丢弃会同时丢掉卡片和问题数据。
 * 只有 `ready + await_user` 才生成问题；同一 `toolCallId` / 问题 ID 不会产生第二条。
 */
function handleToolCompleted(state, action) {
  if (!isStreamingRun(state, action)) return state;

  const turn = currentTurn(state);
  const parts = [...turn.parts];
  const index = findToolPartIndex(parts, action.toolCallId);
  const patch = {
    status: TOOL_PART_STATUS.COMPLETED,
    output: action.output ?? null,
    error: null,
    // 瞬态增量用完即清：不进投影、不进历史（持久化只留最终态）
    partialInput: null,
  };

  if (index >= 0) {
    parts[index] = { ...parts[index], ...patch };
  } else {
    parts.push({
      type: 'tool',
      toolCallId: action.toolCallId,
      toolName: action.toolName ?? null,
      input: null,
      runId: turn.runId,
      ...patch,
    });
  }

  const incoming = questionFromToolResult(action.toolCallId, action.output);
  let questions = turn.questions;

  if (incoming) {
    const existingIndex = questions.findIndex(
      (question) => question.toolCallId === action.toolCallId || question.id === incoming.id,
    );
    if (existingIndex >= 0) {
      // 重复事件：只刷新描述性字段，答案与状态不能被覆盖
      const existing = questions[existingIndex];
      questions = [...questions];
      // 端点可能在重试中复用 toolCallId：作废的旧题由新题取代，不能继承其状态
      questions[existingIndex] = isSuperseded(existing)
        ? incoming
        : {
            ...incoming,
            answer: existing.answer,
            selectedLevel: existing.selectedLevel,
            state: existing.state,
          };
    } else {
      /**
       * 顺序＝模型调用顺序，**不是完成顺序**。
       *
       * 真实端点上两者会不一致：实测 `response.messages` 里 tool 结果顺序是
       * `call_00 / call_02 / call_01`，而 assistant 里的调用是 `00 / 01 / 02`
       * （`scripts/socratic-once.output.json`）。若按完成顺序追加，问题卡就会排成 1/3/2。
       *
       * 调用顺序只能从卡片顺序读（卡片由 `tool-started` 按调用顺序创建）；
       * 卡片是补建的时候（完成先于开始）顺序信息本来就不存在，此时退化为完成顺序。
       */
      const cardOrder = parts.filter((part) => part.type === 'tool').map((part) => part.toolCallId);
      const targetIndex = cardOrder.indexOf(action.toolCallId);
      const insertAt = questions.findIndex(
        (question) => cardOrder.indexOf(question.toolCallId) > targetIndex,
      );
      const position = insertAt === -1 ? questions.length : insertAt;
      questions = [...questions.slice(0, position), incoming, ...questions.slice(position)];
    }
  }

  return replaceLastTurn(state, { ...turn, parts, questions });
}

/** `tool-failed`：卡片标失败并留下可展示的原因；同样补建，不静默丢弃。 */
function handleToolFailed(state, action) {
  if (!isStreamingRun(state, action)) return state;

  const turn = currentTurn(state);
  const parts = [...turn.parts];
  const index = findToolPartIndex(parts, action.toolCallId);
  const patch = {
    status: TOOL_PART_STATUS.FAILED,
    error: toErrorText(action.error) ?? '工具执行失败',
    partialInput: null,
  };

  if (index >= 0) {
    parts[index] = { ...parts[index], ...patch };
  } else {
    parts.push({
      type: 'tool',
      toolCallId: action.toolCallId,
      toolName: action.toolName ?? null,
      input: null,
      output: null,
      runId: turn.runId,
      ...patch,
    });
  }

  return replaceLastTurn(state, { ...turn, parts });
}

/**
 * `run-finished`：提交协议消息与结束状态。
 *
 * `modelMessages` **只能取运行层返回值**（模型适配层已清 U+200B、已丢空块、已配对）；
 * 这里不拼任何协议消息。
 */
// ────────────────────────────── 重试 ──────────────────────────────

/** 只有学生自己打字发出的消息可以编辑后重发；按钮与程序生成的消息只能原样重试。 */
export function canEditTurnMessage(turn) {
  return turn?.userMessage?.source === 'input' && Boolean(stripGate(turn.userMessage.text ?? '').trim());
}

/** 小测或复盘是否依附于这一轮：交卷 / 生成时它是最新一轮，或还没交卷。 */
const quizAfterTurn = (quiz, turnId) => !isSubmitted(quiz) || quiz.afterTurnId === turnId;
const reviewAfterTurn = (review, turnId) => Boolean(review) && review.afterTurnId === turnId;

/**
 * 重试最后一轮会删除的内容（确认提示用）。不能重试时为 null。
 * @returns {{ figures: number, answered: number, asides: number, quizzes: number, review: boolean } | null}
 */
export function projectRetryImpact(state) {
  const turn = currentTurn(state);
  if (!turn || turn.status === TURN_STATUS.STREAMING || !turnUserContent(turn)) return null;
  const figures = new Set();
  for (const part of turn.parts ?? []) {
    const figure = part?.type === 'tool' ? figureFromToolOutput(part.toolName, part.output) : null;
    if (figure) figures.add(figure.refId);
  }
  return {
    figures: figures.size,
    answered: (turn.questions ?? []).filter((question) => question.state === QUESTION_STATE.ANSWERED).length,
    asides: (turn.asides ?? []).length,
    quizzes: quizzesOf(state).filter((quiz) => quizAfterTurn(quiz, turn.id)).length,
    review: reviewAfterTurn(state.review, turn.id),
  };
}

/**
 * 重试最后一轮（ADR-008）：整轮替换。一次转换内清空本轮产出，删除依附本轮的旁注、
 * 之后交卷或未交卷的小测、以本轮为截止的复盘；教学方式与模式取当前设置。
 * 传 `text` 表示编辑后重发，只对学生自己打字的消息生效，空文本是空操作。
 */
function retryLastTurn(state, action) {
  const turn = currentTurn(state);
  if (!turn || turn.status === TURN_STATUS.STREAMING || !action.runId) return state;

  let userMessage = turn.userMessage;
  if (action.text !== undefined) {
    const text = stripGate(String(action.text ?? '')).trim();
    if (!text || !canEditTurnMessage(turn)) return state;
    userMessage = { ...turn.userMessage, text };
  }
  if (!turnUserContent({ userMessage })) return state;

  const rest = { ...turn };
  delete rest.asides;
  delete rest.teachingStyle;
  const next = replaceLastTurn(state, {
    ...rest,
    ...teachingStyleField(state.teachingStyle),
    runId: action.runId,
    modeSnapshot: action.mode ?? turn.modeSnapshot ?? state.mode,
    status: TURN_STATUS.STREAMING,
    userMessage,
    modelMessages: [],
    parts: [],
    questions: [],
    contextUsage: null,
    usageModel: null,
    error: null,
    errorKind: null,
  });

  const kept = withQuizzes(next, quizzesOf(state).filter((quiz) => !quizAfterTurn(quiz, turn.id)));
  if (!reviewAfterTurn(state.review, turn.id)) return kept;
  const withoutReview = { ...kept };
  delete withoutReview.review;
  return withoutReview;
}

function handleRunFinished(state, action) {
  if (!isFinishingRun(state, action)) return state;

  const turn = currentTurn(state);
  const status = REASON_TO_STATUS[action.reason] ?? TURN_STATUS.FAILED;

  return replaceLastTurn(state, {
    ...turn,
    status,
    modelMessages: Array.isArray(action.responseMessages) ? action.responseMessages : [],
    contextUsage: sanitizeTokenUsage(action.contextUsage),
    usageModel: typeof action.usageModel === 'string' ? action.usageModel : null,
    error: action.error ? toErrorText(action.error) : turn.error,
    /**
     * 类别与错误文本同生共死：没有 error 就没有类别（取消走这条，因此 `errorKind` 必为 null）；
     * 有 error 时优先用运行层透传的 `endedBy`，缺省归 `failed`。
     */
    errorKind: action.error ? (action.errorKind ?? 'failed') : null,
  });
}

/**
 * 作答 / 跳过的统一处理。
 *
 * 一个 action 内完成四件事，顺序重要：
 *   写答案 → 问题改已答 → （该轮问题全部结束才）追加用户 turn → 起新运行
 *
 * 为什么必须原子：拆成 effect 会「重复渲染触发两次」，也会出现「还没答完就在生成」的混合态。
 * 防双击靠的是这里的条件——第一次处理完问题已不是 pending，第二次直接原样返回，
 * 而不是按钮上的 `disabled`。
 *
 * 为什么「全部结束」才起新一轮：一轮的几个问题是一个整体，
 * 模型要一次看到全部答案；否则每条答案都会单独触发一轮，问题会被拆散追问。
 */
function resolveAnswer(state, action, questionState) {
  const turn = currentTurn(state);
  if (!turn || turn.status !== TURN_STATUS.AWAITING_USER) return state;

  const index = turn.questions.findIndex(
    (question) => question.id === action.questionId && question.state === QUESTION_STATE.PENDING,
  );
  if (index < 0) return state;

  const isSkip = questionState === QUESTION_STATE.SKIPPED;
  const answer = isSkip ? null : stripGate(action.answer ?? '');
  // 空答案不构成一次作答；静默返回原状态（下拉/输入框的「提交」不会造出空答案）
  if (!isSkip && !answer.trim()) return state;

  const questions = [...turn.questions];
  questions[index] = {
    ...questions[index],
    answer,
    selectedLevel: isSkip ? null : (action.selectedLevel ?? null),
    state: questionState,
  };

  const answeredTurn = { ...turn, questions };
  const allResolved = questions.every((question) => question.state !== QUESTION_STATE.PENDING);

  // 还有问题没答：只更新，不起新运行
  if (!allResolved) return replaceLastTurn(state, answeredTurn);

  return startAnswerTurn(state, answeredTurn, action);
}

/**
 * 「直接讲给我」：目标题标为 explain，同轮其余待答题标为 deferred，立即起新一轮。
 * 一次转换内完成，第二次点击时已不是待答状态，直接原样返回。
 */
function explainQuestion(state, action) {
  const turn = currentTurn(state);
  if (!turn || turn.status !== TURN_STATUS.AWAITING_USER) return state;

  const isPending = (question) => question.state === QUESTION_STATE.PENDING;
  if (!turn.questions.some((question) => question.id === action.questionId && isPending(question))) {
    return state;
  }

  const questions = turn.questions.map((question) =>
    isPending(question)
      ? {
          ...question,
          state: QUESTION_STATE.SKIPPED,
          resolution:
            question.id === action.questionId ? RESOLUTION_EXPLAIN : RESOLUTION_DEFERRED,
        }
      : question,
  );
  return startAnswerTurn(state, { ...turn, questions }, action);
}

/**
 * 学生要求调整学习计划。
 * `requestText` 单独保存学生原话，`text` 里还有答案汇总，不能整体当作原话。
 */
function requestPlanChange(state, action) {
  const request = stripGate(action.text ?? '').trim();
  if (!request) return state;
  return startRequestTurn(state, action, `要求调整学习计划：${request}`, { source: 'plan_request', requestText: request });
}

/**
 * 「继续」的消息：附上计划里下一个没讲过的概念，让模型有明确的推进目标。
 * 没有计划或都讲过时只发固定文案。气泡与 TXT 只显示「继续」。
 */
export function continueMessage(turns) {
  const plan = projectLearningPlan(turns);
  if (!plan) return CONTINUE_TEXT;
  const taught = new Set(projectTaughtConcepts(turns));
  const next = plan.concepts.find((concept) => concept.id !== plan.currentConceptId && !taught.has(concept.id));
  return next ? `${CONTINUE_TEXT}按计划，下一个没讲过的概念是「${next.name}」。` : CONTINUE_TEXT;
}

/**
 * 「加进主线」：把浮窗里问的内容作为一轮发到主对话。
 * `text` 是发给导师的消息；`requestText` 只在学生自己在浮窗里写过问题时才有，算学生原话。
 */
function requestAsideInMain(state, action) {
  const text = stripGate(action.text ?? '').trim();
  if (!text) return state;
  const request = stripGate(action.requestText ?? '').trim();
  return startRequestTurn(state, action, text, { source: 'aside_request', ...(request ? { requestText: request } : {}) });
}

// ────────────────────────────── 旁注 ──────────────────────────────

/** 替换指定轮次（可以不是最后一轮）；找不到返回原状态。 */
function updateTurnById(state, turnId, update) {
  const index = state.turns.findIndex((turn) => turn?.id === turnId);
  if (!turnId || index < 0) return state;
  const next = update(state.turns[index]);
  if (!next || next === state.turns[index]) return state;
  const turns = [...state.turns];
  turns[index] = next;
  return { ...state, turns };
}

function updateAside(state, action, update) {
  return updateTurnById(state, action.turnId, (turn) => {
    const asides = Array.isArray(turn.asides) ? turn.asides : [];
    const index = asides.findIndex((aside) => aside.id === action.asideId);
    if (index < 0) return turn;
    const next = update(asides[index]);
    if (!next || next === asides[index]) return turn;
    const list = [...asides];
    list[index] = next;
    return { ...turn, asides: list };
  });
}

/**
 * 开始一次旁路讲解：新建旁注（带锚点与首问），或在已有旁注里追问、重试。
 * 同一个旁注同时只有一次调用；追问次数有上限；重试只在最后一条是没得到回答的提问时可用。
 */
function startAside(state, action) {
  if (!action.asideId || !action.runId) return state;
  const question = stripGate(action.question ?? '').trim();

  const target = state.turns.find((turn) => turn?.id === action.turnId);
  const exists = target && (target.asides ?? []).some((aside) => aside.id === action.asideId);
  if (target && !exists) {
    const anchor = normalizeAsideAnchor(action.anchor);
    if (!anchor || !question) return state;
    return updateTurnById(state, action.turnId, (turn) => {
      const created = {
        id: action.asideId,
        anchor,
        messages: [{ role: 'user', text: question }],
        status: ASIDE_STATUS.STREAMING,
        runId: action.runId,
        pending: '',
        createdAt: Number.isFinite(action.createdAt) ? action.createdAt : 0,
      };
      let asides = [...(turn.asides ?? []), created];
      if (asides.length > ASIDE_MAX_PER_TURN) {
        const drop = asides.findIndex((aside) => aside.status !== ASIDE_STATUS.STREAMING);
        asides = asides.filter((_, index) => index !== drop);
      }
      return { ...turn, asides };
    });
  }

  return updateAside(state, action, (aside) => {
    if (aside.status === ASIDE_STATUS.STREAMING) return aside;
    const last = aside.messages.at(-1);
    let messages = aside.messages;
    if (question) {
      if (last?.role !== 'assistant') return aside;
      if (aside.messages.filter((item) => item.role === 'user').length >= ASIDE_MAX_QUESTIONS) return aside;
      messages = [...messages, { role: 'user', text: question }];
    } else if (last?.role !== 'user') {
      return aside;
    }
    const rest = { ...aside };
    delete rest.detail;
    return { ...rest, messages, status: ASIDE_STATUS.STREAMING, runId: action.runId, pending: '' };
  });
}

/** 旁注事件守卫：同一次调用、且仍在进行中；迟到片段原样丢弃。 */
const isLiveAside = (aside, action) =>
  aside.status === ASIDE_STATUS.STREAMING && Boolean(action.runId) && aside.runId === action.runId;

function appendAsideDelta(state, action) {
  const delta = stripGate(action.delta);
  if (!delta) return state;
  return updateAside(state, action, (aside) =>
    isLiveAside(aside, action) ? { ...aside, pending: (aside.pending ?? '') + delta } : aside,
  );
}

const ASIDE_REASONS = new Set([ASIDE_STATUS.CANCELLED, ASIDE_STATUS.TIMEOUT, ASIDE_STATUS.FAILED]);

/** 收尾：成功时把最终文本记为一条回答；取消、超时、失败只改状态，丢掉流式中间态。 */
function finishAside(state, action) {
  return updateAside(state, action, (aside) => {
    if (!isLiveAside(aside, action)) return aside;
    const rest = { ...aside };
    delete rest.pending;
    if (action.reason === ASIDE_STATUS.COMPLETED) {
      const text = stripGate(action.text ?? aside.pending ?? '').trim();
      if (text) return { ...rest, messages: [...aside.messages, { role: 'assistant', text }], status: ASIDE_STATUS.COMPLETED };
      return { ...rest, status: ASIDE_STATUS.FAILED };
    }
    const status = ASIDE_REASONS.has(action.reason) ? action.reason : ASIDE_STATUS.FAILED;
    // 失败只留状态码供界面显示（不入库，不带响应体）
    const detail = status === ASIDE_STATUS.FAILED && /^HTTP \d{3}$/.test(action.detail ?? '') ? { detail: action.detail } : {};
    return { ...rest, status, ...detail };
  });
}

/** 「继续」：只在直接教学下可用。 */
function continueTeaching(state, action) {
  if (state.teachingStyle !== STYLE_DIRECT) return state;
  return startRequestTurn(state, action, continueMessage(state.turns), { source: 'continue' });
}

/** 不等答完就起新一轮：待答题全部暂缓，已答的题与请求一起发出，一次转换完成。 */
function startRequestTurn(state, action, lead, userMessage) {
  const turn = currentTurn(state);
  if (!turn || turn.status === TURN_STATUS.STREAMING) return state;
  if (!action.turnId || !action.runId) return state;

  const awaiting = turn.status === TURN_STATUS.AWAITING_USER;
  const questions = awaiting
    ? turn.questions.map((question) =>
        question.state === QUESTION_STATE.PENDING
          ? { ...question, state: QUESTION_STATE.SKIPPED, resolution: RESOLUTION_DEFERRED }
          : question,
      )
    : turn.questions;
  // 已完成的轮次此前已汇总过答案，不重复发送
  const active = awaiting ? questions.filter((question) => !isSuperseded(question)) : [];
  const text = [lead, serializeAnswers(active)].filter(Boolean).join('\n\n');

  return {
    ...state,
    turns: [
      ...state.turns.slice(0, -1),
      awaiting ? { ...turn, questions, status: TURN_STATUS.COMPLETED } : turn,
      createTurn({
        id: action.turnId,
        runId: action.runId,
        modeSnapshot: action.mode ?? turn.modeSnapshot ?? state.mode,
        teachingStyle: state.teachingStyle,
        userMessage: { text, ...userMessage },
      }),
    ],
  };
}

/** 该轮问题全部处理完：收尾本轮，并以答案汇总开启下一轮。 */
function startAnswerTurn(state, answeredTurn, action) {
  // 需要新轮次的身份；缺失说明调用方有 bug，宁可不动也不能造出没有身份的 turn
  if (typeof action.turnId !== 'string' || !action.turnId || typeof action.runId !== 'string' || !action.runId) {
    return state;
  }

  const activeQuestions = answeredTurn.questions.filter((question) => !isSuperseded(question));
  const single = activeQuestions.length === 1 ? activeQuestions[0] : null;
  const nextTurn = createTurn({
    id: action.turnId,
    runId: action.runId,
    modeSnapshot: action.mode ?? answeredTurn.modeSnapshot ?? state.mode,
    teachingStyle: state.teachingStyle,
    userMessage: {
      text: serializeAnswers(activeQuestions),
      source: 'answer',
      // 单题时带上来源问题，便于展示「这条回答对应哪张卡」；多题时没有单一问题可指。
      questionId: single ? single.id : null,
      selectedLevel: single ? single.selectedLevel : null,
    },
  });

  return {
    ...state,
    turns: [
      ...state.turns.slice(0, -1),
      // 该轮问题已全部结束，turn 不再等待用户；它的 modelMessages 仍进下一轮上下文
      { ...answeredTurn, status: TURN_STATUS.COMPLETED },
      nextTurn,
    ],
  };
}

/** 恢复历史里的旁注；没有时不带字段（旧会话保持原形状）。 */
function restoredAsides(value) {
  const asides = (Array.isArray(value) ? value : []).map(restoreAside).filter(Boolean);
  return asides.length > 0 ? { asides } : {};
}

// ────────────────────────────── 状态转换入口 ──────────────────────────────

/**
 * 所有状态转换的唯一入口。
 *
 * @param {Object} state  `createInitialState()` 的形状
 * @param {Object} action `{ type, ... }`；运行事件类 action 必须带 `runId`
 * @returns {Object} 新状态；无法识别的 action、迟到事件一律返回原状态
 */
export function reduceSession(state, action) {
  if (!state || !action || typeof action.type !== 'string') return state;
  const next = reduceAction(state, action);
  // 任何新开的一轮都可能要附上还没告知导师的小测结论；打开历史不算新开
  return action.type === 'OPEN_CONVERSATION' ? next : attachQuizNote(state, next);
}

function reduceAction(state, action) {
  switch (action.type) {
    // ── 用户命令 ──
    case 'SEND_MESSAGE': {
      const turn = currentTurn(state);
      // 运行中不接第二条输入；还有待答问题时不开始新一轮（答完或显式跳过才续轮）
      if (turn && turn.status === TURN_STATUS.STREAMING) return state;
      if (turn && turn.status === TURN_STATUS.AWAITING_USER) {
        if (turn.questions.some((question) => question.state === QUESTION_STATE.PENDING)) return state;
      }
      if (!action.turnId || !action.runId) return state;

      const text = stripGate(action.text ?? '').trim();
      if (!text) return state;

      return {
        ...state,
        conversationId: state.conversationId ?? action.conversationId ?? null,
        turns: [
          ...state.turns,
          createTurn({
            id: action.turnId,
            runId: action.runId,
            modeSnapshot: action.mode ?? state.mode,
            teachingStyle: state.teachingStyle,
            userMessage: { text, source: 'input' },
          }),
        ],
      };
    }

    case 'SUBMIT_ANSWER':
      return resolveAnswer(state, action, QUESTION_STATE.ANSWERED);

    case 'SKIP_QUESTION':
      return resolveAnswer(state, action, QUESTION_STATE.SKIPPED);

    case 'EXPLAIN_QUESTION':
      return explainQuestion(state, action);

    case 'REQUEST_PLAN_CHANGE':
      return requestPlanChange(state, action);

    case 'CONTINUE_TEACHING':
      return continueTeaching(state, action);

    // ── 旁注（概念浮窗）：可在任何轮次上进行，不影响主运行 ──
    case 'ASIDE_STARTED':
      return startAside(state, action);
    case 'ASIDE_DELTA':
      return appendAsideDelta(state, action);
    case 'ASIDE_FINISHED':
      return finishAside(state, action);
    case 'ASIDE_REQUESTED_IN_MAIN':
      return requestAsideInMain(state, action);

    // ── 小测：挂在会话上，不进模型上下文；结果按 E5 规则叠加到计划上 ──
    case 'QUIZ_CREATED':
      return createQuiz(state, action);
    case 'QUIZ_SUBMITTED':
      return submitQuiz(state, action);
    case 'QUIZ_FOLLOWUP':
      return quizFollowup(state, action);

    // ── 复盘：挂在会话上，只留最新一份；不改计划、不进模型上下文 ──
    case 'REVIEW_CREATED': {
      // afterTurnId：开始生成时的最新一轮（材料截止处），之后又学了新内容时界面可提示重新生成
      const known = state.turns.some((turn) => turn.id === action.afterTurnId);
      const afterTurnId = known ? action.afterTurnId : (currentTurn(state)?.id ?? null);
      const review = restoreReview({ ...action.review, createdAt: action.createdAt, afterTurnId });
      return review ? { ...state, review } : state;
    }

    /** 切换教学方式：任何时候可用，只影响之后新建的轮次。 */
    case 'CHANGE_TEACHING_STYLE': {
      const next = teachingStyleField(action.teachingStyle);
      if (next.teachingStyle === state.teachingStyle) return state;
      const rest = { ...state };
      delete rest.teachingStyle;
      return { ...rest, ...next };
    }

    /**
     * 取消只是**标记意图**：真正中断运行由 hook 持有 `AbortController` 完成，
     * 纯函数不能也不该 abort 任何东西。标记后同一个 `runId` 的后续片段全部被守卫丢弃。
     */
    case 'CANCEL_RUN': {
      const turn = currentTurn(state);
      if (!turn || turn.status !== TURN_STATUS.STREAMING) return state;
      if (action.runId && turn.runId !== action.runId) return state;
      return replaceLastTurn(state, { ...turn, status: TURN_STATUS.CANCELLED });
    }

    case 'RETRY_LAST_TURN':
      return retryLastTurn(state, action);

    /**
     * 切换模式。运行中或还有待答问题时不变更——问题是用某一轮的模式与提示词生成的，
     * 中途换模式会让「卡片属于哪种教学」说不清。
     */
    case 'SET_MODE': {
      const turn = currentTurn(state);
      if (turn && turn.status === TURN_STATUS.STREAMING) return state;
      if (turn && turn.status === TURN_STATUS.AWAITING_USER) {
        if (turn.questions.some((question) => question.state === QUESTION_STATE.PENDING)) return state;
      }
      if (!action.mode) return state;
      return { ...state, mode: action.mode };
    }

    /** 打开既有会话（从存储读出的 turns）。`streaming` 一律降级为 `interrupted`。 */
    case 'OPEN_CONVERSATION': {
      const turns = Array.isArray(action.turns) ? action.turns : [];
      const quizzes = (Array.isArray(action.quizzes) ? action.quizzes : []).map(restoreQuiz).filter(Boolean).slice(-QUIZ_KEEP);
      const review = restoreReview(action.review);
      return {
        ...(quizzes.length > 0 ? { quizzes } : {}),
        ...(review ? { review } : {}),
        conversationId: action.conversationId ?? null,
        mode: action.mode ?? null,
        ...teachingStyleField(action.teachingStyle),
        turns: turns.map((turn) => {
          const base = createTurn({
            id: turn?.id,
            runId: turn?.runId,
            modeSnapshot: turn?.modeSnapshot ?? null,
            teachingStyle: turn?.teachingStyle,
            userMessage: turn?.userMessage ?? null,
            status: turn?.status ?? TURN_STATUS.COMPLETED,
          });
          return {
            ...base,
            status: base.status === TURN_STATUS.STREAMING ? TURN_STATUS.INTERRUPTED : base.status,
            modelMessages: Array.isArray(turn?.modelMessages) ? turn.modelMessages : [],
            parts: Array.isArray(turn?.parts) ? turn.parts : [],
            questions: Array.isArray(turn?.questions) ? turn.questions : [],
            error: turn?.error ?? null,
            errorKind: typeof turn?.errorKind === 'string' ? turn.errorKind : null,
            contextUsage: sanitizeTokenUsage(turn?.contextUsage),
            usageModel: typeof turn?.usageModel === 'string' ? turn.usageModel : null,
            ...restoredAsides(turn?.asides),
          };
        }),
      };
    }

    // ── 运行层事件 ──
    case 'RUN_STARTED':
      return handleRunStarted(state, action);
    case 'TEXT_DELTA':
      return appendDelta(state, action, 'text');
    case 'REASONING_DELTA':
      return appendDelta(state, action, 'reasoning');
    case 'TOOL_STARTED':
      return handleToolStarted(state, action);
    case 'TOOL_INPUT_STARTED':
      return handleToolInputStarted(state, action);
    case 'TOOL_INPUT_DELTA':
      return handleToolInputDelta(state, action);
    case 'TOOL_COMPLETED':
      return handleToolCompleted(state, action);
    case 'TOOL_FAILED':
      return handleToolFailed(state, action);
    case 'RUN_FINISHED':
      return handleRunFinished(state, action);

    default:
      // 未识别的 action 不改变状态：拼写错误由测试暴露，而不是在生产里抛错中断会话
      return state;
  }
}

// ────────────────────────────── 模型上下文 ──────────────────────────────

/**
 * 只保留**已配对**的调用与结果，并丢掉 reasoning 与未知片段。
 *
 * 未配对的调用留在 `parts` 里展示与诊断，但不发送：
 * 只有 call 没有 result 的消息在某些端点会直接 400。
 */
function sanitizeModelMessages(messages) {
  if (!Array.isArray(messages)) return [];

  const callIds = new Set();
  const resultIds = new Set();
  for (const message of messages) {
    if (!message || !Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (part?.type === 'tool-call' && part.toolCallId) callIds.add(part.toolCallId);
      if (part?.type === 'tool-result' && part.toolCallId) resultIds.add(part.toolCallId);
    }
  }
  const paired = new Set([...callIds].filter((id) => resultIds.has(id)));

  const output = [];
  for (const message of messages) {
    if (!message || typeof message !== 'object') continue;

    if (typeof message.content === 'string') {
      const text = stripGate(message.content);
      if (text.trim()) output.push({ role: message.role, content: text });
      continue;
    }
    if (!Array.isArray(message.content)) continue;

    const parts = [];
    for (const part of message.content) {
      if (!part || typeof part !== 'object') continue;

      if (part.type === 'text') {
        const text = stripGate(part.text ?? '');
        if (text.trim()) parts.push({ type: 'text', text });
        continue;
      }
      if (part.type === 'tool-call') {
        if (!paired.has(part.toolCallId)) continue;
        parts.push({
          type: 'tool-call',
          toolCallId: part.toolCallId,
          toolName: part.toolName,
          input: part.input,
        });
        continue;
      }
      if (part.type === 'tool-result') {
        if (!paired.has(part.toolCallId)) continue;
        parts.push({
          type: 'tool-result',
          toolCallId: part.toolCallId,
          toolName: part.toolName,
          output: part.output,
        });
        continue;
      }
      // reasoning 及其它片段一律不进上下文
    }

    if (parts.length > 0) output.push({ role: message.role, content: parts });
  }

  return output;
}

/**
 * 组装下一轮的模型上下文。
 *
 * 顺序严格为：turn 的用户消息 → 该轮的 assistant/tool 消息 → 下一轮……
 * 只纳入状态为 `awaiting_user` / `completed` 的 turn（运行失败、被取消、
 * 刷新中断的轮次不发送，避免把半截内容当成模型说过的话）。
 *
 * @param {Array} turns
 * @returns {Array<{role: string, content: string|Array}>}
 */
export function buildModelContext(turns) {
  const messages = [];

  for (const turn of Array.isArray(turns) ? turns : []) {
    if (!turn || !CONTEXT_ELIGIBLE_STATUSES.has(turn.status)) continue;

    const userText = turnUserContent(turn);
    if (userText) messages.push({ role: 'user', content: userText });

    messages.push(...sanitizeModelMessages(turn.modelMessages));
  }

  return messages;
}

// ────────────────────────────── 展示投影 ──────────────────────────────

/**
 * 生成渲染数据：有序片段 + 工具卡 + 问题卡。
 * 只做投影，不改状态、不产生新数据；页面拿到什么就渲染什么。
 */
export function projectTurns(turns) {
  return (Array.isArray(turns) ? turns : []).map((turn) => {
    const blocks = [];

    for (const part of Array.isArray(turn?.parts) ? turn.parts : []) {
      if (!part) continue;

      if (part.type === 'text' || part.type === 'reasoning') {
        const last = blocks[blocks.length - 1];
        // 合并键必须带 `runId`：AI SDK 的 text 片段 id 是**每次流内自增**的（实测两次独立运行
        // 都是 `0`），只比 `partId` 会让重试后的新正文被拼到旧正文后面。
        const sameRun = last?.runId === (part.runId ?? null);
        if (last && last.type === part.type && last.partId === part.partId && sameRun) {
          last.text += part.text ?? '';
        } else {
          blocks.push({
            type: part.type,
            partId: part.partId ?? null,
            runId: part.runId ?? null,
            text: part.text ?? '',
          });
        }
        continue;
      }

      if (part.type === 'tool') {
        blocks.push({
          type: 'tool',
          toolCallId: part.toolCallId ?? null,
          toolName: part.toolName ?? null,
          status: part.status ?? TOOL_PART_STATUS.RUNNING,
          input: part.input ?? null,
          partialInput: part.partialInput ?? null,
          output: part.output ?? null,
          error: part.error ?? null,
        });
      }
    }

    return {
      id: turn.id,
      runId: turn.runId,
      mode: turn.modeSnapshot ?? null,
      status: turn.status,
      userText: turn.userMessage?.text ?? '',
      userSource: turn.userMessage?.source ?? null,
      blocks,
      // 问题卡按 questions 顺序渲染，数量与调用数一致
      questions: (Array.isArray(turn.questions) ? turn.questions : []).map((question) => ({
        id: question.id,
        toolCallId: question.toolCallId,
        text: question.text,
        options: question.options,
        optionsStatus: question.optionsStatus,
        answer: question.answer,
        selectedLevel: question.selectedLevel,
        state: question.state,
        resolution: question.resolution ?? null,
        refs: question.refs ?? [],
      })),
      error: turn.error ?? null,
      errorKind: turn.errorKind ?? null,
      asides: (Array.isArray(turn.asides) ? turn.asides : []).map((aside) => ({
        id: aside.id,
        anchor: aside.anchor,
        messages: aside.messages,
        status: aside.status,
        pending: aside.status === ASIDE_STATUS.STREAMING ? (aside.pending ?? '') : '',
        detail: aside.detail ?? null,
      })),
    };
  });
}

/**
 * 一轮讲解的正文（浮窗材料用）：只取该轮最近一次运行的正文；没有则取全部正文。
 * 工具卡、推理不在其中。
 */
export function turnLectureText(turn) {
  const texts = (Array.isArray(turn?.parts) ? turn.parts : []).filter((part) => part?.type === 'text');
  const latest = texts.filter((part) => part.runId === turn.runId);
  return stripGate((latest.length > 0 ? latest : texts).map((part) => part.text ?? '').join('')).trim();
}

/**
 * 学生自己写的原文：自由输入、计划调整要求、手动作答、「加进主线」时在浮窗里写的问题。
 * 点选的候选答案由副模型生成，不算学生原话；浮窗里的问答本身也不算。
 */
export function collectStudentTexts(turns) {
  const texts = [];
  for (const turn of Array.isArray(turns) ? turns : []) {
    const message = turn?.userMessage;
    if (message?.source === 'input') texts.push(message.text);
    // 计划调整、「加进主线」只认学生自己写的那部分
    if (message?.source === 'plan_request' || message?.source === 'aside_request') texts.push(message.requestText);
    for (const question of Array.isArray(turn?.questions) ? turn.questions : []) {
      if (question?.state === QUESTION_STATE.ANSWERED && !question.selectedLevel) texts.push(question.answer);
    }
  }
  return texts.map((text) => stripGate(text).trim()).filter(Boolean);
}

/**
 * 当前学习计划的投影，与模型上下文同口径：只认状态合格的轮次。
 * 正在运行的轮次取本次运行已完成的更新，便于实时显示；取消或失败后自动回到上一份。
 */
export function projectLearningPlan(turns, quizzes) {
  const list = Array.isArray(turns) ? turns : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const plan = planOfTurn(list[i]);
    if (plan) return overlayQuizzes(plan, i, list, quizzes);
  }
  return null;
}

/**
 * 计划快照 + 之后交卷的小测：交卷时的最新一轮不早于快照所在轮才叠加
 * （更早的已经作为计划工具的起点并进了这份快照），按交卷时间先后。
 */
function overlayQuizzes(plan, planIndex, turns, quizzes) {
  const submitted = (Array.isArray(quizzes) ? quizzes : []).filter(isSubmitted);
  if (submitted.length === 0) return plan;
  const position = new Map(turns.map((turn, index) => [turn?.id, index]));
  return submitted
    .filter((quiz) => (position.get(quiz.afterTurnId) ?? -1) >= planIndex)
    .sort((a, b) => a.submittedAt - b.submittedAt)
    .reduce((current, quiz) => applyQuizResults(current, quiz.results), plan);
}

/**
 * 复盘材料的来源：计划、讲过的概念（状态、前置名、小测成绩、讲解、相关的图）、编号后的学生作答。
 *
 * 概念归属按「当时的当前概念」：学生消息算到这一轮开始前的当前概念，题目与图算到这一轮更新后的。
 * 只看已完成或等待作答的轮次；作废的题不算。没有计划或没讲过的概念时返回 null。
 *
 * @returns {{ plan: Object, concepts: Object[], answers: Object[], figureIds: Set<string> } | null}
 */
export function buildReviewSource(turns, quizzes) {
  const list = Array.isArray(turns) ? turns : [];
  const plan = projectLearningPlan(list, quizzes);
  const taught = new Set(projectTaughtConcepts(list));
  if (!plan || taught.size === 0) return null;
  const names = new Map(plan.concepts.map((concept) => [concept.id, concept.name]));
  const references = projectReferences(list);

  const figures = new Map();
  const answers = [];
  let current = '';
  for (const turn of list) {
    if (!CONTEXT_ELIGIBLE_STATUSES.has(turn?.status)) continue;
    const message = turn.userMessage;
    const own =
      message?.source === 'input'
        ? message.text
        : message?.source === 'plan_request' || message?.source === 'aside_request'
          ? message.requestText
          : '';
    if (stripGate(own).trim()) answers.push({ kind: 'input', conceptId: current, text: stripGate(own).trim(), source: { turnId: turn.id } });

    const turnPlan = planOfTurn(turn);
    if (turnPlan?.currentConceptId) current = turnPlan.currentConceptId;

    for (const part of Array.isArray(turn.parts) ? turn.parts : []) {
      const figure = part?.type === 'tool' ? figureFromToolOutput(part.toolName, part.output) : null;
      if (!figure || !current || !references.has(figure.refId)) continue;
      const entry = figures.get(current) ?? [];
      if (!entry.some((item) => item.refId === figure.refId)) entry.push(figure);
      figures.set(current, entry);
    }

    for (const question of Array.isArray(turn.questions) ? turn.questions : []) {
      if (isSuperseded(question) || question.state === QUESTION_STATE.PENDING) continue;
      const kind =
        question.state === QUESTION_STATE.ANSWERED
          ? question.selectedLevel ? 'picked' : 'written'
          : question.resolution === RESOLUTION_EXPLAIN
            ? 'explain'
            : question.resolution === RESOLUTION_DEFERRED
              ? 'deferred'
              : 'skipped';
      answers.push({
        kind,
        conceptId: current,
        question: stripGate(question.text).trim(),
        text: question.state === QUESTION_STATE.ANSWERED ? stripGate(question.answer).trim() : '',
        source: { turnId: turn.id, questionId: question.id },
      });
    }
  }

  const scores = new Map();
  for (const quiz of quizzesOf({ quizzes }).filter(isSubmitted)) {
    for (const item of quiz.results) {
      const entry = scores.get(item.conceptId) ?? { correct: 0, total: 0 };
      scores.set(item.conceptId, { correct: entry.correct + item.correct, total: entry.total + item.total });
    }
  }

  const concepts = plan.concepts
    .filter((concept) => taught.has(concept.id))
    .map((concept) => {
      const anchor = references.get(`concept:${concept.id}`)?.anchor;
      const turn = anchor ? list.find((item) => turnAnchor(item.id) === anchor) : null;
      return {
        id: concept.id,
        name: concept.name,
        status: concept.status,
        requires: concept.requires.map((id) => names.get(id) ?? id),
        lecture: turn ? turnLectureText(turn) : '',
        figures: figures.get(concept.id) ?? [],
        ...(scores.has(concept.id) ? { quiz: scores.get(concept.id) } : {}),
      };
    });
  return {
    plan,
    concepts,
    answers: answers.map((answer, index) => ({ number: index + 1, ...answer })),
    figureIds: new Set([...references.values()].filter((item) => item.kind === 'figure').map((item) => item.ref)),
  };
}

/**
 * 复盘误解的来源 → 当时的原话（只在应用内展开显示）。
 * 题目：`{ kind:'question', question, answer, picked, skipped }`；消息：`{ kind:'message', text }`；
 * 轮次或题目已不存在（例如重试作废）时返回 null。
 */
export function findReviewOriginal(turns, source) {
  const turn = (Array.isArray(turns) ? turns : []).find((item) => item?.id === source?.turnId);
  if (!turn) return null;
  if (source.questionId) {
    const question = (turn.questions ?? []).find((item) => item.id === source.questionId);
    if (!question || isSuperseded(question)) return null;
    return {
      kind: 'question',
      question: stripGate(question.text).trim(),
      answer: question.state === QUESTION_STATE.ANSWERED ? stripGate(question.answer).trim() : '',
      picked: Boolean(question.selectedLevel),
      skipped: question.state === QUESTION_STATE.SKIPPED,
    };
  }
  const message = turn.userMessage;
  const text = message?.source === 'input' ? message.text : message?.requestText;
  return stripGate(text).trim() ? { kind: 'message', text: stripGate(text).trim() } : null;
}

/**
 * 出题材料的来源：讲过的概念（按计划顺序）及各自成为当前概念那一轮的讲解。
 * 没有计划或没讲过的概念时返回 null。
 */
export function buildQuizSource(turns, quizzes) {
  const list = Array.isArray(turns) ? turns : [];
  const plan = projectLearningPlan(list, quizzes);
  const taught = new Set(projectTaughtConcepts(list));
  if (!plan || taught.size === 0) return null;
  const references = projectReferences(list);
  const concepts = plan.concepts
    .filter((concept) => taught.has(concept.id))
    .map((concept) => {
      const anchor = references.get(`concept:${concept.id}`)?.anchor;
      const turn = anchor ? list.find((item) => turnAnchor(item.id) === anchor) : null;
      return { id: concept.id, name: concept.name, status: concept.status, lecture: turn ? turnLectureText(turn) : '' };
    });
  return { plan, concepts };
}

function planOfTurn(turn) {
  if (turn?.status === TURN_STATUS.STREAMING) {
    const part = (turn.parts ?? []).findLast(
      (item) =>
        item?.type === 'tool' &&
        item.toolName === PLAN_TOOL_NAME &&
        item.runId === turn.runId &&
        planFromToolOutput(item.output),
    );
    return part ? planFromToolOutput(part.output) : null;
  }
  return CONTEXT_ELIGIBLE_STATUSES.has(turn?.status) ? planFromMessages(turn.modelMessages) : null;
}

/** 讲到过的概念：曾成为当前概念、且仍在当前计划里，按计划顺序。不改计划数据。 */
export function projectTaughtConcepts(turns) {
  const plan = projectLearningPlan(turns);
  if (!plan) return [];
  const taught = new Set(turns.map((turn) => planOfTurn(turn)?.currentConceptId));
  return plan.concepts.map((concept) => concept.id).filter((id) => taught.has(id));
}

/** 跳转目标的标识：图用编号，讲解用所在轮。 */
export const turnAnchor = (turnId) => `turn:${turnId}`;

/**
 * 页面上可跳转的引用目标：`ref → { ref, kind, title, anchor, number? }`。
 * 图按出现顺序编号；概念指向它最近一次成为当前概念的那一轮。没有编号的旧图不在其中。
 */
export function projectReferences(turns) {
  const references = new Map();
  let number = 0;
  let currentConceptId = '';
  for (const turn of Array.isArray(turns) ? turns : []) {
    for (const part of Array.isArray(turn?.parts) ? turn.parts : []) {
      const figure = part?.type === 'tool' ? figureFromToolOutput(part.toolName, part.output) : null;
      if (!figure || references.has(figure.refId)) continue;
      number += 1;
      references.set(figure.refId, {
        ref: figure.refId, kind: 'figure', number, title: figure.title, anchor: figure.refId,
      });
    }
    const plan = planOfTurn(turn);
    if (!plan || plan.currentConceptId === currentConceptId) continue;
    currentConceptId = plan.currentConceptId;
    const concept = plan.concepts.find((item) => item.id === currentConceptId);
    if (!concept) continue;
    const ref = `concept:${concept.id}`;
    references.set(ref, { ref, kind: 'concept', title: concept.name, anchor: turnAnchor(turn.id) });
  }
  return references;
}

/**
 * 某条旁注发给模型的消息：计划目标与约定、所问概念（名称、前置）、选中片段、所在轮的讲解与题目，
 * 再加浮窗内的问答。概念的讲解取它成为当前概念的那一轮；没讲过时取旁注所在轮。
 * 主对话的上下文不经过这里。
 */
export function buildAsideRequest(turns, turnId, asideId) {
  const list = Array.isArray(turns) ? turns : [];
  const turn = list.find((item) => item?.id === turnId);
  const aside = turn?.asides?.find((item) => item.id === asideId);
  if (!aside) return [];
  const plan = projectLearningPlan(list);
  const conceptId = aside.anchor?.conceptId;
  const concept = conceptId ? plan?.concepts.find((item) => item.id === conceptId) : null;
  const names = new Map((plan?.concepts ?? []).map((item) => [item.id, item.name]));
  const anchor = conceptId ? projectReferences(list).get(`concept:${conceptId}`)?.anchor : null;
  const source = (anchor && list.find((item) => turnAnchor(item.id) === anchor)) || turn;
  const questions = (source.questions ?? []).map((question) => stripGate(question.text)).filter(Boolean);
  const material = buildAsideMaterial({
    plan,
    concept: concept ? { name: concept.name, requires: concept.requires.map((id) => names.get(id) ?? id) } : null,
    quote: aside.anchor?.quote,
    quiz: aside.anchor?.quiz,
    turnText: [turnLectureText(source), ...questions].filter(Boolean).join('\n\n'),
  });
  return buildAsideMessages({ material, messages: aside.messages });
}

/**
 * 派生视图状态。
 *
 * `isRunning` / `pendingQuestions` 等一律由 turns 现算，**不新增可写布尔量**：
 * 双写的布尔量会被迟到事件写回旧值，这是旧实现「旧流污染新会话」的同源问题。
 */
export function deriveViewState(state) {
  const turn = currentTurn(state);
  const isRunning = turn?.status === TURN_STATUS.STREAMING;
  const isAwaitingUser = turn?.status === TURN_STATUS.AWAITING_USER;

  const pendingQuestions = isAwaitingUser
    ? (Array.isArray(turn.questions) ? turn.questions : [])
        .filter((question) => question.state === QUESTION_STATE.PENDING)
        .map((question) => ({ ...question }))
    : [];

  return {
    conversationId: state?.conversationId ?? null,
    mode: state?.mode ?? null,
    teachingStyle: state?.teachingStyle ?? null,
    turns: Array.isArray(state?.turns) ? state.turns : [],
    turn,
    isRunning,
    isAwaitingUser,
    pendingQuestions,
    canSendMessage: !isRunning && pendingQuestions.length === 0,
    canCancel: Boolean(isRunning),
    canContinue: Boolean(turn) && !isRunning && state?.teachingStyle === STYLE_DIRECT,
    // 已选的方式与正在进行的这一轮不同，要到下一轮才生效
    styleChangePending:
      (isRunning || pendingQuestions.length > 0) && (turn?.teachingStyle ?? null) !== (state?.teachingStyle ?? null),
    canChangeMode: !isRunning && pendingQuestions.length === 0,
    canRetryLastTurn: Boolean(turn) && !isRunning && Boolean(turnUserContent(turn)),
    canEditLastTurn: !isRunning && canEditTurnMessage(turn),
    error: turn?.error ?? null,
  };
}

export default reduceSession;
