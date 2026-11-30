import { useContext, useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { Icon, cn } from '@/components/ui';
import { ReferenceContext } from '../../components/References/referenceContext';
import PlanDetails from './PlanDetails';
import QuizEntry from './QuizEntry';
import ReviewEntry from './ReviewEntry';

/**
 * PlanBar：页头下的学习计划常驻行，点击展开浮层查看全部概念并提出调整。
 *
 * 没有计划时不显示；浮层覆盖正文，不推动布局。只展示投影并调用页面回调。
 */

function PlanBar({ plan, running, onRequestChange, quiz, review }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { askConcept } = useContext(ReferenceContext);
  const rootRef = useRef(null);
  const toggleRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const handleKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      toggleRef.current?.focus();
    };
    const handlePointerDown = (event) => {
      if (!rootRef.current?.contains(event.target)) setOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('pointerdown', handlePointerDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [open]);

  if (!plan) return null;

  const names = new Map(plan.concepts.map((item) => [item.id, item.name]));
  const verified = plan.concepts.filter((item) => item.status === 'verified').length;
  const currentName = names.get(plan.currentConceptId);

  const handleRequest = (text) => {
    setOpen(false);
    onRequestChange(text);
  };

  return (
    <div ref={rootRef} className="relative border-y border-paper-200/60 bg-paper-50">
      <button
        ref={toggleRef}
        type="button"
        aria-expanded={open}
        aria-controls="learning-plan-panel"
        aria-label={t('AgentChat.plan.toggle')}
        onClick={() => setOpen((value) => !value)}
        className="mx-auto flex w-full max-w-3xl items-center gap-2 px-4 py-1.5 text-left text-caption text-ink-700 transition-colors duration-fast hover:bg-paper-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sage-500/30 sm:px-6"
      >
        <Icon name="Map" size={14} className="shrink-0 text-sage-700" />
        <span className="hidden min-w-0 flex-1 truncate sm:block">{plan.goal}</span>
        {currentName && (
          <span className="min-w-0 flex-1 truncate font-medium text-ink-900 sm:max-w-[40%] sm:flex-none">
            {t('AgentChat.plan.current', { name: currentName })}
          </span>
        )}
        {!currentName && <span className="min-w-0 flex-1 truncate sm:hidden">{plan.goal}</span>}
        <span className="shrink-0 tabular-nums text-ink-500">
          {t('AgentChat.plan.progress', { done: verified, total: plan.concepts.length })}
        </span>
        <Icon
          name="ChevronDown"
          size={14}
          className={cn('shrink-0 text-ink-300 transition-transform duration-fast', open && 'rotate-180')}
        />
      </button>

      {open && (
        <section
          id="learning-plan-panel"
          aria-label={t('AgentChat.plan.title')}
          className="absolute inset-x-0 top-full z-30 mx-auto max-h-[70vh] w-full max-w-3xl overflow-y-auto border border-t-0 border-paper-200 bg-white px-4 py-3 shadow-lift scrollbar-custom sm:rounded-b-lg sm:px-6"
        >
          <PlanDetails
            plan={plan}
            running={running}
            onRequestChange={handleRequest}
            onAskConcept={
              askConcept
                ? (conceptId) => {
                    setOpen(false);
                    askConcept(conceptId, toggleRef.current);
                  }
                : undefined
            }
            entries={
              quiz || review ? (
                <>
                  {quiz && (
                    <QuizEntry
                      available={quiz.available}
                      generating={quiz.generating}
                      latest={quiz.latest}
                      onOpen={() => {
                        setOpen(false);
                        quiz.onOpen(toggleRef.current);
                      }}
                    />
                  )}
                  {review && (
                    <ReviewEntry
                      available={review.available}
                      allTaught={review.allTaught}
                      generating={review.generating}
                      review={review.review}
                      stale={review.stale}
                      onOpen={() => {
                        setOpen(false);
                        review.onOpen(toggleRef.current);
                      }}
                    />
                  )}
                </>
              ) : null
            }
          />
        </section>
      )}
    </div>
  );
}

PlanBar.propTypes = {
  plan: PropTypes.object,
  running: PropTypes.bool.isRequired,
  onRequestChange: PropTypes.func.isRequired,
  /** 小测入口：`{ available, generating, latest, onOpen(opener) }` */
  quiz: PropTypes.shape({
    available: PropTypes.bool.isRequired,
    generating: PropTypes.bool.isRequired,
    latest: PropTypes.object,
    onOpen: PropTypes.func.isRequired,
  }),
  /** 复盘入口：`{ available, allTaught, generating, review, stale, onOpen(opener) }` */
  review: PropTypes.shape({
    available: PropTypes.bool.isRequired,
    allTaught: PropTypes.bool.isRequired,
    generating: PropTypes.bool.isRequired,
    review: PropTypes.object,
    stale: PropTypes.bool.isRequired,
    onOpen: PropTypes.func.isRequired,
  }),
};

export default PlanBar;
