import { useContext, useLayoutEffect, useRef } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { BrandLogo, Button, Icon, cn } from '@/components/ui';
import { ReferenceContext } from '../../components/References/referenceContext';
import PlanAdjustForm from './PlanAdjustForm';

/**
 * LearningPath：宽屏时讲解与答题之间的学习路径，本身就是分界。
 *
 * - 收起：一条细脊，概念名在悬停或聚焦时显示
 * - 展开：同一组节点与概念名逐行对齐，成为完整计划
 * - 节点（展开时连同概念名）打开概念浮窗；讲过的概念可在浮窗里跳回原讲解
 */

const NODE_CLASS = {
  verified: 'border-sage-500 bg-sage-500 text-white',
  gap: 'border-sun-500 bg-sun-300',
  claimed: 'border-sage-500 bg-paper-50',
  unknown: 'border-ink-300 bg-paper-50',
};

/** 展开、收起时让节点从旧位置移到新位置。 */
function useNodeTransition(listRef, expanded, plan) {
  const tops = useRef(new Map());
  const lastExpanded = useRef(expanded);
  useLayoutEffect(() => {
    const toggled = lastExpanded.current !== expanded;
    lastExpanded.current = expanded;
    const animate = toggled && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    for (const row of listRef.current?.children ?? []) {
      const { top } = row.getBoundingClientRect();
      const before = tops.current.get(row.dataset.concept);
      if (animate && before !== undefined && before !== top) {
        row.firstElementChild.animate(
          [{ transform: `translateY(${before - top}px)` }, { transform: 'none' }],
          { duration: 420, easing: 'cubic-bezier(0.32, 0.72, 0.24, 1)' },
        );
      }
      tops.current.set(row.dataset.concept, top);
    }
  }, [expanded, listRef, plan]);
}

function LearningPath({
  plan,
  taught,
  showTaught,
  expanded,
  canCollapse,
  waiting,
  onToggle,
  onFormFocus,
  running,
  onRequestChange,
  canContinue,
  onContinue,
  entries,
}) {
  const { t } = useTranslation();
  const { askConcept } = useContext(ReferenceContext);
  const listRef = useRef(null);
  useNodeTransition(listRef, expanded, plan);

  const names = new Map(plan.concepts.map((item) => [item.id, item.name]));
  const taughtSet = new Set(taught);
  const verified = plan.concepts.filter((item) => item.status === 'verified').length;

  return (
    <nav
      aria-label={t('AgentChat.plan.title')}
      className={cn(
        'row-start-1 flex min-h-0 flex-col',
        expanded ? 'col-span-2 col-start-1 overflow-y-auto pb-8 pr-9 scrollbar-none' : 'col-start-1 pb-8',
      )}
    >
      <div className={cn('grid shrink-0 grid-cols-[4rem_minmax(0,1fr)] items-start pt-5', expanded && 'pb-5')}>
        <div className="flex h-8 justify-center">
          {canCollapse && (
            <button
              type="button"
              aria-expanded={expanded}
              onClick={onToggle}
              title={t(expanded ? 'AgentChat.panel.collapsePlan' : 'AgentChat.panel.expandPlan')}
              aria-label={t(expanded ? 'AgentChat.panel.collapsePlan' : 'AgentChat.panel.expandPlan')}
              className="flex h-8 w-8 items-center justify-center rounded-full text-ink-500 transition-colors duration-fast hover:bg-paper-100 hover:text-ink-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-500/40"
            >
              <Icon name={expanded ? 'PanelRightClose' : 'Map'} size={16} className="text-current" />
            </button>
          )}
        </div>
        {expanded && (
          <div className="min-w-0 pt-1">
            <h2 className="text-balance break-words text-h2 font-semibold text-ink-900">{plan.goal}</h2>
            <p className="mt-1 text-small tabular-nums text-ink-500">
              {showTaught && `${t('AgentChat.panel.taught', { done: taught.length, total: plan.concepts.length })}，`}
              {t('AgentChat.plan.progress', { done: verified, total: plan.concepts.length })}
            </p>
            {waiting > 0 && (
              <Button intent="primary" size="sm" className="mt-3" onClick={onToggle}>
                {t('AgentChat.panel.backToQuestions', { count: waiting })}
              </Button>
            )}
          </div>
        )}
      </div>

      <ol ref={listRef} className={cn('flex flex-col', !expanded && 'min-h-0 max-h-[38rem] flex-1')}>
        {plan.concepts.map((concept, index) => {
          const isCurrent = concept.id === plan.currentConceptId;
          const next = plan.concepts[index + 1];
          const status = t(
            isCurrent && concept.status === 'unknown'
              ? 'AgentChat.panel.learning'
              : `AgentChat.plan.status.${concept.status}`,
          );
          const requires = concept.requires.map((id) => names.get(id) ?? id).join('、');
          return (
            <li
              key={concept.id}
              data-concept={concept.id}
              aria-current={isCurrent ? 'step' : undefined}
              className={cn(
                'relative grid grid-cols-[4rem_minmax(0,1fr)] items-start',
                expanded ? 'pb-2.5' : 'min-h-[1.75rem] max-h-24 flex-1',
              )}
            >
              {/* 节点与下行线段一起移动 */}
              <div className="relative h-full w-16">
                {next && (
                  <span
                    aria-hidden="true"
                    className={cn(
                      'absolute left-1/2 top-5 -ml-px w-0.5',
                      expanded ? 'h-[calc(100%+0.625rem)]' : 'h-full',
                      taughtSet.has(concept.id) && taughtSet.has(next.id) ? 'bg-sage-300' : 'bg-paper-200',
                    )}
                  />
                )}
                <button
                  type="button"
                  aria-disabled={!askConcept}
                  aria-label={t(askConcept ? 'AgentChat.panel.nodeAsk' : 'AgentChat.panel.node', { name: concept.name, status })}
                  onClick={(event) => askConcept?.(concept.id, event.currentTarget)}
                  className={cn(
                    'group absolute left-1/2 top-0 flex h-10 w-10 -translate-x-1/2 items-center justify-center rounded-full',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-500/40',
                    !askConcept && 'cursor-default',
                  )}
                >
                  {isCurrent ? (
                    <span className="flex h-10 w-10 items-center justify-center rounded-full bg-paper-50">
                      <BrandLogo size={34} expression={running ? 'thinking' : 'default'} className="text-sage-900" />
                    </span>
                  ) : (
                    <span
                      className={cn(
                        'flex h-3.5 w-3.5 items-center justify-center rounded-full border-2 transition-transform duration-fast',
                        'group-hover:scale-125',
                        NODE_CLASS[concept.status] ?? NODE_CLASS.unknown,
                        concept.status === 'unknown' && taughtSet.has(concept.id) && 'border-sage-300 bg-sage-300',
                      )}
                    >
                      {concept.status === 'verified' && <Icon name="Check" size={12} strokeWidth={4} className="h-2 w-2 text-current" />}
                    </span>
                  )}
                  {!expanded && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute right-full top-1/2 z-20 mr-1 w-max max-w-[16rem] -translate-y-1/2 translate-x-1 rounded-sm bg-ink-900 px-2.5 py-1 text-left text-small text-white opacity-0 transition-all duration-fast group-hover:translate-x-0 group-hover:opacity-100 group-focus-visible:translate-x-0 group-focus-visible:opacity-100"
                    >
                      {concept.name}
                      <span className="ml-2 text-caption text-ink-300">{status}</span>
                    </span>
                  )}
                </button>
              </div>

              {expanded && (
                <div className="min-w-0 py-2">
                  <p className="flex items-baseline justify-between gap-3">
                    <button
                      type="button"
                      // 节点已有完整名称与状态，这里不再进入读屏顺序
                      tabIndex={-1}
                      aria-hidden="true"
                      disabled={!askConcept}
                      onClick={(event) => askConcept?.(concept.id, event.currentTarget)}
                      className={cn(
                        'min-w-0 break-words text-left decoration-sage-300 decoration-dotted underline-offset-4 hover:underline disabled:hover:no-underline',
                        isCurrent ? 'text-h2 font-semibold text-ink-900' : 'text-body text-ink-700',
                      )}
                    >
                      {concept.name}
                    </button>
                    <span className={cn('shrink-0 text-caption', concept.status === 'gap' ? 'text-sun-700' : 'text-ink-500')}>
                      {status}
                    </span>
                  </p>
                  {requires && (
                    <p className="break-words text-caption text-ink-500">{t('AgentChat.plan.requires', { names: requires })}</p>
                  )}
                  {concept.evidence && (
                    <p className="break-words text-caption text-ink-500">{t('AgentChat.plan.evidence', { text: concept.evidence })}</p>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>

      {/* 收起时只隐藏，保留没提交的调整内容 */}
      <div hidden={!expanded} className="pl-16">
        {canContinue && (
          <button
            type="button"
            onClick={onContinue}
            className="mb-5 mt-2 flex w-full items-center gap-3 rounded-lg bg-sage-50 px-4 py-3 text-left transition-colors duration-fast hover:bg-sage-300/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-500/40"
          >
            <span className="min-w-0 flex-1">
              <span className="block text-body font-medium text-sage-900">{t('AgentChat.style.continue')}</span>
              {plan.nextStep && (
                <span className="block break-words text-small text-ink-500">{plan.nextStep}</span>
              )}
            </span>
            <Icon name="ArrowRight" size={16} className="text-sage-700" />
          </button>
        )}
        {!canContinue && plan.nextStep && (
          <p className="mb-4 break-words text-small text-ink-500">{t('AgentChat.plan.nextStep', { text: plan.nextStep })}</p>
        )}
        {plan.conventions.length > 0 && (
          <div className="mb-5">
            <h3 className="text-caption font-semibold text-ink-700">{t('AgentChat.plan.conventions')}</h3>
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-small text-ink-700 marker:text-sage-300">
              {plan.conventions.map((item) => (
                <li key={item} className="break-words">{item}</li>
              ))}
            </ul>
          </div>
        )}
        {plan.concepts.some((item) => item.status === 'claimed') && (
          <p className="mb-5 text-caption text-ink-500">{t('AgentChat.plan.claimedHint')}</p>
        )}
        {entries && <div className="mb-5 space-y-2">{entries}</div>}
        <div onFocus={onFormFocus}>
          <PlanAdjustForm running={running} onRequestChange={onRequestChange} />
        </div>
      </div>
    </nav>
  );
}

LearningPath.propTypes = {
  plan: PropTypes.object.isRequired,
  /** 讲到过的概念 id */
  taught: PropTypes.arrayOf(PropTypes.string).isRequired,
  showTaught: PropTypes.bool.isRequired,
  expanded: PropTypes.bool.isRequired,
  canCollapse: PropTypes.bool.isRequired,
  /** 还没答的题数 */
  waiting: PropTypes.number.isRequired,
  onToggle: PropTypes.func.isRequired,
  onFormFocus: PropTypes.func.isRequired,
  running: PropTypes.bool.isRequired,
  onRequestChange: PropTypes.func.isRequired,
  canContinue: PropTypes.bool.isRequired,
  onContinue: PropTypes.func.isRequired,
  /** 小测、复盘入口（页面渲染好的元素）；没有时不显示 */
  entries: PropTypes.node,
};

export default LearningPath;
