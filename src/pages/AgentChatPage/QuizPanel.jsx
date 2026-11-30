import { useLayoutEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { Button, Icon, cn } from '@/components/ui';
import MarkdownContent from '../../components/MessageContent/MarkdownContent';

/**
 * QuizPanel：小测。按讲过的概念出单选题，逐题作答，交卷后本地判分并显示解析。
 *
 * - 模态（原生 `<dialog>`）：作答时专注于题目；Esc 或点遮罩关闭，焦点回到打开它的元素
 * - 只渲染小测数据并调用回调；出题、交卷、交给导师都由会话命令完成
 * - 答错的题可交给导师（主对话新开一轮），或在概念浮窗里问（先关闭本面板）
 */

const LETTERS = 'ABCD';

function QuizPanel({ quiz, status, names, plan, ready, running, onStart, onCancel, onSubmit, onFollowup, onAsk, onClose }) {
  const { t } = useTranslation();
  const dialogRef = useRef(null);
  const [picks, setPicks] = useState({ quizId: null, answers: [] });

  // 在 DOM 移除前关闭：模态解除后焦点才能交还给页面上的入口
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal?.();
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, []);

  const generating = status.status === 'generating';
  const submitted = Boolean(quiz?.results);
  const answers = submitted ? quiz.answers : picks.quizId === quiz?.id ? picks.answers : [];
  const remaining = quiz ? quiz.questions.filter((_, index) => !Number.isInteger(answers[index])).length : 0;
  const correct = submitted ? quiz.questions.filter((question, index) => answers[index] === question.answerIndex).length : 0;

  const pick = (index, value) => {
    if (submitted || !quiz) return;
    const next = picks.quizId === quiz.id ? [...picks.answers] : [];
    next[index] = value;
    setPicks({ quizId: quiz.id, answers: next });
  };

  const statusLabel = (conceptId) => {
    const concept = plan?.concepts.find((item) => item.id === conceptId);
    return concept ? t(`AgentChat.plan.status.${concept.status}`) : '';
  };

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="quiz-panel-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current) onClose();
      }}
      className={cn(
        'm-0 max-h-none max-w-none overflow-hidden bg-white p-0 text-ink-900 shadow-lift backdrop:bg-ink-900/30',
        'inset-x-0 bottom-0 top-auto h-[92dvh] w-full rounded-t-lg',
        'sm:inset-0 sm:m-auto sm:h-fit sm:w-[min(40rem,calc(100vw-3rem))] sm:rounded-lg',
      )}
    >
      {/* 布局放在内层：dialog 关闭时靠浏览器默认的 display:none 隐藏 */}
      <div className="flex h-full flex-col sm:max-h-[min(46rem,90dvh)]">
        <header className="flex items-start gap-2 border-b border-paper-200/70 px-4 pb-2.5 pt-3 sm:px-5">
          <Icon name="ListChecks" size={16} className="mt-1 text-sage-700" />
          <div className="min-w-0 flex-1">
            <h2 id="quiz-panel-title" className="text-body font-semibold text-ink-900">
              {t('AgentChat.quiz.title')}
            </h2>
            <p className="text-caption text-ink-500">{t('AgentChat.quiz.subtitle')}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('AgentChat.quiz.close')}
            title={t('AgentChat.quiz.close')}
            className="shrink-0 rounded-sm p-1.5 text-ink-500 transition-colors duration-fast hover:bg-paper-100 hover:text-ink-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-500/30"
          >
            <Icon name="X" size={16} className="text-current" />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 scrollbar-custom sm:px-5" aria-live="polite">
          {generating && (
            <div className="flex flex-wrap items-center gap-3 rounded-sm bg-paper-100/70 px-3 py-3 text-small text-ink-700">
              <Icon name="LoaderCircle" size={16} className="animate-spin text-sage-700 motion-reduce:animate-none" />
              <span className="min-w-0 flex-1">{t('AgentChat.quiz.generating')}</span>
              <Button intent="secondary" size="sm" onClick={onCancel}>
                {t('AgentChat.quiz.stop')}
              </Button>
            </div>
          )}

          {!generating && status.status === 'failed' && (
            <div className="mb-4 flex flex-wrap items-center gap-2 rounded-sm bg-paper-100/70 px-3 py-2 text-small text-ink-700">
              <Icon name="TriangleAlert" size={14} className="text-sun-700" />
              <span className="min-w-0 flex-1">
                {t(status.reason === 'timeout' ? 'AgentChat.quiz.timeout' : status.reason === 'invalid' ? 'AgentChat.quiz.invalid' : 'AgentChat.quiz.failed')}
              </span>
              <Button intent="secondary" size="sm" onClick={onStart} disabled={!ready}>
                <Icon name="RefreshCw" size={14} className="text-current" />
                {t('AgentChat.quiz.retry')}
              </Button>
            </div>
          )}

          {!generating && !quiz && status.status !== 'failed' && (
            <p className="text-small text-ink-500">{t('AgentChat.quiz.empty')}</p>
          )}

          {!generating && quiz && (
            <>
              {submitted && (
                <section aria-labelledby="quiz-result-title" className="mb-5 rounded-md bg-sage-50 px-4 py-3">
                  <h3 id="quiz-result-title" className="text-body font-semibold text-sage-900">
                    {t('AgentChat.quiz.score', { correct, total: quiz.questions.length })}
                  </h3>
                  <ul className="mt-1 space-y-0.5 text-small text-ink-700">
                    {quiz.results.map((item) => (
                      <li key={item.conceptId} className="break-words">
                        {t('AgentChat.quiz.conceptResult', {
                          name: names.get(item.conceptId) ?? t('AgentChat.quiz.unknownConcept'),
                          correct: item.correct,
                          total: item.total,
                          status: statusLabel(item.conceptId),
                        })}
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              <ol className="space-y-6">
                {quiz.questions.map((question, index) => {
                  const picked = answers[index];
                  const wrong = submitted && picked !== question.answerIndex;
                  const name = names.get(question.conceptId);
                  return (
                    <li key={question.id}>
                      <fieldset className="min-w-0">
                        <legend className="mb-2 w-full min-w-0">
                          <span className="block text-caption text-ink-500">
                            {t('AgentChat.quiz.number', { index: index + 1, total: quiz.questions.length })}
                            {name && ` · ${name}`}
                          </span>
                          <span className="block min-w-0 text-ink-900">
                            <MarkdownContent content={question.text} compact />
                          </span>
                        </legend>
                        <div className="space-y-1.5">
                          {question.options.map((option, at) => {
                            const isAnswer = submitted && at === question.answerIndex;
                            const isWrongPick = submitted && at === picked && wrong;
                            return (
                              <label
                                key={at}
                                className={cn(
                                  'flex min-h-10 items-start gap-2.5 rounded-sm border px-3 py-2 text-small transition-colors duration-fast',
                                  submitted ? 'cursor-default' : 'cursor-pointer hover:bg-paper-100',
                                  !submitted && picked === at ? 'border-sage-500 bg-sage-50' : 'border-paper-200',
                                  isAnswer && 'border-sage-500 bg-sage-50',
                                  isWrongPick && 'border-sun-500 bg-sun-300/20',
                                )}
                              >
                                <input
                                  type="radio"
                                  name={`${quiz.id}-${question.id}`}
                                  checked={picked === at}
                                  disabled={submitted}
                                  onChange={() => pick(index, at)}
                                  className="mt-1 accent-sage-500"
                                />
                                <span className="w-4 shrink-0 pt-px font-medium text-ink-500">{LETTERS[at]}</span>
                                <span className="min-w-0 flex-1 break-words">
                                  <MarkdownContent content={option} compact />
                                </span>
                                {isAnswer && (
                                  <span className="shrink-0 text-caption font-medium text-sage-700">{t('AgentChat.quiz.correctMark')}</span>
                                )}
                                {isWrongPick && (
                                  <span className="shrink-0 text-caption font-medium text-sun-700">{t('AgentChat.quiz.yourPick')}</span>
                                )}
                              </label>
                            );
                          })}
                        </div>
                      </fieldset>
                      {submitted && (
                        <div className="mt-2 rounded-sm bg-paper-100/70 px-3 py-2 text-small text-ink-700">
                          <p className={cn('font-medium', wrong ? 'text-sun-700' : 'text-sage-700')}>
                            {t(wrong ? 'AgentChat.quiz.wrong' : 'AgentChat.quiz.right')}
                          </p>
                          <MarkdownContent content={question.explanation} compact />
                          {wrong && (
                            <div className="mt-2 flex flex-wrap gap-2">
                              <Button
                                intent="secondary"
                                size="sm"
                                onClick={() => onFollowup(question.id)}
                                disabled={!ready || running}
                                title={running ? t('AgentChat.quiz.followupBusy') : t('AgentChat.quiz.followupHint')}
                              >
                                <Icon name="CornerDownLeft" size={14} className="text-current" />
                                {t('AgentChat.quiz.followup')}
                              </Button>
                              <Button intent="ghost" size="sm" onClick={() => onAsk(question.id)} disabled={!ready}>
                                <Icon name="MessageCircleQuestion" size={14} className="text-current" />
                                {t('AgentChat.quiz.ask')}
                              </Button>
                            </div>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ol>
            </>
          )}
        </div>

        <footer className="flex flex-wrap items-center gap-2 border-t border-paper-200/70 px-4 pb-4 pt-3 sm:px-5">
          {quiz && !submitted && !generating ? (
            <>
              <span className="text-caption text-ink-500">
                {remaining > 0 ? t('AgentChat.quiz.remaining', { count: remaining }) : t('AgentChat.quiz.allAnswered')}
              </span>
              <Button intent="primary" size="md" className="ml-auto" onClick={() => onSubmit(answers)} disabled={remaining > 0}>
                {t('AgentChat.quiz.submit')}
              </Button>
            </>
          ) : (
            <>
              <span className="text-caption text-ink-500">{t('AgentChat.quiz.note')}</span>
              <Button intent={quiz ? 'secondary' : 'primary'} size="md" className="ml-auto" onClick={onStart} disabled={!ready || generating}>
                {t(quiz ? 'AgentChat.quiz.again' : 'AgentChat.quiz.start')}
              </Button>
            </>
          )}
        </footer>
      </div>
    </dialog>
  );
}

QuizPanel.propTypes = {
  /** 最近一次小测；没有时为 null */
  quiz: PropTypes.shape({
    id: PropTypes.string.isRequired,
    questions: PropTypes.arrayOf(
      PropTypes.shape({
        id: PropTypes.string.isRequired,
        conceptId: PropTypes.string.isRequired,
        text: PropTypes.string.isRequired,
        options: PropTypes.arrayOf(PropTypes.string).isRequired,
        answerIndex: PropTypes.number.isRequired,
        explanation: PropTypes.string.isRequired,
      }),
    ).isRequired,
    answers: PropTypes.arrayOf(PropTypes.number),
    results: PropTypes.arrayOf(PropTypes.object),
  }),
  /** `{ status: 'idle'|'generating'|'failed', reason? }` */
  status: PropTypes.shape({ status: PropTypes.string.isRequired, reason: PropTypes.string }).isRequired,
  /** 概念 id → 名称 */
  names: PropTypes.instanceOf(Map).isRequired,
  /** 叠加小测后的计划，用于显示现在的状态 */
  plan: PropTypes.object,
  ready: PropTypes.bool.isRequired,
  /** 主运行进行中：「交给导师」不可用 */
  running: PropTypes.bool.isRequired,
  onStart: PropTypes.func.isRequired,
  onCancel: PropTypes.func.isRequired,
  onSubmit: PropTypes.func.isRequired,
  onFollowup: PropTypes.func.isRequired,
  onAsk: PropTypes.func.isRequired,
  onClose: PropTypes.func.isRequired,
};

export default QuizPanel;
