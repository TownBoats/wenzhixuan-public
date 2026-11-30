import { useLayoutEffect, useRef } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { Button, Icon, cn } from '@/components/ui';
import MarkdownContent from '../../components/MessageContent/MarkdownContent';

/**
 * ReviewPanel：复盘（V3 的只读呈现）。按概念列出结论、关键步骤、相关的图、误解转述与待检验点。
 *
 * - 模态（原生 `<dialog>`），Esc 或点遮罩关闭，焦点回到入口
 * - 只渲染复盘数据并调用回调；生成、停止都由会话命令完成
 * - 概念图、打开图卡、跳回原轮与展开原话在 V4 的复盘视图里
 */
function ReviewPanel({ review, status, names, plan, figures, stale, ready, onStart, onCancel, onClose }) {
  const { t, i18n } = useTranslation();
  const dialogRef = useRef(null);

  // 在 DOM 移除前关闭：模态解除后焦点才能交还给页面上的入口
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal?.();
    return () => {
      if (dialog?.open) dialog.close();
    };
  }, []);

  const generating = status.status === 'generating';
  const statusOf = (conceptId) => plan?.concepts.find((item) => item.id === conceptId)?.status;
  const createdAt = review?.createdAt
    ? new Date(review.createdAt).toLocaleString(i18n.language, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '';

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="review-panel-title"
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
        'sm:inset-0 sm:m-auto sm:h-fit sm:w-[min(44rem,calc(100vw-3rem))] sm:rounded-lg',
      )}
    >
      {/* 布局放在内层：dialog 关闭时靠浏览器默认的 display:none 隐藏 */}
      <div className="flex h-full flex-col sm:max-h-[min(50rem,90dvh)]">
        <header className="flex items-start gap-2 border-b border-paper-200/70 px-4 pb-2.5 pt-3 sm:px-5">
          <Icon name="NotebookText" size={16} className="mt-1 text-sage-700" />
          <div className="min-w-0 flex-1">
            <h2 id="review-panel-title" className="text-body font-semibold text-ink-900">
              {t('AgentChat.review.title')}
            </h2>
            <p className="text-caption text-ink-500">
              {createdAt ? t('AgentChat.review.createdAt', { time: createdAt }) : t('AgentChat.review.subtitle')}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('AgentChat.review.close')}
            title={t('AgentChat.review.close')}
            className="shrink-0 rounded-sm p-1.5 text-ink-500 transition-colors duration-fast hover:bg-paper-100 hover:text-ink-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-500/30"
          >
            <Icon name="X" size={16} className="text-current" />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 scrollbar-custom sm:px-5" aria-live="polite">
          {generating && (
            <div className="mb-4 flex flex-wrap items-center gap-3 rounded-sm bg-paper-100/70 px-3 py-3 text-small text-ink-700">
              <Icon name="LoaderCircle" size={16} className="animate-spin text-sage-700 motion-reduce:animate-none" />
              <span className="min-w-0 flex-1">{t('AgentChat.review.generating')}</span>
              <Button intent="secondary" size="sm" onClick={onCancel}>
                {t('AgentChat.review.stop')}
              </Button>
            </div>
          )}

          {!generating && status.status === 'failed' && (
            <div className="mb-4 flex flex-wrap items-center gap-2 rounded-sm bg-paper-100/70 px-3 py-2 text-small text-ink-700">
              <Icon name="TriangleAlert" size={14} className="text-sun-700" />
              <span className="min-w-0 flex-1">
                {t(status.reason === 'timeout' ? 'AgentChat.review.timeout' : status.reason === 'invalid' ? 'AgentChat.review.invalid' : 'AgentChat.review.failed')}
              </span>
              <Button intent="secondary" size="sm" onClick={onStart} disabled={!ready}>
                <Icon name="RefreshCw" size={14} className="text-current" />
                {t('AgentChat.review.retry')}
              </Button>
            </div>
          )}

          {!review && !generating && status.status !== 'failed' && (
            <p className="text-small text-ink-500">{t('AgentChat.review.empty')}</p>
          )}

          {review && (
            <>
              {stale && !generating && <p className="mb-3 text-caption text-sun-700">{t('AgentChat.review.staleNote')}</p>}
              <section aria-labelledby="review-summary-title" className="mb-6 rounded-md bg-sage-50 px-4 py-3">
                <h3 id="review-summary-title" className="text-caption font-semibold text-sage-900">
                  {t('AgentChat.review.summary')}
                </h3>
                <div className="text-body text-ink-900">
                  <MarkdownContent content={review.summary} compact />
                </div>
              </section>

              <div className="space-y-6">
                {review.concepts.map((concept) => {
                  const status = statusOf(concept.conceptId);
                  return (
                    <article key={concept.conceptId} aria-labelledby={`review-${concept.conceptId}`}>
                      <h3 id={`review-${concept.conceptId}`} className="flex flex-wrap items-baseline justify-between gap-x-3 text-body font-semibold text-ink-900">
                        <span className="min-w-0 break-words">{names.get(concept.conceptId) ?? t('AgentChat.quiz.unknownConcept')}</span>
                        {status && (
                          <span className={cn('text-caption font-normal', status === 'gap' ? 'text-sun-700' : 'text-ink-500')}>
                            {t(`AgentChat.plan.status.${status}`)}
                          </span>
                        )}
                      </h3>
                      <div className="mt-1 text-small text-ink-900">
                        <MarkdownContent content={concept.conclusion} compact />
                      </div>
                      {concept.steps.length > 0 && (
                        <ol className="mt-2 list-decimal space-y-0.5 pl-5 text-small text-ink-700 marker:text-ink-500">
                          {concept.steps.map((step) => (
                            <li key={step} className="break-words">
                              <MarkdownContent content={step} compact />
                            </li>
                          ))}
                        </ol>
                      )}
                      {concept.figures.length > 0 && (
                        <p className="mt-2 break-words text-caption text-ink-500">
                          {t('AgentChat.review.figures', {
                            list: concept.figures
                              .map((ref) => figures.get(ref))
                              .filter(Boolean)
                              .map((item) => t('AgentChat.references.figure', { number: item.number, title: item.title }))
                              .join('、'),
                          })}
                        </p>
                      )}
                      {concept.misconceptions.length > 0 && (
                        <div className="mt-3">
                          <h4 className="text-caption font-semibold text-ink-700">{t('AgentChat.review.misconceptions')}</h4>
                          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-small text-ink-700 marker:text-sun-500">
                            {concept.misconceptions.map((item) => (
                              <li key={item.text} className="break-words">
                                <MarkdownContent content={item.text} compact />
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {concept.openPoints.length > 0 && (
                        <div className="mt-3">
                          <h4 className="text-caption font-semibold text-ink-700">{t('AgentChat.review.openPoints')}</h4>
                          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-small text-ink-700 marker:text-sage-300">
                            {concept.openPoints.map((item) => (
                              <li key={item} className="break-words">
                                <MarkdownContent content={item} compact />
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            </>
          )}
        </div>

        <footer className="flex flex-wrap items-center gap-2 border-t border-paper-200/70 px-4 pb-4 pt-3 sm:px-5">
          <span className="text-caption text-ink-500">{t('AgentChat.review.note')}</span>
          <Button intent={review ? 'secondary' : 'primary'} size="md" className="ml-auto" onClick={onStart} disabled={!ready || generating}>
            {t(review ? 'AgentChat.review.regenerate' : 'AgentChat.review.start')}
          </Button>
        </footer>
      </div>
    </dialog>
  );
}

ReviewPanel.propTypes = {
  /** 最新一份复盘；没有时为 null */
  review: PropTypes.shape({
    createdAt: PropTypes.number,
    summary: PropTypes.string.isRequired,
    concepts: PropTypes.arrayOf(
      PropTypes.shape({
        conceptId: PropTypes.string.isRequired,
        conclusion: PropTypes.string.isRequired,
        steps: PropTypes.arrayOf(PropTypes.string).isRequired,
        figures: PropTypes.arrayOf(PropTypes.string).isRequired,
        misconceptions: PropTypes.arrayOf(PropTypes.shape({ text: PropTypes.string.isRequired })).isRequired,
        openPoints: PropTypes.arrayOf(PropTypes.string).isRequired,
      }),
    ).isRequired,
  }),
  /** `{ status: 'idle'|'generating'|'failed', reason? }` */
  status: PropTypes.shape({ status: PropTypes.string.isRequired, reason: PropTypes.string }).isRequired,
  /** 概念 id → 名称 */
  names: PropTypes.instanceOf(Map).isRequired,
  /** 当前计划（显示概念现在的状态） */
  plan: PropTypes.object,
  /** 页面上的引用目标（`projectReferences`），用来显示图的编号与标题 */
  figures: PropTypes.instanceOf(Map).isRequired,
  /** 复盘之后又有新的一轮 */
  stale: PropTypes.bool.isRequired,
  ready: PropTypes.bool.isRequired,
  onStart: PropTypes.func.isRequired,
  onCancel: PropTypes.func.isRequired,
  onClose: PropTypes.func.isRequired,
};

export default ReviewPanel;
