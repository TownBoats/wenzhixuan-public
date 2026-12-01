import { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { Button, Icon, cn } from '@/components/ui';
import MarkdownContent from '../../components/MessageContent/MarkdownContent';
import MessageContent from '../../components/MessageContent/MessageContent';
import ConceptGraph from './ConceptGraph';

/**
 * ReviewView：复盘视图（V4）。宽屏占讲解区，窄屏占满主区域；有返回。
 *
 * - 上方概念图：按前置关系分层，点节点滚到对应卡片
 * - 概念卡：结论、关键步骤、相关的图（点开沿用现有图卡与沙箱）、误解转述（可展开当时的原话，只在应用内）、
 *   跳回原轮、问一问（概念浮窗）
 * - 只渲染数据并调用回调；生成、停止、跳转、浮窗都由页面与会话命令完成
 */
function ReviewView({
  review,
  status,
  plan,
  names,
  figures,
  originalOf,
  conceptTurn,
  stale,
  ready,
  onStart,
  onCancel,
  onBack,
  onJumpTurn,
  onAskConcept,
  onExport,
  exportError = false,
}) {
  const { t, i18n } = useTranslation();
  const headingRef = useRef(null);
  const [openFigures, setOpenFigures] = useState(() => new Set());
  const [openOriginals, setOpenOriginals] = useState(() => new Set());
  const [withOriginals, setWithOriginals] = useState(false);

  // 打开视图时焦点移到标题，读屏与键盘从这里开始
  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, []);

  const generating = status.status === 'generating';
  const cardIds = new Set(review?.concepts.map((concept) => concept.conceptId) ?? []);
  const statusOf = (conceptId) => plan?.concepts.find((item) => item.id === conceptId)?.status;
  const createdAt = review?.createdAt
    ? new Date(review.createdAt).toLocaleString(i18n.language, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '';

  const toggle = (setter, key) =>
    setter((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const showCard = (conceptId) => {
    const card = document.getElementById(`review-card-${conceptId}`);
    if (!card) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    card.scrollIntoView({ block: 'start', behavior: reduced ? 'auto' : 'smooth' });
    card.focus({ preventScroll: true });
  };

  const renderOriginal = (source, key) => {
    const original = originalOf(source);
    if (!original) return <p key={key} className="text-caption text-ink-500">{t('AgentChat.review.originalMissing')}</p>;
    if (original.kind === 'message') {
      return (
        <p key={key} className="whitespace-pre-wrap break-words">
          <span className="text-ink-500">{t('AgentChat.review.yourMessage')}</span>
          {original.text}
        </p>
      );
    }
    return (
      <div key={key} className="space-y-0.5">
        <div className="break-words text-ink-500">
          <MarkdownContent content={t('AgentChat.review.questionWas', { text: original.question })} compact />
        </div>
        <p className="whitespace-pre-wrap break-words">
          <span className="text-ink-500">
            {original.skipped ? t('AgentChat.review.youSkipped') : t(original.picked ? 'AgentChat.review.youPicked' : 'AgentChat.review.youWrote')}
          </span>
          {original.answer}
        </p>
      </div>
    );
  };

  return (
    <section aria-labelledby="review-view-title" className="space-y-6">
      <header className="space-y-3">
        <Button intent="ghost" size="sm" onClick={onBack} className="-ml-2">
          <Icon name="ArrowLeft" size={14} className="text-current" />
          {t('AgentChat.review.back')}
        </Button>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h2 ref={headingRef} id="review-view-title" tabIndex={-1} className="text-h1 font-semibold text-ink-900 outline-none">
              {t('AgentChat.review.title')}
            </h2>
            <p className="text-small text-ink-500">{createdAt ? t('AgentChat.review.createdAt', { time: createdAt }) : t('AgentChat.review.subtitle')}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {review && onExport && (
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex min-h-8 cursor-pointer items-center gap-1.5 text-small text-ink-700">
                  <input
                    type="checkbox"
                    checked={withOriginals}
                    onChange={(event) => setWithOriginals(event.target.checked)}
                    className="accent-sage-500"
                  />
                  {t('AgentChat.review.includeOriginals')}
                </label>
                <Button intent="secondary" size="sm" onClick={() => onExport(withOriginals)} disabled={generating}>
                  <Icon name="Download" size={14} className="text-current" />
                  {t('AgentChat.review.export')}
                </Button>
              </div>
            )}
            <Button intent={review ? 'secondary' : 'primary'} size="sm" onClick={onStart} disabled={!ready || generating}>
              <Icon name="RefreshCw" size={14} className="text-current" />
              {t(review ? 'AgentChat.review.regenerate' : 'AgentChat.review.start')}
            </Button>
          </div>
        </div>
      </header>

      <div aria-live="polite" className="space-y-3 empty:hidden">
        {generating && (
          <div className="flex flex-wrap items-center gap-3 rounded-sm bg-paper-100/70 px-3 py-3 text-small text-ink-700">
            <Icon name="LoaderCircle" size={16} className="animate-spin text-sage-700 motion-reduce:animate-none" />
            <span className="min-w-0 flex-1">{t('AgentChat.review.generating')}</span>
            <Button intent="secondary" size="sm" onClick={onCancel}>
              {t('AgentChat.review.stop')}
            </Button>
          </div>
        )}
        {!generating && status.status === 'failed' && (
          <div className="flex flex-wrap items-center gap-2 rounded-sm bg-paper-100/70 px-3 py-2 text-small text-ink-700">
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
        {review && stale && !generating && <p className="text-small text-sun-700">{t('AgentChat.review.staleNote')}</p>}
        {exportError && <p className="text-small text-sun-700">{t('AgentChat.review.exportFailed')}</p>}
      </div>

      {!review && !generating && status.status !== 'failed' && (
        <div className="rounded-lg border border-dashed border-paper-200 px-4 py-8 text-center">
          <p className="text-body text-ink-700">{t('AgentChat.review.empty')}</p>
          <p className="mt-1 text-small text-ink-500">{t('AgentChat.review.entryHint')}</p>
        </div>
      )}

      {review && (
        <>
          <section aria-labelledby="review-summary-title" className="rounded-lg bg-sage-50 px-4 py-3">
            <h3 id="review-summary-title" className="text-caption font-semibold text-sage-900">
              {t('AgentChat.review.summary')}
            </h3>
            <div className="text-body text-ink-900">
              <MarkdownContent content={review.summary} compact />
            </div>
          </section>

          {plan && plan.concepts.length > 0 && <ConceptGraph concepts={plan.concepts} cardIds={cardIds} onSelect={showCard} />}

          <div className="space-y-5">
            {review.concepts.map((concept) => {
              const status = statusOf(concept.conceptId);
              const name = names.get(concept.conceptId) ?? t('AgentChat.quiz.unknownConcept');
              const turnId = conceptTurn(concept.conceptId);
              return (
                <article
                  key={concept.conceptId}
                  id={`review-card-${concept.conceptId}`}
                  tabIndex={-1}
                  aria-labelledby={`review-card-title-${concept.conceptId}`}
                  className="scroll-mt-4 rounded-lg border border-paper-200 bg-white px-4 py-4 outline-none focus-visible:ring-2 focus-visible:ring-sage-500/30 sm:px-5"
                >
                  <h3 id={`review-card-title-${concept.conceptId}`} className="flex flex-wrap items-baseline justify-between gap-x-3 text-h2 font-semibold text-ink-900">
                    <span className="min-w-0 break-words">{name}</span>
                    {status && (
                      <span className={cn('text-caption font-normal', status === 'gap' ? 'text-sun-700' : 'text-ink-500')}>
                        {t(`AgentChat.plan.status.${status}`)}
                      </span>
                    )}
                  </h3>
                  <div className="mt-1 text-body text-ink-900">
                    <MarkdownContent content={concept.conclusion} compact />
                  </div>

                  {concept.steps.length > 0 && (
                    <ol className="mt-3 list-decimal space-y-1 pl-5 text-small text-ink-700 marker:text-ink-500">
                      {concept.steps.map((step) => (
                        <li key={step} className="break-words">
                          <MarkdownContent content={step} compact />
                        </li>
                      ))}
                    </ol>
                  )}

                  {concept.figures.some((ref) => figures.has(ref)) && (
                    <div className="mt-3 space-y-2">
                      <h4 className="text-caption font-semibold text-ink-700">{t('AgentChat.review.figuresTitle')}</h4>
                      {concept.figures
                        .filter((ref) => figures.has(ref))
                        .map((ref) => {
                          const figure = figures.get(ref);
                          const open = openFigures.has(ref);
                          return (
                            <div key={ref}>
                              <button
                                type="button"
                                aria-expanded={open}
                                onClick={() => toggle(setOpenFigures, ref)}
                                className="inline-flex max-w-full items-center gap-1.5 rounded-pill border border-sage-300/50 bg-white px-2.5 py-1 text-caption text-sage-700 transition-colors duration-fast hover:bg-sage-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-500/30"
                              >
                                <Icon name={open ? 'ChevronUp' : 'Image'} size={12} className="text-current" />
                                <span className="truncate">{t('AgentChat.references.figure', { number: figure.number, title: figure.title })}</span>
                              </button>
                              {open && (
                                <div className="mt-2">
                                  <MessageContent blocks={[figure.block]} />
                                </div>
                              )}
                            </div>
                          );
                        })}
                    </div>
                  )}

                  {concept.misconceptions.length > 0 && (
                    <div className="mt-3">
                      <h4 className="text-caption font-semibold text-ink-700">{t('AgentChat.review.misconceptions')}</h4>
                      <ul className="mt-1 space-y-2">
                        {concept.misconceptions.map((item, index) => {
                          const key = `${concept.conceptId}:${index}`;
                          const open = openOriginals.has(key);
                          return (
                            <li key={key} className="rounded-sm bg-sun-300/10 px-3 py-2 text-small text-ink-700">
                              <MarkdownContent content={item.text} compact />
                              <button
                                type="button"
                                aria-expanded={open}
                                onClick={() => toggle(setOpenOriginals, key)}
                                className="mt-1 text-caption text-sage-700 underline decoration-sage-300 decoration-dotted underline-offset-2 hover:text-sage-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-500/30"
                              >
                                {t(open ? 'AgentChat.review.hideOriginal' : 'AgentChat.review.showOriginal')}
                              </button>
                              {open && (
                                <div className="mt-2 space-y-2 border-l-2 border-paper-200 pl-3 text-small text-ink-700">
                                  {item.sources.map((source, at) => renderOriginal(source, at))}
                                </div>
                              )}
                            </li>
                          );
                        })}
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

                  <div className="mt-4 flex flex-wrap gap-2 border-t border-paper-200/70 pt-3">
                    {turnId && (
                      <Button intent="secondary" size="sm" onClick={(event) => onJumpTurn(turnId, event.currentTarget)}>
                        <Icon name="BookOpen" size={14} className="text-current" />
                        {t('AgentChat.review.jumpTurn')}
                      </Button>
                    )}
                    <Button intent="ghost" size="sm" onClick={(event) => onAskConcept(concept.conceptId, event.currentTarget)} disabled={!ready}>
                      <Icon name="MessageCircleQuestion" size={14} className="text-current" />
                      {t('AgentChat.review.ask')}
                    </Button>
                  </div>
                </article>
              );
            })}
          </div>
          <p className="text-caption text-ink-500">{t('AgentChat.review.note')}</p>
        </>
      )}
    </section>
  );
}

ReviewView.propTypes = {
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
        misconceptions: PropTypes.arrayOf(
          PropTypes.shape({ text: PropTypes.string.isRequired, sources: PropTypes.arrayOf(PropTypes.object).isRequired }),
        ).isRequired,
        openPoints: PropTypes.arrayOf(PropTypes.string).isRequired,
      }),
    ).isRequired,
  }),
  /** `{ status: 'idle'|'generating'|'failed', reason? }` */
  status: PropTypes.shape({ status: PropTypes.string.isRequired, reason: PropTypes.string }).isRequired,
  /** 当前计划（概念图与状态） */
  plan: PropTypes.object,
  /** 概念 id → 名称 */
  names: PropTypes.instanceOf(Map).isRequired,
  /** 图编号 → `{ block, number, title }`（block 交给现有图卡渲染） */
  figures: PropTypes.instanceOf(Map).isRequired,
  /** 误解来源 → 当时的原话（`findReviewOriginal`） */
  originalOf: PropTypes.func.isRequired,
  /** 概念 id → 讲它的那一轮 id（没讲过为 null） */
  conceptTurn: PropTypes.func.isRequired,
  /** 复盘之后又有新的一轮 */
  stale: PropTypes.bool.isRequired,
  ready: PropTypes.bool.isRequired,
  onStart: PropTypes.func.isRequired,
  onCancel: PropTypes.func.isRequired,
  onBack: PropTypes.func.isRequired,
  onJumpTurn: PropTypes.func.isRequired,
  onAskConcept: PropTypes.func.isRequired,
  /** 导出 HTML 副本（V5）：参数为是否附上原话；不传则不显示 */
  onExport: PropTypes.func,
  /** 上次导出失败 */
  exportError: PropTypes.bool,
};

export default ReviewView;
