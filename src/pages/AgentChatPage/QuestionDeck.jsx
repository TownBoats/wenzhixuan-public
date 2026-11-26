import { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { Button, Icon, cn } from '@/components/ui';
import AnswerCard from '../../components/AnswerCard/AnswerCard';
import MarkdownContent from '../../components/MessageContent/MarkdownContent';
import { ReferenceChips } from '../../components/References/References';
import { levelSelectToSubmission, toAnswerCardModel } from './questionAdapter';
import { PREPARING, questionLabelKey } from './mergeQuestions';

/** 题干超过这个长度时用正文字号，避免占满题卡 */
const LONG_TEXT = 90;

/**
 * QuestionDeck：一轮的问题叠成一张题卡，同时只突出一道，就地作答。
 *
 * - 第一道要点「作答」才展开，等待倒计时从那时开始；之后的题自动展开
 * - 看过的题只隐藏不卸载，草稿、已查看的候选与倒计时都保留
 * - 不拼答案、不触发下一轮，只发命令
 */
function QuestionDeck({ questions, canAnswer, refocusRef, onSubmit, onSkip, onExplain }) {
  const { t } = useTranslation();
  const [pickedId, setPickedId] = useState(null);
  const [answering, setAnswering] = useState(false);
  const [visited, setVisited] = useState(() => new Set());
  const sheetRef = useRef(null);

  const isPending = (question) => question.state === 'pending';
  const picked = questions.findIndex((question) => question.id === pickedId);
  const firstPending = questions.findIndex((question) => isPending(question) || question.state === PREPARING);
  const index = picked >= 0 ? picked : Math.max(firstPending, 0);
  const active = questions[index];
  const activeId = active?.id;
  const open = answering && canAnswer;
  const waiting = questions.filter((question) => isPending(question) || question.state === PREPARING).length;

  useEffect(() => {
    if (!open || !activeId) return;
    setVisited((prev) => (prev.has(activeId) ? prev : new Set(prev).add(activeId)));
  }, [open, activeId]);

  // 答完一题后，焦点落到下一题
  useEffect(() => {
    if (!refocusRef.current || !activeId) return;
    refocusRef.current = false;
    sheetRef.current?.focus({ preventScroll: true });
  }, [activeId, refocusRef]);

  const resolve = (command) => {
    refocusRef.current = true;
    setPickedId(null);
    command();
  };

  const actionsFor = (question) => (
    <>
      <Button intent="ghost" size="sm" className="-ml-2 px-2" disabled={!canAnswer} onClick={() => resolve(() => onExplain(question.id))}>
        {t('AgentChat.questionGroup.explain')}
      </Button>
      <Button intent="ghost" size="sm" className="px-2" disabled={!canAnswer} onClick={() => resolve(() => onSkip(question.id))}>
        {t('AgentChat.questionGroup.skip')}
      </Button>
    </>
  );

  return (
    <div className="relative">
      {/* 下面还压着题时露出一角 */}
      {waiting > 1 && (
        <div
          aria-hidden="true"
          className="absolute inset-x-4 -bottom-3.5 h-16 rounded-lg border border-paper-200 bg-paper-50 shadow-lift"
        />
      )}
      <div ref={sheetRef} tabIndex={-1} className="relative rounded-lg bg-white px-6 pb-5 pt-5 shadow-lift outline-none">
        <header className="mb-3 flex items-end justify-between gap-3">
          <span aria-hidden="true" className="text-[34px] font-light leading-none tracking-tight tabular-nums text-sage-700">
            {index + 1}
          </span>
          {questions.length > 1 && (
            <div role="group" aria-label={t('AgentChat.questionGroup.title', { count: questions.length })} className="flex items-center gap-1">
              {questions.map((question, position) => (
                <button
                  key={question.toolCallId ?? question.id}
                  type="button"
                  aria-pressed={position === index}
                  aria-label={t('AgentChat.panel.questionTab', { number: position + 1, status: t(questionLabelKey(question)) })}
                  title={t(questionLabelKey(question))}
                  onClick={() => setPickedId(question.id)}
                  className={cn(
                    'flex h-7 w-7 items-center justify-center rounded-full text-small tabular-nums transition-colors duration-fast',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-500/40',
                    position === index ? 'bg-sage-700 font-medium text-white' : 'text-ink-500 hover:bg-sage-50 hover:text-ink-900',
                  )}
                >
                  {!isPending(question) && question.state !== PREPARING ? (
                    <Icon name={question.state === 'answered' ? 'Check' : 'Minus'} size={14} className="text-current" />
                  ) : (
                    position + 1
                  )}
                </button>
              ))}
            </div>
          )}
        </header>

        {questions.map((question, position) => {
          const isActive = position === index;
          const preparing = question.state === PREPARING;
          const pending = isPending(question);
          const mountAnswer = pending && open && (isActive || visited.has(question.id));
          return (
            <article
              key={question.toolCallId ?? question.id}
              hidden={!isActive}
              data-question={question.toolCallId ?? question.id}
              aria-busy={preparing || undefined}
            >
              <div>
                {question.text ? (
                  <MarkdownContent content={question.text} compact size={question.text.length > LONG_TEXT ? 'body' : 'h2'} />
                ) : (
                  <div className="space-y-2.5 py-2" aria-hidden="true">
                    <div className="h-3.5 w-4/5 animate-pulse rounded-sm bg-paper-200" />
                    <div className="h-3.5 w-1/2 animate-pulse rounded-sm bg-paper-200" />
                  </div>
                )}
              </div>
              <ReferenceChips refs={question.refs} className="mt-3" />

              {preparing && (
                <p className="mt-4 flex items-center gap-1.5 text-small text-ink-500">
                  <Icon name="LoaderCircle" size={14} className="animate-spin text-sage-500" />
                  {t('AgentChat.questionGroup.preparing')}
                </p>
              )}

              {mountAnswer && (
                <div className="mt-4">
                  <AnswerCard
                    embedded
                    question={toAnswerCardModel(question)}
                    answerSettled
                    onLevelSelect={(level, content) =>
                      resolve(() => onSubmit(levelSelectToSubmission(question.id, level, content)))
                    }
                    actions={actionsFor(question)}
                  />
                </div>
              )}

              {pending && !open && (
                <div className="mt-5 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1">{actionsFor(question)}</div>
                  <Button intent="primary" size="md" disabled={!canAnswer} onClick={() => { refocusRef.current = false; setAnswering(true); }}>
                    {t('AgentChat.questionGroup.open')}
                  </Button>
                </div>
              )}

              {!pending && !preparing && (
                <div className="mt-4 border-l-2 border-sage-300 pl-3 text-small">
                  <p className="text-ink-500">{t(questionLabelKey(question))}</p>
                  {question.answer && <p className="mt-0.5 whitespace-pre-wrap break-words text-ink-700">{question.answer}</p>}
                </div>
              )}
            </article>
          );
        })}
      </div>
    </div>
  );
}

QuestionDeck.propTypes = {
  questions: PropTypes.arrayOf(PropTypes.object).isRequired,
  canAnswer: PropTypes.bool.isRequired,
  /** 提交后需要把焦点还给题卡或右侧区域 */
  refocusRef: PropTypes.object.isRequired,
  onSubmit: PropTypes.func.isRequired,
  onSkip: PropTypes.func.isRequired,
  onExplain: PropTypes.func.isRequired,
};

/** 旧轮与作废的题：只读，按行文排列，不做成卡片。 */
export function QuestionNotes({ questions }) {
  const { t } = useTranslation();
  return (
    <ol className="space-y-6">
      {questions.map((question, index) => (
        <li key={question.toolCallId ?? question.id} className="grid grid-cols-[1.75rem_minmax(0,1fr)]">
          <span className="text-h2 font-light tabular-nums text-sage-500">{index + 1}</span>
          <div className="min-w-0">
            <div className="text-body"><MarkdownContent content={question.text ?? ''} compact /></div>
            <ReferenceChips refs={question.refs} className="mt-1" />
            <p className="mt-1 text-caption text-ink-500">{t(questionLabelKey(question))}</p>
            {question.answer && (
              <p className="mt-1 whitespace-pre-wrap break-words border-l-2 border-sage-300 pl-3 text-small text-ink-700">{question.answer}</p>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

QuestionNotes.propTypes = { questions: PropTypes.arrayOf(PropTypes.object).isRequired };

export default QuestionDeck;
