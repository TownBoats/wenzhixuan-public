import { useId, useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { Button, Textarea } from '@/components/ui';

const REQUEST_MAX_LENGTH = 500;

/** PlanAdjustForm：要求调整学习计划，窄屏浮层与宽屏路径共用。 */
function PlanAdjustForm({ running, onRequestChange }) {
  const { t } = useTranslation();
  const [request, setRequest] = useState('');
  const requestId = useId();

  const submit = (event) => {
    event.preventDefault();
    const text = request.trim();
    if (!text || running) return;
    setRequest('');
    onRequestChange(text);
  };

  return (
    <form onSubmit={submit}>
      <label htmlFor={requestId} className="text-caption font-semibold text-ink-700">
        {t('AgentChat.plan.adjustLabel')}
      </label>
      <Textarea
        id={requestId}
        rows={2}
        maxLength={REQUEST_MAX_LENGTH}
        value={request}
        onChange={(event) => setRequest(event.target.value)}
        placeholder={t('AgentChat.plan.adjustPlaceholder')}
        className="mt-1"
      />
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <span className="text-caption text-ink-500">
          {t(running ? 'AgentChat.plan.adjustRunning' : 'AgentChat.plan.adjustHint')}
        </span>
        <Button type="submit" intent="primary" size="sm" disabled={running || !request.trim()}>
          {t('AgentChat.plan.adjustSubmit')}
        </Button>
      </div>
    </form>
  );
}

PlanAdjustForm.propTypes = {
  running: PropTypes.bool.isRequired,
  onRequestChange: PropTypes.func.isRequired,
};

export default PlanAdjustForm;
