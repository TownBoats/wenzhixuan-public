import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import MODES, { ASIDE_PROMPT, QUIZ_PROMPT, REVIEW_PROMPT } from '../../agent/modePrompts';
import { STYLE_DIRECT, getModeForStyle } from '../../agent/modes.js';
import useChatSession from '../../hooks/useChatSession';
import useMediaQuery from '../../hooks/useMediaQuery';
import ConfigManager from '../../utils/ConfigManager';
import zhTranslation from '../../locales/zh/translation.json';
import enTranslation from '../../locales/en/translation.json';
import {
  dismissMainPromptMigrationNotice,
  readMainPromptMigrationState,
} from '../../utils/promptMigration';
import MessageContent from '../../components/MessageContent/MessageContent';
import { ReferenceContext } from '../../components/References/referenceContext';
import {
  asideMainRequest,
  asideQuestion,
  asideTermQuestion,
  findReviewOriginal,
  normalizeAsideAnchor,
  quizQuestionText,
  turnAnchor,
} from '../../utils/conversationState';
import { BrandLogo, Button, Icon, Textarea, cn } from '@/components/ui';
import LessonPanel, { LAYOUT_SIDE, LAYOUT_TAB } from './LessonPanel';
import { PREPARING, countQuestions, mergeQuestions } from './mergeQuestions';
import { useTurnAnchor } from './useTurnAnchor';
import { useClientHeight } from './useClientHeight';
import DebugDrawer from './DebugDrawer';
import AsideChips from './AsideChips';
import RetryableMessage from './RetryableMessage';
import AsidePanel from './AsidePanel';
import QuizEntry from './QuizEntry';
import QuizPanel from './QuizPanel';
import ReviewEntry from './ReviewEntry';
import ReviewView from './ReviewView';
import SelectionAsk from './SelectionAsk';
import PlanBar from './PlanBar';
import TeachingStyleBar from './TeachingStyleBar';
import { useReferenceJump } from './useReferenceJump';
import { useDebugLog } from './useDebugLog';
import HistoryDrawer from './HistoryDrawer';
import ConfigPanel from './ConfigPanel';
import useConversationHistory from './useConversationHistory';
import { classifyTurnError } from './errorAdapter';
import ContextWindowIndicator from './ContextWindowIndicator';
import { contextToolDefinitions } from '../../agent/contextSchemas.js';
import { latestContextUsage, measureContextTokens, resolveContextWindow } from '../../utils/contextWindow.js';
import { downloadConversationText, downloadReviewHtml } from '../../utils/downloadBackup.js';
import { buildReviewHtml, reviewFileName } from '../../utils/reviewHtml.js';

/**
 * AgentChatPage：主聊天页面。
 *
 * - 只通过 session 命令改变会话，没有 setter / dispatch
 * - 只渲染 `renderedTurns` 投影，不自行拼 turn.parts
 * - 答案只经 submitAnswer / skipQuestion / explainQuestion，页面不拼答案、不触发下一轮
 */

/** ConfigManager 的配置形状 → 运行层 { endpoint, apiKey, model }（与探针脚本同形）。 */
function toRunnerConfig(stored) {
  return {
    endpoint: ConfigManager.buildEndpointUrl(stored),
    apiKey: stored?.apiKey ?? '',
    model: stored?.model ?? '',
    contextWindow: stored?.contextWindow ?? null,
  };
}

/**
 * 配置快照（来源：localStorage 的 `mainAgentConfig` / `optionAgentConfig` /
 * `optionAgentPrompt`）。页面挂载时读一次，配置面板每次改动后重读。
 *
 * 之所以要「重读」而不是直接拿面板回传的值：面板回传的是 ModelConfigPanel 拼出的形状，
 * 落盘还要经过 ConfigManager（含 URL 拼接规则），重读一次保证页面看到的与下次启动一致。
 */
function readConfigSnapshot() {
  return {
    main: ConfigManager.getMainModelConfig(),
    option: ConfigManager.getOptionModelConfig(),
    optionPrompt: ConfigManager.getOptionPrompt(),
  };
}

/**
 * 空态推荐主题：点一下填进输入框并聚焦，不自动发送——
 * 自动发送会让「误触一下就开始烧 token」，填词更符合「先改一改再问」的习惯。
 */
const SUGGESTION_KEYS = [
  'AgentChat.page.suggest.closure',
  'AgentChat.page.suggest.eventLoop',
  'AgentChat.page.suggest.prototype',
];

/** 提示词迁移判定的比对源：中英两份内置提示词原文。 */
const BUILT_IN_MAIN_PROMPTS = [
  zhTranslation?.SystemPrompts?.learningMode,
  enTranslation?.SystemPrompts?.learningMode,
].filter((prompt) => typeof prompt === 'string' && prompt.length > 0);

/**
 * 存储相关的提示条：与「这一轮运行失败」区分开——
 * 那一轮的正文还在页面上，而存储失败只影响「下次还能不能打开」，所以单独一条、可关闭。
 */
function HistoryNotice({ text, onDismiss, dismissLabel }) {
  return (
    <div className="border-b border-sun-300/40 bg-sun-300/12">
      <div className="mx-auto flex w-full max-w-3xl items-start gap-2 px-4 py-2 text-small text-ink-700 sm:px-6">
        <Icon name="Info" size={14} className="mt-0.5 shrink-0 text-sun-700" />
        <span className="min-w-0 flex-1">{text}</span>
        <button
          type="button"
          onClick={onDismiss}
          className="shrink-0 rounded-sm p-1 text-ink-500 transition-colors duration-fast hover:bg-paper-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-500/20"
          aria-label={dismissLabel}
        >
          <Icon name="X" size={14} />
        </button>
      </div>
    </div>
  );
}

HistoryNotice.propTypes = {
  text: PropTypes.string.isRequired,
  onDismiss: PropTypes.func.isRequired,
  dismissLabel: PropTypes.string.isRequired,
};

/** 双栏时正文里只留一行题数，点它在右栏显示那一轮的问题。 */
function TurnQuestionsLine({ count, waiting, selected, onSelect }) {
  const { t } = useTranslation();
  if (count === 0) return null;
  return (
    <button
      type="button"
      aria-pressed={selected}
      title={t('AgentChat.panel.showQuestions')}
      onClick={onSelect}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-pill border px-3 py-1 text-small transition-colors duration-fast',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-500/30',
        waiting > 0 && !selected
          ? 'border-sage-500 bg-sage-500 font-medium text-white shadow-soft hover:bg-sage-700'
          : selected
          ? 'border-sage-300 bg-sage-50 text-sage-900'
          : 'border-paper-200 bg-white text-ink-500 hover:border-sage-300 hover:text-ink-700',
      )}
    >
      <Icon name="ListChecks" size={14} className={waiting > 0 && !selected ? 'text-current' : 'text-sage-700'} />
      {waiting > 0 ? t('AgentChat.panel.goAnswer', { count: waiting }) : t('AgentChat.questionGroup.title', { count })}
      <Icon name="ArrowRight" size={12} className="text-current" />
    </button>
  );
}

TurnQuestionsLine.propTypes = {
  count: PropTypes.number.isRequired,
  /** 还没答的题数；只给最新一轮 */
  waiting: PropTypes.number.isRequired,
  selected: PropTypes.bool.isRequired,
  onSelect: PropTypes.func.isRequired,
};

/** 这一轮有没有给学生看的正文（思考、工具卡不算）。 */
const hasLectureText = (turn) =>
  turn.blocks.some((block) => block.type === 'text' && block.text.trim());

/**
 * 某一轮只有题、没有正文时（模型直接摸底），讲解区不留空：列出题干摘要。
 * 只读，作答仍在题卡里。
 */
function QuestionPreview({ questions }) {
  const { t } = useTranslation();
  const list = questions.filter((question) => question.resolution !== 'superseded' && question.text);
  if (list.length === 0) return null;
  return (
    <div className="rounded-md bg-paper-100/60 px-4 py-3">
      <p className="text-small text-ink-500">{t('AgentChat.panel.previewLead', { count: list.length })}</p>
      <ol className="mt-1.5 space-y-1.5">
        {list.map((question, index) => (
          <li key={question.toolCallId ?? question.id} className="grid grid-cols-[1.25rem_minmax(0,1fr)] text-body text-ink-700">
            <span className="tabular-nums text-sage-500">{index + 1}</span>
            <span className="line-clamp-2 break-words">{question.text}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

QuestionPreview.propTypes = { questions: PropTypes.arrayOf(PropTypes.object).isRequired };

/** 窄屏的「讲解 / 问题」标签，问题标签显示待答数。 */
function LessonTabs({ tab, waiting, onSelect }) {
  const { t } = useTranslation();
  const tabs = [
    { id: 'lecture', label: t('AgentChat.panel.tabLecture'), controls: 'lesson-lecture' },
    { id: 'questions', label: t('AgentChat.panel.tabQuestions'), controls: 'lesson-questions' },
  ];
  const move = (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const next = tab === 'lecture' ? 'questions' : 'lecture';
    onSelect(next);
    event.currentTarget.parentElement.querySelector(`[data-tab="${next}"]`)?.focus();
  };
  return (
    <div role="tablist" aria-label={t('AgentChat.panel.label')} className="mx-auto flex w-full max-w-3xl gap-1 px-4 pb-2 pt-1 sm:px-6">
      {tabs.map((item) => {
        const selected = tab === item.id;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            data-tab={item.id}
            aria-selected={selected}
            aria-controls={item.controls}
            tabIndex={selected ? 0 : -1}
            onClick={() => onSelect(item.id)}
            onKeyDown={move}
            className={cn(
              'flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-sm text-body transition-colors duration-fast',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-500/40',
              selected ? 'bg-white font-medium text-ink-900 shadow-soft' : 'text-ink-500 hover:text-ink-900',
            )}
          >
            {item.label}
            {item.id === 'questions' && waiting > 0 && (
              <span className="min-w-5 rounded-pill bg-sage-500 px-1.5 text-caption font-medium tabular-nums text-white">
                {waiting}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

LessonTabs.propTypes = {
  tab: PropTypes.oneOf(['lecture', 'questions']).isRequired,
  waiting: PropTypes.number.isRequired,
  onSelect: PropTypes.func.isRequired,
};

function AgentChatPage() {
  const { t, i18n } = useTranslation();
  const [inputText, setInputText] = useState('');
  const inputRef = useRef(null);
  const [optionHintDismissed, setOptionHintDismissed] = useState(false);

  // 老用户自定义过主提示词时提示一次（localStorage 持久化关闭态，只出现一次）
  const [showMigrationNotice, setShowMigrationNotice] = useState(
    () =>
      readMainPromptMigrationState({ storage: localStorage, builtIns: BUILT_IN_MAIN_PROMPTS })
        .shouldNotify,
  );
  const dismissMigrationNotice = () => {
    dismissMainPromptMigrationNotice(localStorage);
    setShowMigrationNotice(false);
  };

  // 配置快照来自 localStorage。苏格拉底模式只校验主模型；
  // 缺副模型不阻断——候选答案由运行层降级为「不可用」，问题仍可手动作答。
  const [configSnapshot, setConfigSnapshot] = useState(readConfigSnapshot);
  const { configReady, optionReady, config, optionConfig, optionSystemPrompt } = useMemo(() => {
    const { main, option, optionPrompt } = configSnapshot;
    return {
      configReady: ConfigManager.isModelConfigured(main),
      optionReady: ConfigManager.isModelConfigured(option),
      config: toRunnerConfig(main),
      optionConfig: toRunnerConfig(option),
      optionSystemPrompt: optionPrompt,
    };
  }, [configSnapshot]);

  // 配置面板（模态）。保存即生效：`useChatSession` 的 `sendMessage` 依赖 config，
  // 换掉快照后下一次运行就用新配置，不需要刷新页面。
  const [configOpen, setConfigOpen] = useState(false);

  // 合并而不是整体覆盖：面板不管理 `enableThinking` / `thinkingBudget` 等旧字段，
  // 直接覆盖会把它们重置成默认值。
  const handleMainConfigChange = (next) => {
    const current = ConfigManager.getMainModelConfig();
    const merged = { ...current, ...next };
    // Capacity overrides belong to an exact model/endpoint, not the next model typed in.
    if (merged.model !== current.model || ConfigManager.buildEndpointUrl(merged) !== ConfigManager.buildEndpointUrl(current)) {
      merged.contextWindow = null;
    }
    ConfigManager.saveMainModelConfig(merged);
    setConfigSnapshot(readConfigSnapshot());
  };
  const handleOptionConfigChange = (next) => {
    ConfigManager.saveOptionModelConfig({ ...ConfigManager.getOptionModelConfig(), ...next });
    setConfigSnapshot(readConfigSnapshot());
  };

  const debugLog = useDebugLog();
  const [debugOpen, setDebugOpen] = useState(false);
  const closeDebug = () => setDebugOpen(false);
  const session = useChatSession({
    modes: MODES,
    config,
    optionConfig,
    optionSystemPrompt,
    asidePrompt: ASIDE_PROMPT,
    quizPrompt: QUIZ_PROMPT,
    reviewPrompt: REVIEW_PROMPT,
    onDebug: debugLog.enabled ? debugLog.push : undefined,
  });
  // 浮窗命令在引用上下文里，用镜像读最新会话，避免每个流式片段都换掉上下文
  const sessionRef = useRef(session);
  sessionRef.current = session;
  // 载入 / 保存 / 提示。页面只读它的结果，不自己解析存储。
  const history = useConversationHistory({ session });
  // 历史抽屉的开合（纯 UI 状态，数据在打开时重读）
  const [historyOpen, setHistoryOpen] = useState(false);
  const renderedTurns = useDeferredValue(session.renderedTurns);
  // 占用估算按下一轮的教学指令计算
  const nextMode = getModeForStyle(MODES, session.mode, session.teachingStyle);
  const contextTools = useMemo(() => contextToolDefinitions(nextMode), [nextMode]);
  const deferredInput = useDeferredValue(inputText);
  const contextTurns = useDeferredValue(session.turns);
  const contextEstimate = useMemo(() => measureContextTokens({
    turns: contextTurns, model: config.model, system: nextMode.teaching, tools: contextTools, draft: deferredInput,
  }), [contextTurns, config.model, nextMode, contextTools, deferredInput]);
  const contextCapacity = resolveContextWindow(config);
  const contextUsage = latestContextUsage(session.turns, config.model);

  /** 重试与编辑只挂在最后一轮的用户消息上（ADR-008），条件由会话层派生。 */
  const lastTurnId = session.turns.at(-1)?.id ?? null;
  const retryTurn = useCallback((text) => sessionRef.current.retryLastTurn({ text }), []);

  // 引用跳转：查看原文时答题卡只隐藏不卸载，保留已输入的内容
  const scrollRef = useRef(null);
  const { active: viewingReference, jump, goBack: goBackInLecture, reset: resetReference } = useReferenceJump(scrollRef);
  const references = useDeferredValue(session.references);
  useEffect(() => resetReference(), [session.conversationId, resetReference]);

  // 有计划或问题时进入课堂布局：宽屏左讲解、右路径与题卡；窄屏为「讲解 / 问题」两个标签。
  // 两种布局共用同一棵正文 DOM 与同一个题卡实例，只换样式，避免交互图重载、草稿丢失
  const wide = useMediaQuery('(min-width: 1024px)');
  const hasLesson =
    Boolean(session.learningPlan) ||
    renderedTurns.some((turn) => mergeQuestions(turn.questions, turn.blocks).length > 0);
  const twoColumn = wide && hasLesson;
  const tabbed = !wide && hasLesson;
  const deskRef = useRef(null);
  const latestTurn = renderedTurns.at(-1) ?? null;
  // 选中的旧轮只在「最新一轮」没变时有效，新一轮开始或切换会话后自动回到最新
  const [picked, setPicked] = useState(null);
  const pickedIndex =
    picked && picked.latestId === latestTurn?.id && picked.id !== latestTurn?.id
      ? renderedTurns.findIndex((turn) => turn.id === picked.id)
      : -1;
  const pickedTurn = pickedIndex >= 0 ? renderedTurns[pickedIndex] : null;

  const latestQuestions = latestTurn
    ? countQuestions(mergeQuestions(latestTurn.questions, latestTurn.blocks))
    : 0;
  const latestWaiting = latestTurn
    ? mergeQuestions(latestTurn.questions, latestTurn.blocks).filter(
        (question) => question.resolution !== 'superseded' && (question.state === 'pending' || question.state === PREPARING),
      ).length
    : 0;

  // 窄屏标签：选择只对当前这一轮有效，新一轮开始时回到讲解。问题就绪时不自动切换
  const [tabChoice, setTabChoice] = useState(null);
  const tab = tabbed && tabChoice && tabChoice.latestId === latestTurn?.id ? tabChoice.tab : 'lecture';
  const showTabs = tabbed && (latestQuestions > 0 || tab === 'questions');
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const latestIdRef = useRef(latestTurn?.id);
  latestIdRef.current = latestTurn?.id;
  // 两个标签各自记住滚动位置
  const tabScroll = useRef({});
  const switchTab = useCallback((next) => {
    const root = scrollRef.current;
    if (!root || tabRef.current === next) return;
    tabScroll.current[tabRef.current] = root.scrollTop;
    flushSync(() => setTabChoice({ tab: next, latestId: latestIdRef.current }));
    root.scrollTop = tabScroll.current[next] ?? 0;
  }, []);

  // 从「问题」跳到引用：先切到讲解；「回到原处」再切回问题并还原位置
  const jumpOrigin = useRef(null);
  const jumpAnywhere = useCallback((target, source) => {
    if (!jumpOrigin.current && tabRef.current === 'questions') {
      jumpOrigin.current = { scrollTop: scrollRef.current?.scrollTop ?? 0 };
      flushSync(() => setTabChoice({ tab: 'lecture', latestId: latestIdRef.current }));
    }
    jump(target, source);
  }, [jump]);
  const goBack = () => {
    const origin = jumpOrigin.current;
    jumpOrigin.current = null;
    if (origin) flushSync(() => setTabChoice({ tab: 'questions', latestId: latestIdRef.current }));
    goBackInLecture();
    if (origin && scrollRef.current) scrollRef.current.scrollTop = origin.scrollTop;
  };
  const resetJump = useCallback(() => {
    jumpOrigin.current = null;
    resetReference();
  }, [resetReference]);

  // ── 概念浮窗：概念链接、路径节点、计划行、选中文字四个入口，同一个浮窗 ──
  const [asideView, setAsideView] = useState(null);
  const asideOpenerRef = useRef(null);
  useEffect(() => setAsideView(null), [session.conversationId]);
  const conceptNames = useMemo(
    () => new Map((session.learningPlan?.concepts ?? []).map((concept) => [concept.id, concept.name])),
    [session.learningPlan],
  );
  const openAsidePanel = useCallback((turnId, asideId, opener) => {
    asideOpenerRef.current = opener ?? null;
    setAsideView({ turnId, asideId });
  }, []);
  const closeAside = useCallback(() => {
    setAsideView(null);
    const opener = asideOpenerRef.current;
    asideOpenerRef.current = null;
    if (opener?.isConnected) opener.focus({ preventScroll: true });
  }, []);

  /**
   * 打开某个概念的浮窗：挂在入口所在的轮次；入口不在某一轮里（路径、计划行）时，
   * 挂在讲这个概念的那一轮，还没讲过就挂在最新一轮。同一轮已问过这个概念时直接打开那条。
   */
  const askConcept = useCallback((conceptId, source) => {
    if (!configReady) {
      setConfigOpen(true);
      return;
    }
    const current = sessionRef.current;
    const known = (id) => Boolean(id) && current.turns.some((turn) => turn.id === id);
    const host = source?.closest?.('[data-aside-turn]')?.dataset.asideTurn;
    const taught = current.references.get(`concept:${conceptId}`)?.anchor?.replace(/^turn:/, '');
    const turnId = [host, taught, current.turns.at(-1)?.id].find(known);
    if (!turnId) return;
    const existing = current.turns
      .find((turn) => turn.id === turnId)
      ?.asides?.find((aside) => aside.anchor?.conceptId === conceptId && !aside.anchor?.quiz);
    if (existing) {
      openAsidePanel(turnId, existing.id, source);
      return;
    }
    const name = current.learningPlan?.concepts.find((concept) => concept.id === conceptId)?.name;
    const anchor = { conceptId };
    const asideId = current.askAside({ turnId, anchor, question: asideQuestion(anchor, name) });
    if (asideId) openAsidePanel(turnId, asideId, source);
  }, [configReady, openAsidePanel]);

  /**
   * 术语链接：挂在链接所在的轮次（题卡也标了轮次），找不到就挂最新一轮；
   * 同一轮已问过这个词时直接打开那条。
   */
  const askTerm = useCallback((term, source) => {
    if (!configReady) {
      setConfigOpen(true);
      return;
    }
    const current = sessionRef.current;
    const known = (id) => Boolean(id) && current.turns.some((turn) => turn.id === id);
    const host = source?.closest?.('[data-aside-turn]')?.dataset.asideTurn;
    const turnId = [host, current.turns.at(-1)?.id].find(known);
    const anchor = normalizeAsideAnchor({ quote: term });
    if (!turnId || !anchor) return;
    const existing = current.turns
      .find((turn) => turn.id === turnId)
      ?.asides?.find((aside) => !aside.anchor?.conceptId && !aside.anchor?.quiz && aside.anchor?.quote === anchor.quote);
    if (existing) {
      openAsidePanel(turnId, existing.id, source);
      return;
    }
    const asideId = current.askAside({ turnId, anchor, question: asideTermQuestion(anchor.quote) });
    if (asideId) openAsidePanel(turnId, asideId, source);
  }, [configReady, openAsidePanel]);

  const askQuote = useCallback(({ turnId, quote }) => {
    if (!configReady) {
      setConfigOpen(true);
      return;
    }
    const anchor = { quote };
    const asideId = sessionRef.current.askAside({ turnId, anchor, question: asideQuestion(anchor) });
    if (asideId) openAsidePanel(turnId, asideId, null);
  }, [configReady, openAsidePanel]);

  const asideTitle = (aside) => {
    const conceptId = aside.anchor?.conceptId;
    if (aside.anchor?.quiz) {
      return t('AgentChat.quiz.asideTitle', { name: conceptNames.get(conceptId) ?? t('AgentChat.quiz.unknownConcept') });
    }
    if (conceptId) return conceptNames.get(conceptId) ?? aside.messages[0]?.text ?? '';
    return t('AgentChat.aside.quote', { text: aside.anchor?.quote ?? '' });
  };
  const openAside = asideView
    ? session.renderedTurns.find((turn) => turn.id === asideView.turnId)?.asides.find((aside) => aside.id === asideView.asideId) ?? null
    : null;
  const openAsideConcept = openAside?.anchor?.conceptId ?? '';
  const asideMain = openAside ? asideMainRequest(openAside, conceptNames.get(openAsideConcept)) : null;
  const asideJumpTarget = openAsideConcept ? session.references.get(`concept:${openAsideConcept}`) : null;

  // ── 小测：学习路径展开区与窄屏计划浮层里的入口，模态面板 ──
  const [quizOpen, setQuizOpen] = useState(false);
  const quizOpenerRef = useRef(null);
  useEffect(() => setQuizOpen(false), [session.conversationId]);
  const latestQuiz = session.quizzes.at(-1) ?? null;
  const quizAvailable = Boolean(session.learningPlan) && session.taughtConcepts.length > 0;
  const quizGenerating = session.quizStatus.status === 'generating';
  const openQuiz = useCallback((opener) => {
    if (!configReady) {
      setConfigOpen(true);
      return;
    }
    quizOpenerRef.current = opener ?? null;
    setQuizOpen(true);
    const current = sessionRef.current;
    // 第一次打开直接出题；有上次的结果或没交的题时先给他看
    if (!current.quizzes.at(-1) && current.quizStatus.status === 'idle') current.createQuiz();
  }, [configReady]);
  const closeQuiz = useCallback((restoreFocus = true) => {
    setQuizOpen(false);
    const opener = quizOpenerRef.current;
    quizOpenerRef.current = null;
    // 模态对话框关闭（下一帧）之后再交还焦点，此前页面其余部分不可聚焦
    if (restoreFocus) {
      requestAnimationFrame(() => {
        if (opener?.isConnected) opener.focus({ preventScroll: true });
      });
    }
    return opener;
  }, []);
  /** 答错的题在浮窗里问：挂在讲这个概念的那一轮（没有就挂最新一轮），先关掉小测。 */
  const askQuizQuestion = useCallback((questionId) => {
    const current = sessionRef.current;
    const quiz = current.quizzes.at(-1);
    const question = quiz?.questions.find((item) => item.id === questionId);
    if (!question) return;
    const taught = current.references.get(`concept:${question.conceptId}`)?.anchor?.replace(/^turn:/, '');
    const turnId = [taught, current.turns.at(-1)?.id].find((id) => id && current.turns.some((turn) => turn.id === id));
    if (!turnId) return;
    const anchor = { conceptId: question.conceptId, quiz: quizQuestionText(quiz, questionId) };
    const opener = closeQuiz(false);
    const asideId = current.askAside({ turnId, anchor, question: asideQuestion(anchor) });
    if (asideId) openAsidePanel(turnId, asideId, opener);
  }, [closeQuiz, openAsidePanel]);
  const quizEntryProps = {
    available: quizAvailable && configReady,
    generating: quizGenerating,
    latest: latestQuiz,
    onOpen: openQuiz,
  };

  // ── 复盘视图：宽屏占讲解区，窄屏占满主区域；讲解只隐藏不卸载，返回时回到原来的位置 ──
  const [reviewOpen, setReviewOpen] = useState(false);
  const reviewOpenerRef = useRef(null);
  const lectureScrollRef = useRef(null);
  useEffect(() => setReviewOpen(false), [session.conversationId]);
  useLayoutEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    if (reviewOpen) {
      root.scrollTop = 0;
    } else if (lectureScrollRef.current !== null) {
      root.scrollTop = lectureScrollRef.current;
      lectureScrollRef.current = null;
    }
  }, [reviewOpen]);
  const reviewGenerating = session.reviewStatus.status === 'generating';
  const allTaught = Boolean(session.learningPlan?.concepts.length) && session.taughtConcepts.length === session.learningPlan.concepts.length;
  const reviewStale = Boolean(session.review) && session.review.afterTurnId !== (session.turns.at(-1)?.id ?? null);
  const openReview = useCallback((opener) => {
    if (!configReady) {
      setConfigOpen(true);
      return;
    }
    reviewOpenerRef.current = opener ?? null;
    if (lectureScrollRef.current === null) lectureScrollRef.current = scrollRef.current?.scrollTop ?? 0;
    setReviewOpen(true);
    const current = sessionRef.current;
    // 第一次打开直接生成；已有复盘时先给他看，需要时再点“重新生成”
    if (!current.review && current.reviewStatus.status === 'idle') current.createReview();
  }, [configReady]);
  const closeReview = useCallback(() => {
    setReviewOpen(false);
    const opener = reviewOpenerRef.current;
    reviewOpenerRef.current = null;
    requestAnimationFrame(() => {
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    });
  }, []);
  /** 跳回讲这个概念的那一轮：先关视图（讲解回到原位），再跳；「回到原处」回到关视图时的位置。 */
  const jumpFromReview = useCallback((turnId) => {
    reviewOpenerRef.current = null;
    flushSync(() => setReviewOpen(false));
    jumpAnywhere({ anchor: turnAnchor(turnId) }, null);
  }, [jumpAnywhere]);
  const reviewFigures = useMemo(() => {
    const blocks = new Map();
    for (const turn of session.renderedTurns) {
      for (const block of turn.blocks) {
        const refId = block.type === 'tool' ? block.output?.refId : null;
        if (refId && !blocks.has(refId)) blocks.set(refId, block);
      }
    }
    const figures = new Map();
    for (const [ref, item] of session.references) {
      if (item.kind === 'figure' && blocks.has(ref)) figures.set(ref, { block: blocks.get(ref), number: item.number, title: item.title });
    }
    return figures;
  }, [session.renderedTurns, session.references]);
  const reviewOriginal = useCallback((source) => findReviewOriginal(sessionRef.current.turns, source), []);
  const [reviewExportError, setReviewExportError] = useState(false);
  /** 导出复盘的 HTML 副本：文案按当前语言；「附上原话」由学生勾选，默认不附。 */
  const exportReview = useCallback((includeOriginals) => {
    const current = sessionRef.current;
    if (!current.review) return;
    const title = history.titleOf(current.conversationId) || t('AgentChat.history.untitled');
    const figures = new Map(
      [...reviewFigures].map(([ref, item]) => [
        ref,
        { kind: item.block.toolName, number: item.number, title: item.title, html: item.block.output?.html, svg: item.block.output?.svg, viewBox: item.block.output?.viewBox },
      ]),
    );
    const createdAt = current.review.createdAt
      ? new Date(current.review.createdAt).toLocaleString(i18n.language, { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      : '';
    try {
      const html = buildReviewHtml({
        title,
        review: current.review,
        plan: current.learningPlan,
        figures,
        originalOf: reviewOriginal,
        includeOriginals,
        lang: i18n.language,
        labels: {
          title: t('AgentChat.review.title'),
          eyebrow: t('AgentChat.review.htmlEyebrow'),
          untitled: t('AgentChat.history.untitled'),
          goal: (goal) => t('AgentChat.review.htmlGoal', { goal }),
          createdAt: createdAt ? t('AgentChat.review.createdAt', { time: createdAt }) : '',
          summary: t('AgentChat.review.summary'),
          graph: t('AgentChat.review.graph'),
          figuresTitle: t('AgentChat.review.figuresTitle'),
          figure: (number, figureTitle) => t('AgentChat.references.figure', { number, title: figureTitle }),
          needsNetwork: t('AgentChat.review.htmlNeedsNetwork'),
          misconceptions: t('AgentChat.review.misconceptions'),
          openPoints: t('AgentChat.review.openPoints'),
          unknownConcept: t('AgentChat.quiz.unknownConcept'),
          status: {
            verified: t('AgentChat.plan.status.verified'),
            claimed: t('AgentChat.plan.status.claimed'),
            gap: t('AgentChat.plan.status.gap'),
            unknown: t('AgentChat.plan.status.unknown'),
          },
          originalMissing: t('AgentChat.review.originalMissing'),
          yourMessage: t('AgentChat.review.yourMessage'),
          questionWas: (text) => t('AgentChat.review.questionWas', { text }),
          youSkipped: t('AgentChat.review.youSkipped'),
          youPicked: t('AgentChat.review.youPicked'),
          youWrote: t('AgentChat.review.youWrote'),
          footer: t('AgentChat.review.htmlFooter'),
          footerWithOriginals: t('AgentChat.review.htmlFooterWithOriginals'),
        },
      });
      downloadReviewHtml(html, reviewFileName(title, t('AgentChat.review.title')));
      setReviewExportError(false);
    } catch {
      setReviewExportError(true);
    }
  }, [history, i18n.language, reviewFigures, reviewOriginal, t]);
  const reviewConceptTurn = useCallback(
    (conceptId) => sessionRef.current.references.get(`concept:${conceptId}`)?.anchor?.replace(/^turn:/, '') ?? null,
    [],
  );
  const reviewEntryProps = {
    available: quizAvailable && configReady,
    allTaught,
    generating: reviewGenerating,
    review: session.review,
    stale: reviewStale,
    onOpen: openReview,
  };

  const referenceValue = useMemo(
    () => ({ references, jump: jumpAnywhere, askConcept, askTerm, concepts: conceptNames }),
    [references, jumpAnywhere, askConcept, askTerm, conceptNames],
  );

  const showTurnQuestions = (turnId) => {
    setPicked({ id: turnId, latestId: latestTurn?.id });
    if (tabbed) switchTab('questions');
    deskRef.current?.focus({ preventScroll: true });
  };
  const viewportHeight = useClientHeight(scrollRef);
  const anchor = useTurnAnchor({ scrollRef, turn: latestTurn, enabled: hasLesson, onAnchor: resetJump });

  const trimmedInput = inputText.trim();
  const canSend = configReady && session.canSendMessage && trimmedInput.length > 0;

  const handleSend = () => {
    if (!canSend) return;
    session.sendMessage(trimmedInput);
    setInputText('');
  };

  const handleKeyDown = (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      handleSend();
    }
  };

  const applySuggestion = (text) => {
    setInputText(text);
    inputRef.current?.focus();
  };

  const handlePlanRequest = (text) => {
    session.requestPlanChange(text);
  };

  const handleContinue = () => {
    session.continueTeaching();
  };

  const handleExplain = (questionId) => {
    session.explainQuestion({ questionId });
  };

  // ── 历史抽屉 ──
  const historyErrorText = useMemo(() => {
    const reason = history.actionFailure ?? history.listFailure;
    if (!reason) return null;
    if (reason === 'not_found') return t('AgentChat.history.actionFailedNotFound');
    if (reason === 'quota') return t('AgentChat.history.actionFailedQuota');
    if (reason === 'corrupt') return t('AgentChat.history.actionFailedCorrupt');
    return t('AgentChat.history.actionFailedUnknown');
  }, [history.actionFailure, history.listFailure, t]);

  const openHistory = () => {
    // 每次打开都重读：抽屉里的列表是快照，后台保存过就会过期
    history.refreshConversations();
    setHistoryOpen(true);
  };

  /**
   * 运行中禁止切换会话：`openConversation` 会中止运行并整体替换状态，
   * 这一轮只在「发送 / 工具完成」两处落过盘，剩余内容会丢。抽屉里已禁用按钮，
   * 这里再挡一次（按钮状态与状态更新之间仍有间隙）。
   */
  const handleOpenConversation = (id) => {
    if (session.isRunning) return;
    if (history.openConversationById(id)) setHistoryOpen(false);
  };

  const dismissHistoryError = () => {
    history.dismissActionFailure();
    history.dismissListFailure();
  };

  const generating = session.isRunning && (
    <div className="flex items-center gap-2.5 text-small text-ink-500">
      <span className="flex items-center gap-1">
        {[0, 1, 2].map((dot) => (
          <span
            key={dot}
            className="h-1.5 w-1.5 animate-pulse rounded-full bg-sage-300"
            style={{ animationDelay: `${dot * 160}ms` }}
          />
        ))}
      </span>
      {t('AgentChat.page.generating')}
    </div>
  );

  return (
    <ReferenceContext.Provider value={referenceValue}>
    <div className="flex h-dvh flex-col bg-paper-50">
      {/* ChatGPT 式沉浸画布（2026-10-19 用户反馈）：整页统一 paper-50 亮底、
          页头无分隔线只留「左 logo / 右按钮」；吸顶必须不透明，否则正文会透上来 */}
      <header className="sticky top-0 z-20 bg-paper-50">
        {/* 页头通栏（2026-10-19 用户反馈）：不随正文 max-w-3xl 居中，logo 贴左上、按钮贴右上 */}
        <div className="flex w-full items-center justify-between gap-3 px-4 py-2.5 sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <BrandLogo size={24} />
            <div className="min-w-0 leading-tight">
              <p className="truncate text-small font-semibold text-ink-900">
                {t('AgentChat.page.title')}
              </p>
              <p className="truncate text-caption text-ink-500">{t('AgentChat.page.tagline')}</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {debugLog.enabled && (
              <Button
                intent="ghost"
                size="sm"
                onClick={() => setDebugOpen(true)}
                aria-label={t('AgentChat.debug.title')}
              >
                <Icon name="Bug" size={14} className="text-current" />
                <span className="hidden sm:inline">{t('AgentChat.debug.open')}</span>
              </Button>
            )}
            <Button intent="ghost" size="sm" onClick={() => setConfigOpen(true)} aria-label={t('AgentChat.page.settings')}>
              <Icon name="SlidersHorizontal" size={14} className="text-current" />
              <span className="hidden sm:inline">{t('AgentChat.page.settings')}</span>
            </Button>
            <Button intent="ghost" size="sm" onClick={openHistory} aria-label={t('AgentChat.history.openHistory')}>
              <Icon name="History" size={14} className="text-current" />
              <span className="hidden sm:inline">{t('AgentChat.history.openHistory')}</span>
            </Button>
            {/* 新会话同样会中止当前运行并清空状态，运行中不可点 */}
            <Button
              intent="secondary"
              size="sm"
              onClick={session.newConversation}
              aria-label={t('AgentChat.page.newConversation')}
              disabled={session.isRunning}
              title={session.isRunning ? t('AgentChat.history.runningHint') : undefined}
            >
              <Icon name="Plus" size={14} className="text-current" />
              <span className="hidden sm:inline">{t('AgentChat.page.newConversation')}</span>
            </Button>
          </div>
        </div>
        {/* 复盘视图打开时只隐藏不卸载：返回时焦点要回到计划行 */}
        {!twoColumn && (
          <div className={cn(reviewOpen && 'hidden')}>
            <PlanBar
              key={session.conversationId ?? 'new'}
              plan={session.learningPlan}
              running={session.isRunning}
              onRequestChange={handlePlanRequest}
              quiz={quizEntryProps}
              review={reviewEntryProps}
            />
          </div>
        )}
        {showTabs && !reviewOpen && (
          <LessonTabs tab={tab} waiting={latestWaiting} onSelect={switchTab} />
        )}
      </header>

      {history.loadFailure && (
        <HistoryNotice
          text={t('AgentChat.history.loadFailed')}
          onDismiss={history.dismissLoadFailure}
          dismissLabel={t('AgentChat.page.dismissHint')}
        />
      )}

      {history.corruptCount > 0 && (
        <HistoryNotice
          text={t('AgentChat.history.corrupt', { count: history.corruptCount })}
          onDismiss={history.dismissCorrupt}
          dismissLabel={t('AgentChat.page.dismissHint')}
        />
      )}

      {history.saveFailureKey && (
        <HistoryNotice
          text={t(history.saveFailureKey)}
          onDismiss={history.dismissSaveFailure}
          dismissLabel={t('AgentChat.page.dismissHint')}
        />
      )}

      {!configReady && (
        <div className="border-b border-sun-300/40 bg-sun-300/12">
          <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center gap-x-2 gap-y-1 px-4 py-2 text-small text-ink-700 sm:px-6">
            <Icon name="Info" size={14} className="shrink-0 text-sun-700" />
            <span className="min-w-0 flex-1">{t('AgentChat.config.mainModelMissing')}</span>
            <Button
              intent="secondary"
              size="sm"
              className="shrink-0"
              onClick={() => setConfigOpen(true)}
            >
              <Icon name="SlidersHorizontal" size={14} className="text-current" />
              {t('AgentChat.page.settings')}
            </Button>
          </div>
        </div>
      )}

      {configReady && !optionReady && !optionHintDismissed && (
        <div className="border-b border-paper-200/60 bg-paper-100/50">
          <div className="mx-auto flex w-full max-w-3xl items-start gap-2 px-4 py-2 text-small text-ink-700 sm:px-6">
            <Icon name="Info" size={14} className="mt-0.5 shrink-0 text-ink-300" />
            <span className="min-w-0 flex-1">{t('AgentChat.config.optionModelMissing')}</span>
            <button
              type="button"
              onClick={() => setOptionHintDismissed(true)}
              className="shrink-0 rounded-sm p-1 text-ink-500 transition-colors duration-fast hover:bg-paper-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-500/20"
              aria-label={t('AgentChat.page.dismissHint')}
            >
              <Icon name="X" size={14} />
            </button>
          </div>
        </div>
      )}

      {showMigrationNotice && (
        <div className="border-b border-paper-200/60 bg-paper-100/50">
          <div className="mx-auto flex w-full max-w-3xl items-start gap-2 px-4 py-2 text-small text-ink-700 sm:px-6">
            <Icon name="ScrollText" size={14} className="mt-0.5 shrink-0 text-ink-300" />
            <span className="min-w-0 flex-1">{t('AgentChat.config.migrationNotice')}</span>
            <button
              type="button"
              onClick={dismissMigrationNotice}
              className="shrink-0 rounded-sm p-1 text-ink-500 transition-colors duration-fast hover:bg-paper-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-500/20"
              aria-label={t('AgentChat.page.dismissHint')}
            >
              <Icon name="X" size={14} />
            </button>
          </div>
        </div>
      )}

      {/* 整页只有这一个滚动区，滚动条贴窗口右缘，不把讲解和右侧隔开。
          宽屏时正文、路径、题卡作为一组居中，间距不随屏幕变宽而拉开。
          DOM 顺序即 Tab 顺序：正文 → 右侧 → 输入框 */}
      <main ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto scrollbar-custom">
      <div
        className={cn(
          'mx-auto grid min-h-full grid-rows-[1fr_auto]',
          twoColumn
            ? 'max-w-[75rem] grid-cols-[minmax(0,1fr)_27rem] xl:max-w-[78rem] xl:grid-cols-[minmax(0,1fr)_30rem]'
            : 'grid-cols-[minmax(0,1fr)]',
        )}
      >
        <div
          id="lesson-lecture"
          className={cn(
            'col-start-1 row-start-1 mx-auto w-full min-w-0 max-w-3xl px-4 py-8 sm:px-6',
            tab === 'questions' && !reviewOpen && 'hidden',
          )}
        >
          {reviewOpen && (
            <ReviewView
              review={session.review}
              status={session.reviewStatus}
              plan={session.learningPlan}
              names={conceptNames}
              figures={reviewFigures}
              originalOf={reviewOriginal}
              conceptTurn={reviewConceptTurn}
              stale={reviewStale}
              ready={configReady}
              onStart={() => session.createReview()}
              onCancel={session.cancelReview}
              onBack={closeReview}
              onJumpTurn={jumpFromReview}
              onAskConcept={askConcept}
              onExport={exportReview}
              exportError={reviewExportError}
            />
          )}
          {/* 复盘视图打开时讲解只隐藏不卸载：图不重新加载，返回时回到原位 */}
          <div className={cn(reviewOpen && 'hidden')}>
          {/* 恢复完成前不显示空态，避免「历史里明明有会话」却先闪一下空提示 */}
          {history.ready && renderedTurns.length === 0 && (
            <div className="flex min-h-[58vh] flex-col items-center justify-center gap-6 pb-10 text-center">
              <div className="rounded-lg bg-white p-3 shadow-soft ring-1 ring-paper-200">
                <BrandLogo size={40} />
              </div>
              <div className="space-y-2">
                <h1 className="text-h1 font-semibold text-ink-900">
                  {t('AgentChat.page.emptyTitle')}
                </h1>
                <p className="mx-auto max-w-sm text-small leading-relaxed text-ink-500">
                  {t('AgentChat.page.emptyState')}
                </p>
              </div>
              {/* 两点提点：交互式学习（追问 + 点卡作答）与生成式 UI（讲解卡片 / 可视化实时生成）。
                  刻意做轻——一行小字加图标，点到为止，不做成卡片式 feature grid */}
              {/* w-full 让 max-w-full 有确定参照：父级 items-center 下本行宽度由内容决定，
                  百分比约束成循环依赖，窄屏会溢出（390px 实测右侧被裁） */}
              <div className="flex w-full flex-col items-center gap-1.5 text-small text-ink-500 sm:flex-row sm:justify-center sm:gap-4">
                {/* 文本包一层 min-w-0：inline-flex 里的匿名 flex item 不会换行，
                    窄屏下会溢出被裁（390px 实测），包一层让它可收缩换行 */}
                <span className="inline-flex max-w-full items-center gap-1.5">
                  <Icon name="MessagesSquare" size={14} className="text-sage-500" />
                  <span className="min-w-0">{t('AgentChat.page.featureInteractive')}</span>
                </span>
                <span className="hidden h-3.5 w-px bg-paper-200 sm:block" aria-hidden="true" />
                <span className="inline-flex max-w-full items-center gap-1.5">
                  <Icon name="Sparkles" size={14} className="text-sage-500" />
                  <span className="min-w-0">{t('AgentChat.page.featureGenerative')}</span>
                </span>
              </div>
              <div className="flex flex-wrap justify-center gap-2">
                {SUGGESTION_KEYS.map((key) => {
                  const label = t(key);
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => applySuggestion(label)}
                      className={cn(
                        'rounded-pill border border-paper-200 bg-white px-3.5 py-1.5 text-small text-ink-700',
                        'transition-all duration-base ease-soft hover:-translate-y-0.5',
                        'hover:border-sage-300 hover:text-sage-900 hover:shadow-soft',
                        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-500/30',
                      )}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="space-y-10">
            {renderedTurns.map((turn, index) => {
            const errorInfo = classifyTurnError(turn);
            return (
            <div
              key={turn.id}
              data-turn={turn.id}
              data-aside-turn={turn.id}
              className="space-y-3"
              style={anchor?.id === turn.id ? { minHeight: anchor.minHeight } : undefined}
            >
              {turn.userText && turn.id === lastTurnId ? (
                <RetryableMessage
                  key={turn.runId}
                  text={turn.userSource === 'continue' ? t('AgentChat.style.continue') : turn.userText}
                  canRetry={session.canRetryLastTurn}
                  canEdit={session.canEditLastTurn}
                  impact={session.retryImpact}
                  onRetry={retryTurn}
                />
              ) : turn.userText && (
                <div className="flex justify-end">
                  <p className="max-w-[85%] whitespace-pre-wrap rounded-lg rounded-br-xs bg-sage-50 px-4 py-2.5 text-body leading-relaxed text-ink-900 shadow-soft ring-1 ring-sage-300/25">
                    {turn.userSource === 'continue' ? t('AgentChat.style.continue') : turn.userText}
                  </p>
                </div>
              )}

              <div tabIndex={-1} data-ref-target={turnAnchor(turn.id)} className="scroll-mt-4 rounded-md outline-none">
                <MessageContent blocks={turn.blocks} />
              </div>

              <AsideChips
                asides={turn.asides}
                titleOf={asideTitle}
                activeId={asideView?.asideId}
                onOpen={(asideId, opener) => openAsidePanel(turn.id, asideId, opener)}
              />

              {/* 刷新时没跑完的那一轮：内容保留、明确告知、不自动重放 */}
              {turn.status === 'interrupted' && (
                <div className="flex items-start gap-2 rounded-md border border-paper-200/70 bg-paper-100/50 px-3 py-2 text-small text-ink-500">
                  <Icon name="Clock" size={14} className="mt-0.5 shrink-0 text-ink-300" />
                  <span>{t('AgentChat.history.interrupted')}</span>
                </div>
              )}

              {hasLesson && !hasLectureText(turn) && (
                <QuestionPreview questions={mergeQuestions(turn.questions, turn.blocks)} />
              )}

              {hasLesson && (
                <TurnQuestionsLine
                  count={countQuestions(mergeQuestions(turn.questions, turn.blocks))}
                  waiting={index === renderedTurns.length - 1 ? latestWaiting : 0}
                  selected={twoColumn && turn.id === (pickedTurn ?? latestTurn)?.id}
                  onSelect={() => showTurnQuestions(turn.id)}
                />
              )}

              {turn.error && (
                <div className="rounded-md border border-state-alert/35 bg-state-alert/[0.06] px-3.5 py-3">
                  <p className="flex items-center gap-2 text-small font-semibold text-ink-900">
                    <Icon name="TriangleAlert" size={14} className="text-state-alert" />
                    {t('AgentChat.page.errorTitle')}
                  </p>
                  {/* 分类文案：类别由运行层 endedBy 决定，见 errorAdapter */}
                  {errorInfo.kind === 'tool_unsupported' && (
                    <p className="mt-1.5 text-small leading-relaxed text-ink-700">
                      {t('AgentChat.page.toolUnsupported', {
                        endpoint: config.endpoint || t('AgentChat.config.notFilled'),
                        model: config.model || t('AgentChat.config.notFilled'),
                      })}
                    </p>
                  )}
                  {errorInfo.textKey && (
                    <p className="mt-1.5 text-small leading-relaxed text-ink-700">
                      {t(errorInfo.textKey)}
                    </p>
                  )}
                  <p className="mt-1.5 whitespace-pre-wrap break-words rounded-sm bg-white/70 px-2 py-1 font-mono text-caption text-ink-500">
                    {turn.error}
                  </p>
                </div>
              )}

              {index === renderedTurns.length - 1 && generating}
            </div>
            );
          })}

          </div>
          </div>
        </div>

      {hasLesson && (
        <LessonPanel
          key={session.conversationId ?? 'new'}
          plan={session.learningPlan}
          taught={session.taughtConcepts}
          showTaught={session.teachingStyle === STYLE_DIRECT}
          running={session.isRunning}
          onRequestChange={handlePlanRequest}
          canContinue={session.canContinue && configReady}
          onContinue={handleContinue}
          entries={
            <>
              <QuizEntry
                available={quizEntryProps.available}
                generating={quizGenerating}
                latest={latestQuiz}
                onOpen={(event) => openQuiz(event.currentTarget)}
              />
              <ReviewEntry
                available={reviewEntryProps.available}
                allTaught={allTaught}
                generating={reviewGenerating}
                review={session.review}
                stale={reviewStale}
                onOpen={(event) => openReview(event.currentTarget)}
              />
            </>
          }
          latestTurn={latestTurn}
          pickedTurn={pickedTurn}
          pickedNumber={pickedIndex + 1}
          onShowLatest={() => setPicked(null)}
          deskRef={deskRef}
          onSubmit={session.submitAnswer}
          onSkip={(questionId) => session.skipQuestion({ questionId })}
          onExplain={handleExplain}
          height={viewportHeight}
          layout={twoColumn ? LAYOUT_SIDE : LAYOUT_TAB}
          visible={twoColumn || (tab === 'questions' && !reviewOpen)}
        />
      )}

      {/* 输入区吸附在正文底部，上沿渐隐，滚动时正文从它下面经过 */}
      <footer className={cn('sticky bottom-0 z-10 col-start-1 row-start-2 bg-paper-50', (tab === 'questions' || reviewOpen) && 'hidden', 'before:pointer-events-none before:absolute before:inset-x-0 before:-top-6 before:h-6 before:bg-gradient-to-t before:from-paper-50 before:to-paper-50/0')}>
        {viewingReference && (
          <div className="pointer-events-none absolute inset-x-0 bottom-full z-10 mb-2 flex justify-center">
            <Button intent="primary" size="sm" className="pointer-events-auto shadow-lift" onClick={goBack}>
              <Icon name="Undo2" size={14} className="text-current" />
              {t('AgentChat.references.back')}
            </Button>
          </div>
        )}
        <div className="mx-auto w-full max-w-3xl px-4 pb-4 pt-2 sm:px-6">
          <TeachingStyleBar
            direct={session.teachingStyle === STYLE_DIRECT}
            changePending={session.styleChangePending}
            onChange={session.changeTeachingStyle}
            showContinue={session.canContinue}
            continueDisabled={!configReady}
            hasPending={session.pendingQuestions.length > 0}
            onContinue={handleContinue}
          />
          {/* ChatGPT 式输入胶囊：白色浮起 + 柔光，比画布更亮一档；聚焦描边变 sage */}
          <div
            className={cn(
              'flex items-end gap-2 rounded-lg border border-paper-200/70 bg-white p-2 shadow-soft',
              'transition-all duration-base ease-soft',
              'focus-within:border-sage-300 focus-within:shadow-lift',
            )}
          >
            <Textarea
              ref={inputRef}
              rows={2}
              value={inputText}
              onChange={(event) => setInputText(event.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={
                session.isAwaitingUser
                  ? t(twoColumn ? 'AgentChat.page.placeholderAwaitingSide' : tabbed ? 'AgentChat.page.placeholderAwaitingTab' : 'AgentChat.page.placeholderAwaiting')
                  : t('AgentChat.page.placeholderSend')
              }
              disabled={!configReady}
              aria-label={t('AgentChat.page.inputAriaLabel')}
              className="border-0 bg-transparent px-2 py-1.5 focus:ring-0"
            />
            {/* 上下文占用：输入胶囊内的低存在感圆环，点开看详情 */}
            <ContextWindowIndicator
              estimate={contextEstimate}
              capacity={contextCapacity}
              usage={contextUsage}
              model={config.model}
              onConfigure={() => setConfigOpen(true)}
            />
            {/* shrink-0 + nowrap：窄屏下按钮被压缩会让「发送」两字折行 */}
            {session.canCancel ? (
              <Button
                intent="secondary"
                size="md"
                className="shrink-0 whitespace-nowrap"
                onClick={session.cancelRun}
              >
                <Icon name="Square" size={14} className="text-current" />
                {t('AgentChat.page.cancel')}
              </Button>
            ) : (
              <Button
                intent="primary"
                size="md"
                className="shrink-0 whitespace-nowrap"
                onClick={handleSend}
                disabled={!canSend}
              >
                <Icon name="ArrowUp" size={14} strokeWidth={2.25} className="text-current" />
                {t('AgentChat.page.send')}
              </Button>
            )}
          </div>
        </div>
      </footer>
      </div>
      </main>

      <SelectionAsk rootRef={scrollRef} enabled={history.ready && renderedTurns.length > 0 && !reviewOpen} onAsk={askQuote} />

      {openAside && (
        <AsidePanel
          aside={openAside}
          title={asideTitle(openAside)}
          ready={configReady}
          canAddToMain={configReady && !session.isRunning && Boolean(asideMain?.text)}
          onFollowUp={(question) => session.continueAside({ ...asideView, question })}
          onRetry={() => session.continueAside(asideView)}
          onStop={() => session.cancelAside(asideView)}
          onAddToMain={() => {
            if (!asideMain?.text) return;
            session.requestAsideInMain(asideMain);
            closeAside();
          }}
          onJump={
            asideJumpTarget
              ? () => {
                  const opener = asideOpenerRef.current;
                  setAsideView(null);
                  asideOpenerRef.current = null;
                  jumpAnywhere(asideJumpTarget, opener);
                }
              : undefined
          }
          onClose={closeAside}
        />
      )}

      {quizOpen && (
        <QuizPanel
          quiz={latestQuiz}
          status={session.quizStatus}
          names={conceptNames}
          plan={session.learningPlan}
          ready={configReady}
          running={session.isRunning}
          onStart={() => session.createQuiz()}
          onCancel={session.cancelQuiz}
          onSubmit={(answers) => latestQuiz && session.submitQuiz({ quizId: latestQuiz.id, answers })}
          onFollowup={(questionId) => {
            if (!latestQuiz) return;
            session.quizFollowup({ quizId: latestQuiz.id, questionId });
            closeQuiz();
          }}
          onAsk={askQuizQuestion}
          onClose={() => closeQuiz()}
        />
      )}

      <DebugDrawer
        open={debugOpen && debugLog.enabled}
        records={debugLog.records}
        onClose={closeDebug}
        onClear={debugLog.clear}
      />

      <ConfigPanel
        debugEnabled={debugLog.enabled}
        onDebugChange={debugLog.setEnabled}
        open={configOpen}
        onClose={() => setConfigOpen(false)}
        mainConfig={configSnapshot.main}
        optionConfig={configSnapshot.option}
        onMainConfigChange={handleMainConfigChange}
        onOptionConfigChange={handleOptionConfigChange}
        transferDisabled={session.isRunning || !history.ready}
        beforeTransfer={history.checkpoint}
        onDataImported={() => {
          setConfigSnapshot(readConfigSnapshot());
          debugLog.refresh();
          history.refreshAfterImport();
          setShowMigrationNotice(readMainPromptMigrationState({ storage: localStorage,
            builtIns: BUILT_IN_MAIN_PROMPTS }).shouldNotify);
        }}
      />

      <HistoryDrawer
        open={historyOpen}
        items={history.conversations}
        currentId={session.conversationId}
        errorText={historyErrorText}
        running={session.isRunning}
        onClose={() => setHistoryOpen(false)}
        onOpen={handleOpenConversation}
        onRename={history.renameConversation}
        onDelete={history.removeConversation}
        onExport={(id) => {
          const result = history.exportConversation(id, {
            user: t('AgentChat.history.textUser'), assistant: t('AgentChat.history.textAssistant'),
            skipped: t('AgentChat.history.textSkipped'), explain: t('AgentChat.history.textExplain'),
            deferred: t('AgentChat.history.textDeferred'), goOn: t('AgentChat.style.continue'), untitled: t('AgentChat.history.untitled'),
            aside: t('AgentChat.aside.textLabel'), quiz: t('AgentChat.quiz.textLabel'),
          });
          if (!result.ok) return result;
          try {
            downloadConversationText(result.text);
            return { ok: true };
          } catch { return { ok: false, reason: 'unavailable' }; }
        }}
        onDismissError={dismissHistoryError}
      />
    </div>
    </ReferenceContext.Provider>
  );
}

export default AgentChatPage;
