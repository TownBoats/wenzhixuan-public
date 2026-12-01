/**
 * 会话 hook：持有 reducer 状态，分配会话/轮次/运行 ID，管理 AbortController，
 * 并把运行事件转成 action。
 *
 * - 只向页面暴露数据与命令，不暴露 setter 或 dispatch
 * - 状态转换全部在 `reduceSession`；运行状态由 `deriveViewState` 派生
 * - 命令可安全重复调用：运行中重发、双击、无运行时取消都是空操作
 */

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';

import { MODE_SOCRATIC, getModeForStyle } from '../agent/modes.js';
import { runTeachingAgent } from '../agent/runTeachingAgent.js';
import { buildQuizMaterial, generateQuiz } from '../agent/services/generateQuiz.js';
import { generateReview } from '../agent/services/generateReview.js';
import { streamAside, SIDE_CANCELLED, SIDE_OK, SIDE_TIMEOUT } from '../agent/services/sideCall.js';
import {
  ASIDE_STATUS,
  buildAsideRequest,
  buildModelContext,
  buildQuizSource,
  buildReviewSource,
  collectStudentTexts,
  projectQuizEvidence,
  turnUserContent,
  projectLearningPlan,
  projectRetryImpact,
  createInitialState,
  deriveViewState,
  projectReferences,
  projectTaughtConcepts,
  projectTurns,
  reduceSession,
} from '../utils/conversationState.js';

/** 规范事件 → action 类型。事件本身已经带 `runId`，会话层只做归属过滤。 */
const EVENT_ACTION_TYPES = Object.freeze({
  'run-started': 'RUN_STARTED',
  'text-delta': 'TEXT_DELTA',
  'reasoning-delta': 'REASONING_DELTA',
  'tool-input-started': 'TOOL_INPUT_STARTED',
  'tool-input-delta': 'TOOL_INPUT_DELTA',
  'tool-started': 'TOOL_STARTED',
  'tool-completed': 'TOOL_COMPLETED',
  'tool-failed': 'TOOL_FAILED',
});

let fallbackSequence = 0;

/**
 * 运行身份由会话层生成。纯函数层不许造 ID，所以生成只发生在这里。
 * 没有 `randomUUID` 的环境（少数测试运行时）用一个进程内自增序列兜底，仍保证唯一。
 */
function createId() {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (typeof uuid === 'string') return uuid;
  fallbackSequence += 1;
  return `run-${Date.now().toString(36)}-${fallbackSequence.toString(36)}`;
}

/**
 * 新运行的上下文：**已完成 turn 的全部消息 + 本轮用户消息**。
 *
 * 为什么不是直接 `buildModelContext(turns)`：该函数只纳入已完成的 turn，
 * 而正要开跑的这一轮还是 `streaming`，它的用户消息必须显式补上（不改纯函数）。
 * 用户答案的文本由 reducer 生成（固定模板），这里只搬运 `userMessage.text`。
 */
function contextForRun(nextState) {
  const turn = nextState?.turns?.at(-1);
  const messages = buildModelContext(nextState?.turns ?? []);
  // 学生消息 + 程序附上的小测结论句（只在新开那一轮附一次）
  const userText = turnUserContent(turn);
  if (userText) messages.push({ role: 'user', content: userText });
  return messages;
}

/** 旁路调用结果 → 旁注收尾原因。 */
function asideReason(status) {
  if (status === SIDE_OK) return ASIDE_STATUS.COMPLETED;
  if (status === SIDE_CANCELLED) return ASIDE_STATUS.CANCELLED;
  if (status === SIDE_TIMEOUT) return ASIDE_STATUS.TIMEOUT;
  return ASIDE_STATUS.FAILED;
}

/**
 * @param {Object} params
 * @param {Object} params.modes    `modes.js` 的 `createModes()` 产物（id → 模式对象），由页面装配
 * @param {string} [params.mode]   初始模式 id
 * @param {Object} params.config   主模型配置快照（每次运行前由页面传入，hook 不读配置层）
 * @param {Object} [params.optionConfig]      副模型配置快照
 * @param {string} [params.optionSystemPrompt] 副模型提示词
 * @param {(record: Object) => void} [params.onDebug] 调试记录回调；不传则不产生记录
 * @param {string} [params.conversationId]     续接既有会话时传入
 * @param {Function} [params.runner]           运行层入口（默认 `runTeachingAgent`；测试可注入假运行层）
 * @param {string} [params.asidePrompt]        概念浮窗的讲解指令（页面从 `modePrompts` 传入）
 * @param {Function} [params.asideRunner]      旁路调用入口（默认 `streamAside`；测试可注入）
 * @param {string} [params.quizPrompt]         小测出题指令（页面从 `modePrompts` 传入）
 * @param {Function} [params.quizRunner]       出题入口（默认 `generateQuiz`；测试可注入）
 * @param {string} [params.reviewPrompt]       复盘写作指令（页面从 `modePrompts` 传入）
 * @param {Function} [params.reviewRunner]     复盘生成入口（默认 `generateReview`；测试可注入）
 */
export function useChatSession({
  modes,
  mode = MODE_SOCRATIC,
  config,
  optionConfig,
  optionSystemPrompt,
  conversationId = null,
  onDebug,
  runner = runTeachingAgent,
  asidePrompt = '',
  asideRunner = streamAside,
  quizPrompt = '',
  quizRunner = generateQuiz,
  reviewPrompt = '',
  reviewRunner = generateReview,
} = {}) {
  const [state, dispatch] = useReducer(reduceSession, undefined, () =>
    createInitialState({ conversationId, mode }),
  );

  /**
   * `stateRef` 是「最新已知状态」的镜像。
   *
   * 为什么需要它：一次点击里要「先判断能不能发、再算上下文、再起运行」，
   * 而 `useReducer` 的更新要到下次渲染才可见；两次快速点击都会读到同一个旧 `state`。
   * 这里在派发的同时把纯函数算出的结果写进镜像，第二条命令读到的就是「已有一条 turn 在跑」，
   * 于是被 reducer 的守卫挡掉——**防双击仍然在 reducer 里，镜像只让判断及时**。
   * 它不参与渲染，也不代表运行状态（`isRunning` 始终来自 `deriveViewState`）。
   */
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  /** 当前运行的控制器：`{ runId, controller }`。属于「这次运行」，随 runId 管理。 */
  const controllerRef = useRef(null);

  /** 旁路调用的控制器：asideId → `{ runId, controller }`，与主运行互不影响。 */
  const asideControllersRef = useRef(new Map());
  const abortAsides = useCallback(() => {
    for (const { controller } of asideControllersRef.current.values()) controller.abort();
    asideControllersRef.current.clear();
  }, []);

  /** 出题：一次只出一组；状态只在内存里（生成中 / 失败），出好的题才进会话。 */
  const quizControllerRef = useRef(null);
  const [quizStatus, setQuizStatus] = useState({ status: 'idle' });
  const abortQuiz = useCallback(() => {
    quizControllerRef.current?.abort();
    quizControllerRef.current = null;
    setQuizStatus({ status: 'idle' });
  }, []);

  /** 复盘生成：同出题，状态只在内存里，生成好的才进会话。 */
  const reviewControllerRef = useRef(null);
  const [reviewStatus, setReviewStatus] = useState({ status: 'idle' });
  const abortReview = useCallback(() => {
    reviewControllerRef.current?.abort();
    reviewControllerRef.current = null;
    setReviewStatus({ status: 'idle' });
  }, []);

  const modesRef = useRef(modes);
  modesRef.current = modes;

  // 用 ref 透传：开关调试不应重建运行命令
  const onDebugRef = useRef(onDebug);
  onDebugRef.current = onDebug;

  /** 派发一次状态转换，并把结果同步到镜像；返回 null 表示这次命令是空操作。 */
  const apply = useCallback((action) => {
    const next = reduceSession(stateRef.current, action);
    if (next === stateRef.current) return null;
    stateRef.current = next;
    dispatch(action);
    return next;
  }, []);

  /**
   * 跑一次运行。
   *
   * `run-finished` 不在这里的事件回调里落地：事件本身不带 `error`，而运行层返回值带。
   * 统一等 Promise 结束后用返回值派发一次，保证「一次运行恰好一次收尾」且错误不丢。
   */
  const startRun = useCallback(
    async ({ turnId, runId, messages }) => {
      // 取该轮记录的方式：生成中切换不影响本轮；重试时 reducer 已把它改成当前设置
      const style = stateRef.current.turns.find((turn) => turn.id === turnId)?.teachingStyle;
      let modeObject = null;
      try {
        modeObject = getModeForStyle(modesRef.current, stateRef.current.mode, style);
      } catch {
        // 装配缺失：下面以失败收尾
      }
      if (!modeObject) {
        apply({
          type: 'RUN_FINISHED',
          runId,
          reason: 'failed',
          responseMessages: [],
          error: new Error('会话层缺少模式对象：请把 createModes() 的产物传给 useChatSession'),
          errorKind: 'failed',
        });
        return null;
      }

      const controller = new AbortController();
      controllerRef.current = { runId, controller };

      const handleEvent = (event) => {
        const type = EVENT_ACTION_TYPES[event?.type];
        if (!type) return; // `run-finished` 由下面统一处理
        apply({ ...event, type });
      };

      // 交过小测时，计划工具的起点用叠加后的计划，并照收程序生成的小测证据
      const quizzes = stateRef.current.quizzes ?? [];
      const quizInputs =
        quizzes.length > 0
          ? {
              initialPlan: projectLearningPlan(stateRef.current.turns, quizzes),
              quizEvidence: projectQuizEvidence(quizzes),
            }
          : {};

      try {
        const result = await runner({
          conversationId: stateRef.current.conversationId,
          turnId,
          runId,
          mode: modeObject,
          config,
          messages,
          ...quizInputs,
          studentTexts: collectStudentTexts(stateRef.current.turns),
          optionConfig,
          optionSystemPrompt,
          abortSignal: controller.signal,
          onEvent: handleEvent,
          onDebug: onDebugRef.current ? (record) => onDebugRef.current?.(record) : undefined,
        });

        apply({
          type: 'RUN_FINISHED',
          runId,
          reason: result?.reason ?? 'failed',
          responseMessages: result?.responseMessages ?? [],
          error: result?.error ?? null,
          // 失败类别来自运行层的 `endedBy`：超时与取消是两件事，
          // 只靠 error.message 区分不了（两者原文都是「运行已中断」）。
          errorKind: result?.endedBy ?? null,
          contextUsage: result?.contextUsage ?? null,
          usageModel: config?.model ?? null,
        });
        return result ?? null;
      } catch (error) {
        apply({
          type: 'RUN_FINISHED',
          runId,
          reason: 'failed',
          responseMessages: [],
          error,
          errorKind: 'failed',
        });
        return null;
      } finally {
        // 只清理自己这一轮的控制器，避免覆盖后来者的
        if (controllerRef.current?.runId === runId) controllerRef.current = null;
      }
    },
    [apply, config, optionConfig, optionSystemPrompt, runner],
  );

  /** 取消当前运行：只 abort 这一轮自己的控制器，没有运行时空操作。 */
  const cancelRun = useCallback(() => {
    const turn = stateRef.current.turns.at(-1);
    if (!turn || turn.status !== 'streaming') return;
    apply({ type: 'CANCEL_RUN', runId: turn.runId });
    if (controllerRef.current?.runId === turn.runId) {
      controllerRef.current.controller.abort();
    }
  }, [apply]);

  /** 发送一条用户输入，并开跑新一轮。运行中 / 有待答问题时是空操作。 */
  const sendMessage = useCallback(
    (text) => {
      const current = stateRef.current;
      const turnId = createId();
      const runId = createId();
      const nextState = apply({
        type: 'SEND_MESSAGE',
        conversationId: current.conversationId ?? createId(),
        turnId,
        runId,
        mode: current.mode,
        text,
      });
      if (!nextState) return null;
      return startRun({ turnId, runId, messages: contextForRun(nextState) });
    },
    [apply, startRun],
  );

  /** 作答 / 跳过的共同骨架：一次 action 完成「写答案 + 问题改状态 +（必要时）起新一轮」。 */
  const resolveQuestion = useCallback(
    (type, { questionId, answer, selectedLevel }) => {
      const current = stateRef.current;
      const turnId = createId();
      const runId = createId();
      const nextState = apply({
        type,
        questionId,
        answer,
        selectedLevel,
        turnId,
        runId,
        mode: current.mode,
      });
      if (!nextState) return null;

      // 还有问题没答：只更新状态，不起新一轮（一轮的答案一起进上下文）
      const turn = nextState.turns.at(-1);
      if (!turn || turn.id !== turnId || turn.status !== 'streaming') return null;
      return startRun({ turnId, runId, messages: contextForRun(nextState) });
    },
    [apply, startRun],
  );

  const submitAnswer = useCallback(
    (payload) => resolveQuestion('SUBMIT_ANSWER', payload ?? {}),
    [resolveQuestion],
  );

  const skipQuestion = useCallback(
    (payload) => resolveQuestion('SKIP_QUESTION', payload ?? {}),
    [resolveQuestion],
  );

  /** 「直接讲给我」：立即起新一轮，同轮其余待答题暂缓。 */
  const explainQuestion = useCallback(
    (payload) => resolveQuestion('EXPLAIN_QUESTION', payload ?? {}),
    [resolveQuestion],
  );

  /** 要求调整学习计划：立即起新一轮，待答题暂缓。运行中或空文本是空操作。 */
  const requestPlanChange = useCallback(
    (text) => {
      const turnId = createId();
      const runId = createId();
      const nextState = apply({
        type: 'REQUEST_PLAN_CHANGE',
        text,
        turnId,
        runId,
        mode: stateRef.current.mode,
      });
      if (!nextState) return null;
      return startRun({ turnId, runId, messages: contextForRun(nextState) });
    },
    [apply, startRun],
  );

  /** 直接教学的「继续」：立即起新一轮，待答题暂缓。 */
  const continueTeaching = useCallback(() => {
    const turnId = createId();
    const runId = createId();
    const nextState = apply({ type: 'CONTINUE_TEACHING', turnId, runId, mode: stateRef.current.mode });
    if (!nextState) return null;
    return startRun({ turnId, runId, messages: contextForRun(nextState) });
  }, [apply, startRun]);

  /** 切换教学方式（`direct` 或空）：不起运行，下一轮生效。 */
  const changeTeachingStyle = useCallback(
    (teachingStyle) => Boolean(apply({ type: 'CHANGE_TEACHING_STYLE', teachingStyle })),
    [apply],
  );

  /**
   * 重试最后一轮（ADR-008）：整轮替换后重跑；传 `text` 为编辑后重发（只限学生自己打字的消息）。
   * 依附这一轮的旁注、出题、复盘生成先中止，迟到结果因 ID 不再存在或控制器已换而丢弃。
   * 上下文 =「该轮之前的各轮 + 该轮（可能已编辑的）用户消息」。
   */
  const retryLastTurn = useCallback(
    ({ text } = {}) => {
      const current = stateRef.current;
      const turn = current.turns.at(-1);
      if (!turn || turn.status === 'streaming') return null;

      const runId = createId();
      const nextState = apply({ type: 'RETRY_LAST_TURN', runId, turnId: turn.id, mode: current.mode, text });
      if (!nextState) return null;

      for (const aside of turn.asides ?? []) {
        asideControllersRef.current.get(aside.id)?.controller.abort();
        asideControllersRef.current.delete(aside.id);
      }
      abortQuiz();
      abortReview();

      const messages = buildModelContext(nextState.turns.slice(0, -1));
      messages.push({ role: 'user', content: turnUserContent(nextState.turns.at(-1)) });
      return startRun({ turnId: turn.id, runId, messages });
    },
    [abortQuiz, abortReview, apply, startRun],
  );

  /** 切换模式。运行中或还有待答问题时由 reducer 拒绝。 */
  const setMode = useCallback(
    (nextMode) => {
      if (!modesRef.current?.[nextMode]) return false;
      return Boolean(apply({ type: 'SET_MODE', mode: nextMode }));
    },
    [apply],
  );

  // ── 旁注（概念浮窗）──

  /** 跑一次旁路讲解：材料由当前状态现算，片段与收尾都带本次调用的 runId。 */
  const runAside = useCallback(
    async ({ turnId, asideId, runId }) => {
      const turns = stateRef.current.turns;
      const aside = turns.find((turn) => turn.id === turnId)?.asides?.find((item) => item.id === asideId);
      if (!aside) return null;

      const controller = new AbortController();
      asideControllersRef.current.get(asideId)?.controller.abort();
      asideControllersRef.current.set(asideId, { runId, controller });

      let result;
      try {
        result = await asideRunner({
          callId: runId,
          config,
          system: asidePrompt,
          messages: buildAsideRequest(turns, turnId, asideId),
          abortSignal: controller.signal,
          onDelta: (delta) => apply({ type: 'ASIDE_DELTA', turnId, asideId, runId, delta }),
        });
      } catch {
        result = { status: 'failed' };
      } finally {
        if (asideControllersRef.current.get(asideId)?.runId === runId) asideControllersRef.current.delete(asideId);
      }
      apply({
        type: 'ASIDE_FINISHED',
        turnId,
        asideId,
        runId,
        reason: asideReason(result?.status),
        text: result?.text,
        detail: result?.detail,
      });
      return result ?? null;
    },
    [apply, asidePrompt, asideRunner, config],
  );

  /**
   * 在某一轮上打开新的旁注并开始讲解。
   * @returns {string|null} 旁注 id；条件不满足时为 null
   */
  const askAside = useCallback(
    ({ turnId, anchor, question } = {}) => {
      const asideId = createId();
      const runId = createId();
      const next = apply({ type: 'ASIDE_STARTED', turnId, asideId, runId, anchor, question, createdAt: Date.now() });
      if (!next) return null;
      runAside({ turnId, asideId, runId });
      return asideId;
    },
    [apply, runAside],
  );

  /** 在已有旁注里追问（`question`），或重试没得到回答的那一问（不传 `question`）。 */
  const continueAside = useCallback(
    ({ turnId, asideId, question } = {}) => {
      const runId = createId();
      const next = apply({ type: 'ASIDE_STARTED', turnId, asideId, runId, question });
      if (!next) return false;
      runAside({ turnId, asideId, runId });
      return true;
    },
    [apply, runAside],
  );

  /** 取消旁路讲解：先标记，再中止；之后到达的片段与结果都被丢弃。 */
  const cancelAside = useCallback(
    ({ turnId, asideId } = {}) => {
      const entry = asideControllersRef.current.get(asideId);
      if (!entry) return;
      apply({ type: 'ASIDE_FINISHED', turnId, asideId, runId: entry.runId, reason: ASIDE_STATUS.CANCELLED });
      entry.controller.abort();
      asideControllersRef.current.delete(asideId);
    },
    [apply],
  );

  /**
   * 「加进主线」：在主对话新开一轮，待答题暂缓。主运行进行中是空操作。
   * `requestText` 只传学生自己在浮窗里写的问题。
   */
  const requestAsideInMain = useCallback(
    ({ text, requestText } = {}) => {
      const turnId = createId();
      const runId = createId();
      const nextState = apply({
        type: 'ASIDE_REQUESTED_IN_MAIN',
        text,
        requestText,
        turnId,
        runId,
        mode: stateRef.current.mode,
      });
      if (!nextState) return null;
      return startRun({ turnId, runId, messages: contextForRun(nextState) });
    },
    [apply, startRun],
  );

  // ── 小测 ──

  /**
   * 按讲过的概念出一组题。生成中再点是空操作；换会话时中止，结果丢弃。
   * @returns {Promise<string|null>} 新小测的 id；失败、取消或条件不满足时为 null
   */
  const createQuiz = useCallback(async () => {
    if (quizControllerRef.current) return null;
    const current = stateRef.current;
    const source = buildQuizSource(current.turns, current.quizzes);
    if (!source) return null;

    const controller = new AbortController();
    quizControllerRef.current = controller;
    setQuizStatus({ status: 'generating' });
    let result;
    try {
      result = await quizRunner({
        config,
        system: quizPrompt,
        material: buildQuizMaterial(source),
        conceptIds: source.concepts.map((concept) => concept.id),
        conventions: source.plan.conventions,
        abortSignal: controller.signal,
      });
    } catch {
      result = { status: 'failed' };
    }
    // 已被取消或换了会话：结果不落地
    if (quizControllerRef.current !== controller) return null;
    quizControllerRef.current = null;
    if (result?.status !== SIDE_OK) {
      setQuizStatus(result?.status === SIDE_CANCELLED ? { status: 'idle' } : { status: 'failed', reason: result?.status ?? 'failed' });
      return null;
    }
    const quizId = createId();
    const next = apply({ type: 'QUIZ_CREATED', quizId, createdAt: Date.now(), questions: result.questions });
    setQuizStatus({ status: 'idle' });
    return next ? quizId : null;
  }, [apply, config, quizPrompt, quizRunner]);

  /** 停止出题。 */
  const cancelQuiz = useCallback(() => abortQuiz(), [abortQuiz]);

  /** 交卷：全部作答才收；结果立即叠加到计划上。 */
  const submitQuiz = useCallback(
    ({ quizId, answers } = {}) => Boolean(apply({ type: 'QUIZ_SUBMITTED', quizId, answers, submittedAt: Date.now() })),
    [apply],
  );

  /** 「交给导师」：答错的题作为一轮发到主对话，待答题暂缓。主运行进行中是空操作。 */
  const quizFollowup = useCallback(
    ({ quizId, questionId } = {}) => {
      const turnId = createId();
      const runId = createId();
      const nextState = apply({ type: 'QUIZ_FOLLOWUP', quizId, questionId, turnId, runId, mode: stateRef.current.mode });
      if (!nextState) return null;
      return startRun({ turnId, runId, messages: contextForRun(nextState) });
    },
    [apply, startRun],
  );

  // ── 复盘 ──

  /**
   * 生成复盘（替换旧的一份）。生成中再点是空操作；换会话时中止，结果丢弃。
   * @returns {Promise<boolean>} 是否生成并保存了新的复盘
   */
  const createReview = useCallback(async () => {
    if (reviewControllerRef.current) return false;
    const current = stateRef.current;
    const source = buildReviewSource(current.turns, current.quizzes);
    if (!source) return false;
    const afterTurnId = current.turns.at(-1)?.id ?? null;

    const controller = new AbortController();
    reviewControllerRef.current = controller;
    setReviewStatus({ status: 'generating' });
    let result;
    try {
      result = await reviewRunner({ config, system: reviewPrompt, source, abortSignal: controller.signal });
    } catch {
      result = { status: 'failed' };
    }
    if (reviewControllerRef.current !== controller) return false;
    reviewControllerRef.current = null;
    if (result?.status !== SIDE_OK) {
      setReviewStatus(result?.status === SIDE_CANCELLED ? { status: 'idle' } : { status: 'failed', reason: result?.status ?? 'failed' });
      return false;
    }
    const next = apply({ type: 'REVIEW_CREATED', review: result.review, createdAt: Date.now(), afterTurnId });
    setReviewStatus({ status: 'idle' });
    return Boolean(next);
  }, [apply, config, reviewPrompt, reviewRunner]);

  /** 停止生成复盘。 */
  const cancelReview = useCallback(() => abortReview(), [abortReview]);

  /** 打开既有会话（来自存储读取结果）。先中止当前运行，再整体替换。 */
  const openConversation = useCallback(
    (record) => {
      const controller = controllerRef.current;
      if (controller) {
        controller.controller.abort();
        controllerRef.current = null;
      }
      abortAsides();
      abortQuiz();
      abortReview();
      apply({
        type: 'OPEN_CONVERSATION',
        conversationId: record?.conversationId ?? record?.id ?? null,
        mode: record?.mode ?? stateRef.current.mode,
        teachingStyle: record?.teachingStyle,
        turns: record?.turns ?? [],
        quizzes: record?.quizzes ?? [],
        review: record?.review ?? null,
      });
    },
    [abortAsides, abortQuiz, abortReview, apply],
  );

  /** 新会话：换 `conversationId` 并清空 turns（同样是整体替换，不逐个删）。 */
  const newConversation = useCallback(() => {
    const controller = controllerRef.current;
    if (controller) {
      controller.controller.abort();
      controllerRef.current = null;
    }
    abortAsides();
    abortQuiz();
    abortReview();
    apply({
      type: 'OPEN_CONVERSATION',
      conversationId: createId(),
      mode: stateRef.current.mode,
      turns: [],
    });
  }, [abortAsides, abortQuiz, abortReview, apply]);

  // 卸载时中止在跑的那一次，避免运行层继续往已卸载的会话推事件
  useEffect(
    () => () => {
      controllerRef.current?.controller.abort();
      controllerRef.current = null;
      abortAsides();
      quizControllerRef.current?.abort();
      reviewControllerRef.current?.abort();
    },
    [abortAsides],
  );

  const view = deriveViewState(state);
  const renderedTurns = useMemo(() => projectTurns(state.turns), [state.turns]);
  const references = useMemo(() => projectReferences(state.turns), [state.turns]);
  const taughtConcepts = useMemo(() => projectTaughtConcepts(state.turns), [state.turns]);
  const quizzes = useMemo(() => state.quizzes ?? [], [state.quizzes]);
  const learningPlan = useMemo(() => projectLearningPlan(state.turns, quizzes), [state.turns, quizzes]);
  const retryImpact = useMemo(() => projectRetryImpact(state), [state]);

  return {
    // ── 数据（只读投影，页面不持有任何可写状态）──
    conversationId: view.conversationId,
    mode: view.mode,
    teachingStyle: view.teachingStyle,
    styleChangePending: view.styleChangePending,
    canContinue: view.canContinue,
    turns: view.turns,
    renderedTurns,
    learningPlan,
    taughtConcepts,
    quizzes,
    quizStatus,
    review: state.review ?? null,
    reviewStatus,
    references,
    pendingQuestions: view.pendingQuestions,
    isRunning: view.isRunning,
    isAwaitingUser: view.isAwaitingUser,
    canSendMessage: view.canSendMessage,
    canCancel: view.canCancel,
    canChangeMode: view.canChangeMode,
    canRetryLastTurn: view.canRetryLastTurn,
    canEditLastTurn: view.canEditLastTurn,
    retryImpact,
    error: view.error,
    // ── 命令（全部幂等：条件不满足时是空操作）──
    sendMessage,
    submitAnswer,
    skipQuestion,
    explainQuestion,
    requestPlanChange,
    continueTeaching,
    changeTeachingStyle,
    cancelRun,
    retryLastTurn,
    setMode,
    openConversation,
    newConversation,
    askAside,
    continueAside,
    cancelAside,
    requestAsideInMain,
    createQuiz,
    cancelQuiz,
    submitQuiz,
    quizFollowup,
    createReview,
    cancelReview,
  };
}

export default useChatSession;
