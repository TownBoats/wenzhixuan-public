import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { Icon, cn } from '@/components/ui';
import PlanAdjustForm from './PlanAdjustForm';

/** PlanDetails：窄屏浮层里的学习计划全部内容与调整入口。 */

const STATUS_META = {
  unknown: { icon: 'Circle', className: 'text-ink-300' },
  gap: { icon: 'CircleAlert', className: 'text-sun-700' },
  claimed: { icon: 'CircleDashed', className: 'text-sage-500' },
  verified: { icon: 'CircleCheck', className: 'text-sage-700' },
};

function ConceptRow({ concept, names, isCurrent, onAsk }) {
  const { t } = useTranslation();
  const meta = STATUS_META[concept.status] ?? STATUS_META.unknown;
  const status = t(`AgentChat.plan.status.${concept.status}`);
  return (
    <li className={cn('rounded-sm px-2 py-1.5', isCurrent && 'bg-sage-50')} aria-current={isCurrent ? 'step' : undefined}>
      <div className="flex items-start gap-2">
        <Icon name={meta.icon} size={14} className={cn('mt-0.5 shrink-0', meta.className)} />
        {onAsk ? (
          <button
            type="button"
            onClick={() => onAsk(concept.id)}
            aria-label={t('AgentChat.panel.nodeAsk', { name: concept.name, status })}
            className="min-h-6 min-w-0 flex-1 break-words text-left text-small text-ink-900 decoration-sage-300 decoration-dotted underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-500/30"
          >
            {concept.name}
          </button>
        ) : (
          <span className="min-w-0 flex-1 break-words text-small text-ink-900">{concept.name}</span>
        )}
        <span className="shrink-0 text-caption text-ink-500">{status}</span>
      </div>
      {concept.requires.length > 0 && (
        <p className="ml-6 mt-0.5 break-words text-caption text-ink-500">
          {t('AgentChat.plan.requires', { names: concept.requires.map((id) => names.get(id) ?? id).join('、') })}
        </p>
      )}
      {concept.evidence && (
        <p className="ml-6 mt-0.5 break-words text-caption text-ink-500">
          {t('AgentChat.plan.evidence', { text: concept.evidence })}
        </p>
      )}
    </li>
  );
}

ConceptRow.propTypes = {
  concept: PropTypes.object.isRequired,
  names: PropTypes.instanceOf(Map).isRequired,
  isCurrent: PropTypes.bool.isRequired,
  onAsk: PropTypes.func,
};

function PlanDetails({ plan, running, onRequestChange, onAskConcept, entries }) {
  const { t } = useTranslation();
  const names = new Map(plan.concepts.map((item) => [item.id, item.name]));

  return (
    <>
      <p className="break-words text-small font-semibold text-ink-900">{plan.goal}</p>
      {plan.nextStep && (
        <p className="mt-1 break-words text-caption text-ink-500">
          {t('AgentChat.plan.nextStep', { text: plan.nextStep })}
        </p>
      )}

      {plan.conventions.length > 0 && (
        <div className="mt-3">
          <h3 className="text-caption font-semibold text-ink-700">{t('AgentChat.plan.conventions')}</h3>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-small text-ink-700 marker:text-sage-300">
            {plan.conventions.map((item) => (
              <li key={item} className="break-words">{item}</li>
            ))}
          </ul>
        </div>
      )}

      <h3 className="mt-3 text-caption font-semibold text-ink-700">{t('AgentChat.plan.concepts')}</h3>
      <ul className="mt-1 space-y-0.5">
        {plan.concepts.map((concept) => (
          <ConceptRow
            key={concept.id}
            concept={concept}
            names={names}
            isCurrent={concept.id === plan.currentConceptId}
            onAsk={onAskConcept}
          />
        ))}
      </ul>
      {plan.concepts.some((item) => item.status === 'claimed') && (
        <p className="mt-1 px-2 text-caption text-ink-500">{t('AgentChat.plan.claimedHint')}</p>
      )}
      {entries && <div className="mt-3 space-y-2">{entries}</div>}

      <div className="mt-3 border-t border-paper-200/70 pt-3">
        <PlanAdjustForm running={running} onRequestChange={onRequestChange} />
      </div>
    </>
  );
}

PlanDetails.propTypes = {
  plan: PropTypes.object.isRequired,
  running: PropTypes.bool.isRequired,
  onRequestChange: PropTypes.func.isRequired,
  /** 点概念名打开概念浮窗；不传则只显示 */
  onAskConcept: PropTypes.func,
  /** 小测、复盘入口（页面渲染好的元素） */
  entries: PropTypes.node,
};

export default PlanDetails;
