import { useEffect, useId, useState, useRef } from 'react';
import PropTypes from 'prop-types';
import Draggable from 'react-draggable';
import { Resizable } from 'react-resizable';
import 'react-resizable/css/styles.css';
import { useTranslation } from 'react-i18next';
import MarkdownRenderer from '../MarkdownRenderer/MarkdownRenderer';
import useMediaQuery, { BREAKPOINTS } from '../../hooks/useMediaQuery';
import { Button, Icon, BrandLogo, LevelIcon, cn } from '@/components/ui';
import { getAnswerWaitSeconds } from '../../utils/answerPreferences';

// 档位 key → tailwind level-* token class（必须写出完整类名才能被 Tailwind 提取）
const LEVEL_TEXT_CLASS = {
  none:     'text-ink-500',
  heard:    'text-sage-700',
  basic:    'text-sage-700',
  familiar: 'text-level-tree',
  expert:   'text-level-forest',
};

/**
 * AnswerCard：答题浮层，支持候选答案、自定义回答、倒计时、拖拽、缩放与折叠。
 * `embedded` 时不带外框、标题与题干，由容器排版；作答规则与浮层相同。
 */

const LEVEL_ORDER = ['none', 'heard', 'basic', 'familiar', 'expert'];

const AnswerCard = ({
  question,
  onLevelSelect,
  onClose,
  // 可选：传入时显示「直接讲给我」
  onExplain,
  // 可选：题目下方的附加内容
  extra,
  // 可选：调用方声明「这一轮已结束」。不传时按答案是否为空判断
  answerSettled,
  // 可选：嵌入容器内排版
  embedded = false,
  // 可选：嵌入时放在提交按钮左侧的操作
  actions,
  // eslint-disable-next-line no-unused-vars
  theme,
}) => {
  const { t } = useTranslation();
  const isDesktop = useMediaQuery(BREAKPOINTS.md);
  const [customAnswer, setCustomAnswer] = useState('');
  const localAnswers = question?.answer || {};
  const [revealedCards, setRevealedCards] = useState({});
  const [selectedLevel, setSelectedLevel] = useState(null);
  const [hoveredCard, setHoveredCard] = useState(null);
  const [countdowns, setCountdowns] = useState(() => ({ global: getAnswerWaitSeconds() }));
  const [isDragging, setIsDragging] = useState(false);
  const [isCollapsed, setIsCollapsed] = useState(false);

  const LEVEL_LABELS = {
    none: t('AnswerCard.none'),
    heard: t('AnswerCard.heard'),
    basic: t('AnswerCard.basic'),
    familiar: t('AnswerCard.familiar'),
    expert: t('AnswerCard.expert'),
  };

  // ── 尺寸（恢复 localStorage） ──
  const [size, setSize] = useState(() => {
    const savedSize = localStorage.getItem('answerCardSize');
    if (savedSize) {
      try {
        const parsedSize = JSON.parse(savedSize);
        if (
          parsedSize &&
          parsedSize.width >= 450 &&
          parsedSize.width <= 1200 &&
          parsedSize.height >= 350 &&
          parsedSize.height <= window.innerHeight * 0.9
        ) {
          return parsedSize;
        }
      } catch (e) {
        console.error('Error parsing saved size:', e);
      }
    }
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const initialWidth = Math.min(
      Math.max(700, viewportWidth * 0.65),
      viewportWidth * 0.75,
    );
    const targetHeight = initialWidth * 0.7;
    const initialHeight = Math.min(
      Math.max(560, targetHeight),
      viewportHeight * 0.84,
    );
    return { width: initialWidth, height: initialHeight };
  });

  const [position, setPosition] = useState(() => {
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    return {
      x: Math.max((viewportWidth - size.width) / 2, 20),
      y: Math.max((viewportHeight - size.height) / 2, 20),
    };
  });

  const nodeRef = useRef(null);
  const submittedRef = useRef(false);
  const questionId = question?.id ?? question?.question;
  const optionsReady = Object.values(localAnswers).some((value) => Array.isArray(value) && value.length > 0);

  // A new question starts a new preview/selection session.
  useEffect(() => {
    setSelectedLevel(null);
    setRevealedCards({});
    setCustomAnswer('');
    setHoveredCard(null);
    submittedRef.current = false;
  }, [questionId]);

  // ── 倒计时 ──
  useEffect(() => {
    const countdown = optionsReady ? getAnswerWaitSeconds() : 0;
    setCountdowns({ global: countdown });
    if (countdown <= 0) return;
    const timer = setInterval(() => {
      setCountdowns((prev) => {
        if (prev.global > 0) return { global: prev.global - 1 };
        clearInterval(timer);
        return { global: 0 };
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [questionId, optionsReady]);

  if (!question || typeof question !== 'object') return null;
  if (!question.question || !question.answer) return null;

  const isLoading = Object.values(localAnswers).every((value) => value === '');
  // 不传 answerSettled 时，下面两个派生值等于 `isLoading` / `!isLoading`。
  // 候选答案为空时（`answer` 为 `{}`）仍要把自定义输入放出来，否则学生无法作答。
  const hasAnswerOptions = Object.keys(localAnswers).length > 0;
  const showFailurePanel = isLoading || (Boolean(answerSettled) && !hasAnswerOptions);
  const showAnswerInput = !isLoading || Boolean(answerSettled);
  const isCountingDown = countdowns.global > 0;

  // ── 拖拽 ──
  const handleDragStart = () => setIsDragging(true);
  const handleDragStop = (e, data) => {
    setIsDragging(false);
    setPosition({ x: data.x, y: data.y });
  };

  const toggleCollapse = (e) => {
    e.stopPropagation();
    setIsCollapsed(!isCollapsed);
  };

  // ── 选档 / 自定义 ──
  const handleLevelPreview = (level) => {
    if (isCountingDown || submittedRef.current) return;
    setRevealedCards((prev) => ({ ...prev, [level]: true }));
    setSelectedLevel(level);
  };

  const handleLevelConfirm = (level = selectedLevel) => {
    if (isCountingDown || submittedRef.current) return;
    const answerArray = localAnswers[level];
    if (!Array.isArray(answerArray) || answerArray.length === 0) return;
    const answerContent = answerArray[0].content;
    submittedRef.current = true;
    onLevelSelect?.(level, answerContent);
  };

  const handleCustomSubmit = (e) => {
    if (submittedRef.current) return;
    if (e && e.type === 'keydown') {
      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent?.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        if (customAnswer.trim()) {
          submittedRef.current = true;
          onLevelSelect?.('custom', customAnswer.trim());
          onClose?.();
        }
      }
      return;
    }
    if (customAnswer.trim()) {
      submittedRef.current = true;
      onLevelSelect?.('custom', customAnswer.trim());
      onClose?.();
    }
  };

  // 想不出来时不必等倒计时
  const handleExplain = () => {
    if (submittedRef.current) return;
    submittedRef.current = true;
    onExplain();
  };

  if (embedded) {
    return (
      <EmbeddedAnswer
        t={t}
        levels={LEVEL_ORDER.filter((level) => Array.isArray(localAnswers[level]) && localAnswers[level].length > 0)}
        labels={LEVEL_LABELS}
        answers={localAnswers}
        countdown={countdowns.global}
        revealed={revealedCards}
        selectedLevel={selectedLevel}
        onPreview={handleLevelPreview}
        onConfirm={handleLevelConfirm}
        showFailure={showFailurePanel}
        showInput={showAnswerInput}
        custom={customAnswer}
        onCustomChange={(value) => {
          setCustomAnswer(value);
          setSelectedLevel(null);
        }}
        onCustomSubmit={handleCustomSubmit}
        actions={actions}
      />
    );
  }

  // ── Card body：mobile / desktop 共用 ──
  const cardBody = (
        <div
          ref={nodeRef}
          className={cn(
            'pointer-events-auto overflow-hidden',
            'border border-paper-200 bg-paper-50 shadow-float',
            isDesktop
              ? 'absolute z-[10000] rounded-lg transition-all duration-fast'
              : 'fixed inset-0 z-[10000] flex flex-col',
          )}
          style={
            isDesktop
              ? {
                  width: isCollapsed ? '300px' : `${size.width}px`,
                  height: isCollapsed ? 'auto' : `${size.height}px`,
                  transition: 'width 0.15s ease',
                }
              : undefined
          }
        >
          <div className="flex h-full min-h-0 flex-col">
            {/* ── 拖拽手柄 / 标题栏 ── */}
            <div
              className={cn(
                'drag-handle flex shrink-0 items-center justify-between border-b border-paper-200',
                'bg-paper-100 px-3 py-2.5 md:px-4 md:py-3',
                isDesktop && (isDragging ? 'cursor-grabbing' : 'cursor-grab'),
              )}
            >
              <div className="mr-2 flex min-w-0 items-center gap-2 text-ink-900">
                <BrandLogo size={20} expression="default" className="shrink-0 text-sage-700" />
                <span className="truncate font-sans text-small md:text-body">
                  {isCollapsed
                    ? question.question.length > 30
                      ? question.question.substring(0, 30) + '...'
                      : question.question
                    : t('AnswerCard.questionDetails')}
                </span>
              </div>

              {isCountingDown && !isCollapsed && (
                <div className="mx-2 hidden flex-1 items-center justify-center gap-1.5 rounded-pill bg-sun-300/40 px-3 py-1 md:flex md:mx-4">
                  <Icon name="Hourglass" size={14} className="text-sun-700" />
                  <span className="font-sans text-small text-sun-700">
                    {t('AnswerCard.tips1')}
                  </span>
                  <span className="font-sans tabular-nums font-bold text-sun-700">{countdowns.global}</span>
                  <span className="font-sans text-small text-sun-700">
                    {t('AnswerCard.tips2')}
                  </span>
                </div>
              )}

              <div className="flex items-center gap-1">
                {/* mobile 倒计时简化为右侧小徽章 */}
                {isCountingDown && !isCollapsed && !isDesktop && (
                  <span className="inline-flex items-center gap-1 rounded-pill bg-sun-300/40 px-2 py-0.5 font-sans tabular-nums text-caption font-bold text-sun-700">
                    <Icon name="Hourglass" size={12} className="text-current" />
                    {countdowns.global}
                  </span>
                )}
                {/* 折叠按钮：仅 desktop（mobile 全屏不需要折叠） */}
                {isDesktop && (
                  <Button
                    intent="ghost"
                    size="sm"
                    iconOnly
                    onClick={toggleCollapse}
                    className="collapse-button"
                    aria-label={isCollapsed ? '展开' : '折叠'}
                  >
                    <Icon name={isCollapsed ? 'Maximize2' : 'Minimize2'} size={14} />
                  </Button>
                )}
                <Button intent="ghost" size="sm" iconOnly onClick={onClose} aria-label="关闭">
                  <Icon name="X" size={14} />
                </Button>
              </div>
            </div>

            {/* ── 主区 ── */}
            {!isCollapsed && (
              <div className="card-content min-h-0 flex-1 overflow-hidden">
                <div className="flex h-full min-h-0 flex-col">
                  <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-paper-50">
                    {/* 问题 */}
                    <div className="max-h-[30%] shrink-0 overflow-y-auto border-b border-paper-200 p-3 md:px-4">
                      <div className="font-sans text-body font-medium leading-relaxed text-ink-900">
                        <MarkdownRenderer content={question.question} />
                      </div>
                      {extra}
                      {onExplain && (
                        <Button intent="ghost" size="sm" className="-ml-3 mt-1 text-sage-700" onClick={handleExplain}>
                          <Icon name="Lightbulb" size={14} className="text-current" />
                          {t('AnswerCard.explain')}
                        </Button>
                      )}
                    </div>

                    {/* 答案档位列 */}
                    <div className="min-h-0 flex-1 overflow-y-auto p-2 md:p-3 scrollbar-custom">
                      <div className="flex flex-col gap-2">
                        {showFailurePanel ? (
                          <LoadingPanel t={t} />
                        ) : (
                          <>
                            {LEVEL_ORDER.map((level) => {
                              const answerArray = localAnswers[level];
                              if (!Array.isArray(answerArray) || answerArray.length === 0)
                                return null;
                              return (
                                <LevelOption
                                  key={level}
                                  level={level}
                                  label={LEVEL_LABELS[level]}
                                  answer={answerArray[0]?.content}
                                  isHovered={hoveredCard === level}
                                  isRevealed={Boolean(revealedCards[level])}
                                  isSelected={selectedLevel === level}
                                  isCountingDown={isCountingDown}
                                  onClick={() => handleLevelPreview(level)}
                                  onConfirm={() => handleLevelConfirm(level)}
                                  onMouseEnter={() => {
                                    setHoveredCard(level);
                                    if (!isCountingDown) {
                                      setRevealedCards((prev) => ({ ...prev, [level]: true }));
                                    }
                                  }}
                                  onMouseLeave={() => setHoveredCard(null)}
                                  tipText={t('AnswerCard.tips3')}
                                />
                              );
                            })}

                          </>
                        )}
                      </div>
                    </div>

                    {/* 输入独立于选项滚动区，缩放和长答案不会挤走输入框。 */}
                    {showAnswerInput && (
                      <div className="shrink-0 border-t border-paper-200 bg-paper-100/50 p-3 md:px-4">
                        <CustomOption
                              value={customAnswer}
                              onChange={(value) => {
                                setCustomAnswer(value);
                                setSelectedLevel(null);
                              }}
                              onKeyDown={handleCustomSubmit}
                              onSubmit={handleCustomSubmit}
                              isHovered={hoveredCard === 'custom'}
                              onMouseEnter={() => setHoveredCard('custom')}
                              onMouseLeave={() => setHoveredCard(null)}
                              label={t('AnswerCard.customAnswer')}
                              placeholder={t('AnswerCard.placeholder')}
                              sendTitle={t('AnswerCard.send')}
                        />
                        {optionsReady && (
                          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                            <span className="text-caption text-ink-500">
                              {t('AnswerCard.selectionHint')}
                            </span>
                            <Button
                              intent="primary"
                              size="lg"
                              className="w-full sm:w-auto"
                              disabled={!selectedLevel || isCountingDown}
                              onClick={() => handleLevelConfirm()}
                            >
                              {selectedLevel
                                ? t('AnswerCard.confirmLevel', { level: LEVEL_LABELS[selectedLevel] })
                                : t('AnswerCard.confirmSelection')}
                            </Button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* ── 缩放手柄（仅 desktop） ── */}
            {isDesktop && (
              <div className="absolute bottom-0 right-0 h-4 w-4 cursor-se-resize text-sage-500">
                <Icon
                  name="GripHorizontal"
                  size={14}
                  className="rotate-45 text-current opacity-50 hover:opacity-100 transition-opacity"
                />
              </div>
            )}
          </div>
        </div>
  );

  if (!isDesktop) {
    // ── Mobile: 全屏 modal，无拖拽 / 无缩放 / 无折叠 ──
    return cardBody;
  }

  // ── Desktop: 拖拽 + 缩放 ──
  return (
    <Draggable
      nodeRef={nodeRef}
      handle=".drag-handle"
      position={position}
      onStart={handleDragStart}
      onStop={handleDragStop}
      bounds="parent"
    >
      <Resizable
        width={size.width}
        height={size.height}
        onResize={(e, { size: next }) => setSize({ width: next.width, height: next.height })}
        onResizeStop={(e, { size: next }) => {
          localStorage.setItem(
            'answerCardSize',
            JSON.stringify({ width: next.width, height: next.height }),
          );
        }}
        minConstraints={[450, 350]}
        maxConstraints={[1200, window.innerHeight * 0.9]}
        resizeHandles={['se']}
      >
        {cardBody}
      </Resizable>
    </Draggable>
  );
};

AnswerCard.propTypes = {
  question: PropTypes.object,
  onLevelSelect: PropTypes.func,
  onClose: PropTypes.func,
  onExplain: PropTypes.func,
  extra: PropTypes.node,
  answerSettled: PropTypes.bool,
  embedded: PropTypes.bool,
  actions: PropTypes.node,
  theme: PropTypes.string,
};

// ─────────────────────────────────────────────────────────
// 子组件
// ─────────────────────────────────────────────────────────

function LoadingPanel({ t }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-md border border-paper-200 bg-paper-100 p-6">
      <BrandLogo size={56} expression="thinking" className="text-sage-700" />
      <div className="text-center">
        <p className="font-sans text-h2 text-ink-900">{t('AnswerCard.aiError')}</p>
        <p className="mt-1 font-sans text-body text-ink-500">
          {t('AnswerCard.aiErrorTips')}
        </p>
      </div>
    </div>
  );
}
LoadingPanel.propTypes = { t: PropTypes.func.isRequired };

function LevelOption({
  level,
  label,
  answer,
  isHovered,
  isRevealed,
  isSelected,
  isCountingDown,
  onClick,
  onConfirm,
  onMouseEnter,
  onMouseLeave,
  tipText,
  compact = false,
}) {
  const touchRef = useRef(null);
  const lastTapRef = useRef(null);
  const isInteractiveChild = (event) => event.target.closest('a, button, input, textarea, select');

  return (
    <div
      className={cn(
        'group transition-colors duration-fast',
        'outline-none focus-visible:ring-2 focus-visible:ring-sage-500/30',
        compact
          ? cn('rounded-md px-2.5 py-2', isSelected ? 'bg-sage-50' : 'hover:bg-sage-50/60')
          : cn(
              'rounded-sm border bg-paper-50 px-3 py-2.5 focus-visible:border-sage-500',
              isSelected ? 'border-sage-500 bg-sage-50 ring-1 ring-sage-500' : isHovered ? 'border-sage-300' : 'border-paper-200',
            ),
        isCountingDown ? 'cursor-not-allowed opacity-80' : 'cursor-pointer',
        'touch-manipulation',
      )}
      onClick={(event) => {
        if (!isInteractiveChild(event)) onClick();
      }}
      onDoubleClick={(event) => {
        if (!isInteractiveChild(event)) onConfirm();
      }}
      onPointerDown={(event) => {
        if (event.pointerType === 'mouse' || isCountingDown || isInteractiveChild(event)) return;
        touchRef.current = { x: event.clientX, y: event.clientY, time: event.timeStamp, moved: false };
      }}
      onPointerMove={(event) => {
        const touch = touchRef.current;
        if (touch && Math.hypot(event.clientX - touch.x, event.clientY - touch.y) > 10) {
          touch.moved = true;
        }
      }}
      onPointerCancel={() => {
        touchRef.current = null;
        lastTapRef.current = null;
      }}
      onPointerUp={(event) => {
        const touch = touchRef.current;
        touchRef.current = null;
        if (!touch || touch.moved || event.timeStamp - touch.time > 500 || isCountingDown || isInteractiveChild(event)) {
          lastTapRef.current = null;
          return;
        }
        const last = lastTapRef.current;
        if (last && event.timeStamp - last.time < 300 && Math.hypot(event.clientX - last.x, event.clientY - last.y) < 24) {
          lastTapRef.current = null;
          onConfirm();
        } else {
          lastTapRef.current = { time: event.timeStamp, x: event.clientX, y: event.clientY };
        }
      }}
      role="button"
      tabIndex={isCountingDown ? -1 : 0}
      aria-disabled={isCountingDown}
      aria-pressed={isSelected}
      onFocus={onMouseEnter}
      onBlur={onMouseLeave}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onClick();
        }
      }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      {compact ? (
        <div className="flex items-start gap-3">
          <LevelIcon level={level} size={22} className="mt-px shrink-0" />
          <div className="min-w-0 flex-1 break-words font-sans text-small leading-relaxed text-ink-900">
            <p className="flex items-baseline justify-between gap-2">
              <span className={cn('text-small font-medium', LEVEL_TEXT_CLASS[level])}>{label}</span>
              {!isRevealed && <span className="text-caption text-ink-500">{tipText}</span>}
            </p>
            {isRevealed && <MarkdownRenderer content={answer} />}
          </div>
        </div>
      ) : (
      <div className="flex items-start gap-3">
        {/* 左：生长插画 + 档位文字 */}
        <div className="flex w-20 shrink-0 items-center gap-2 pt-0.5">
          <LevelIcon
            level={level}
            size={22}
            className={cn(
              'transition-transform duration-base ease-snap',
              isHovered && !isCountingDown && 'scale-110',
            )}
          />
          <span className={cn('text-small font-medium', LEVEL_TEXT_CLASS[level])}>{label}</span>
        </div>

        {/* 右：内容 / reveal 提示 */}
        <div className="min-w-0 flex-1 break-words font-sans text-small leading-relaxed text-ink-700">
          <div className="relative">
            <div
              aria-hidden={!isRevealed}
              className={cn(
                'transition-opacity duration-fast',
                isRevealed ? 'visible opacity-100' : 'invisible opacity-0',
              )}
            >
              <div>
                <MarkdownRenderer content={answer} />
              </div>
            </div>

            {!isRevealed && (
              <div className="absolute inset-0 flex flex-col items-center justify-center">
                <div
                  className="absolute inset-0"
                  style={{
                    backgroundImage:
                      'linear-gradient(rgba(31,35,48,0.04) 1px, transparent 1px), linear-gradient(90deg, rgba(31,35,48,0.04) 1px, transparent 1px)',
                    backgroundSize: '20px 20px',
                    backgroundPosition: '-0.5px -0.5px',
                  }}
                />
                <div className="z-10 px-3 py-1.5 text-center text-sage-700">
                  <span className="inline-block border-b border-current pb-0.5 font-sans text-body tracking-[0.03em]">
                    {tipText}
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      )}
    </div>
  );
}

LevelOption.propTypes = {
  level: PropTypes.oneOf(LEVEL_ORDER).isRequired,
  label: PropTypes.string.isRequired,
  answer: PropTypes.string,
  isHovered: PropTypes.bool,
  isRevealed: PropTypes.bool,
  isSelected: PropTypes.bool,
  isCountingDown: PropTypes.bool,
  onClick: PropTypes.func.isRequired,
  onConfirm: PropTypes.func.isRequired,
  onMouseEnter: PropTypes.func.isRequired,
  onMouseLeave: PropTypes.func.isRequired,
  tipText: PropTypes.string.isRequired,
  compact: PropTypes.bool,
};

const noop = () => {};

/** 嵌入形态：未查看的选项只占一行，点开才展开，避免把输入框挤出题卡。 */
function EmbeddedAnswer({
  t,
  levels,
  labels,
  answers,
  countdown,
  revealed,
  selectedLevel,
  onPreview,
  onConfirm,
  showFailure,
  showInput,
  custom,
  onCustomChange,
  onCustomSubmit,
  actions,
}) {
  const inputId = useId();
  const waiting = countdown > 0;
  const canSubmit = selectedLevel ? !waiting : custom.trim().length > 0;

  return (
    <div className="space-y-3">
      {showFailure && <p className="text-small text-ink-500">{t('AnswerCard.aiErrorTips')}</p>}

      {levels.length > 0 && (
        <div>
          {waiting && (
            <p className="mb-1 flex items-center gap-1.5 px-2.5 text-small text-sun-700">
              <Icon name="Hourglass" size={14} className="shrink-0 text-current" />
              <span>
                {t('AnswerCard.tips1')} <b className="tabular-nums">{countdown}</b> {t('AnswerCard.tips2')}
              </span>
            </p>
          )}
          <div className="-mx-2.5 space-y-0.5">
            {levels.map((level) => (
              <LevelOption
                key={level}
                compact
                level={level}
                label={labels[level]}
                answer={answers[level][0]?.content}
                isRevealed={Boolean(revealed[level])}
                isSelected={selectedLevel === level}
                isCountingDown={waiting}
                onClick={() => onPreview(level)}
                onConfirm={() => onConfirm(level)}
                onMouseEnter={noop}
                onMouseLeave={noop}
                tipText={t('AnswerCard.tips3')}
              />
            ))}
          </div>
        </div>
      )}

      {showInput && (
        <>
          <label htmlFor={inputId} className="sr-only">{t('AnswerCard.customAnswer')}</label>
          <textarea
            id={inputId}
            rows={3}
            value={custom}
            onChange={(event) => onCustomChange(event.target.value)}
            onKeyDown={onCustomSubmit}
            placeholder={t('AnswerCard.placeholder')}
            className="block w-full resize-none rounded-md bg-paper-100/80 px-3.5 py-2.5 font-sans text-small leading-relaxed text-ink-900 caret-sage-500 outline-none transition-colors duration-fast placeholder:text-ink-500 focus:bg-paper-50 focus:ring-2 focus:ring-sage-500/30"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1">{actions}</div>
            <Button
              intent="primary"
              size="md"
              className="ml-auto"
              disabled={!canSubmit}
              onClick={() => (selectedLevel ? onConfirm() : onCustomSubmit())}
            >
              {selectedLevel ? t('AnswerCard.confirmLevel', { level: labels[selectedLevel] }) : t('AnswerCard.submit')}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

EmbeddedAnswer.propTypes = {
  t: PropTypes.func.isRequired,
  levels: PropTypes.arrayOf(PropTypes.string).isRequired,
  labels: PropTypes.object.isRequired,
  answers: PropTypes.object.isRequired,
  countdown: PropTypes.number.isRequired,
  revealed: PropTypes.object.isRequired,
  selectedLevel: PropTypes.string,
  onPreview: PropTypes.func.isRequired,
  onConfirm: PropTypes.func.isRequired,
  showFailure: PropTypes.bool.isRequired,
  showInput: PropTypes.bool.isRequired,
  custom: PropTypes.string.isRequired,
  onCustomChange: PropTypes.func.isRequired,
  onCustomSubmit: PropTypes.func.isRequired,
  actions: PropTypes.node,
};

function CustomOption({
  value,
  onChange,
  onKeyDown,
  onSubmit,
  isHovered,
  onMouseEnter,
  onMouseLeave,
  label,
  placeholder,
  sendTitle,
}) {
  const canSend = value.trim().length > 0;
  return (
    <div
      className={cn(
        'group transition-colors duration-fast',
        isHovered && 'text-ink-900',
      )}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <Icon name="Pencil" size={16} className="text-sage-700" />
          <label htmlFor="custom-answer" className="text-small font-medium text-ink-700">{label}</label>
        </div>
        <div className="min-w-0 flex-1">
          <div className="relative">
            <textarea
              id="custom-answer"
              rows={2}
              value={value}
              onChange={(e) => onChange(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder={placeholder}
              className={cn(
                'block h-[72px] w-full rounded-sm border border-paper-200 bg-paper-50 px-3 py-2 pr-12',
                'font-sans text-small leading-[1.45] text-ink-900 caret-sage-500',
                'placeholder:font-normal placeholder:text-ink-500 resize-none',
                'transition-colors duration-fast outline-none',
                'focus:border-sage-500 focus:ring-2 focus:ring-sage-500/20',
              )}
            />
            <button
              type="button"
              onClick={onSubmit}
              disabled={!canSend}
              title={sendTitle}
              aria-label={sendTitle}
              className={cn(
                'absolute right-2.5 bottom-2.5 inline-flex h-7 w-7 items-center justify-center rounded-pill',
                'transition-all duration-fast ease-snap',
                canSend
                  ? 'bg-sage-500 text-white hover:bg-sage-700 active:scale-95'
                  : 'bg-paper-200 text-ink-300 cursor-not-allowed',
              )}
            >
              <Icon name="Send" size={14} className="text-current -rotate-12" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

CustomOption.propTypes = {
  value: PropTypes.string.isRequired,
  onChange: PropTypes.func.isRequired,
  onKeyDown: PropTypes.func.isRequired,
  onSubmit: PropTypes.func.isRequired,
  isHovered: PropTypes.bool,
  onMouseEnter: PropTypes.func.isRequired,
  onMouseLeave: PropTypes.func.isRequired,
  label: PropTypes.string.isRequired,
  placeholder: PropTypes.string.isRequired,
  sendTitle: PropTypes.string.isRequired,
};

export default AnswerCard;
