import { useEffect, useId, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { Button, Icon, Textarea } from '@/components/ui';

/** 会被删除的内容，按出现顺序列出；没有任何一项时不需要确认。 */
function impactItems(impact, t) {
  if (!impact) return [];
  return [
    impact.figures > 0 && t('AgentChat.retry.figures', { count: impact.figures }),
    impact.answered > 0 && t('AgentChat.retry.answered', { count: impact.answered }),
    impact.asides > 0 && t('AgentChat.retry.asides', { count: impact.asides }),
    impact.quizzes > 0 && t('AgentChat.retry.quizzes', { count: impact.quizzes }),
    impact.review && t('AgentChat.retry.review'),
  ].filter(Boolean);
}

/**
 * RetryableMessage：最后一轮的用户消息，带「重试」与「编辑」（ADR-008）。
 * 会删除图、作答、旁注、小测或复盘时先在原地确认；确认文字列出要删的内容。
 */
function RetryableMessage({ text, canRetry, canEdit, impact, onRetry }) {
  const { t } = useTranslation();
  const [stage, setStage] = useState('view');
  const [draft, setDraft] = useState(text);
  // 确认时要发出的文字；undefined 表示原样重试
  const [pendingText, setPendingText] = useState(undefined);
  const inputId = useId();
  const confirmRef = useRef(null);
  const items = impactItems(impact, t);

  // 生成中或已不是最后一轮时收起编辑与确认
  useEffect(() => {
    if (!canRetry) setStage('view');
  }, [canRetry]);

  useEffect(() => {
    if (stage === 'confirm') confirmRef.current?.focus();
  }, [stage]);

  const run = (value) => {
    if (items.length > 0) {
      setPendingText(value);
      setStage('confirm');
      return;
    }
    setStage('view');
    onRetry(value);
  };

  const confirm = () => {
    setStage('view');
    onRetry(pendingText);
  };

  const startEdit = () => {
    setDraft(text);
    setStage('edit');
  };

  const submitEdit = (event) => {
    event.preventDefault();
    const value = draft.trim();
    if (!value) return;
    run(value === text.trim() ? undefined : value);
  };

  if (stage === 'edit') {
    return (
      <form onSubmit={submitEdit} className="ml-auto w-full max-w-[85%] space-y-2">
        <label htmlFor={inputId} className="sr-only">{t('AgentChat.retry.editLabel')}</label>
        <Textarea
          id={inputId}
          rows={3}
          autoFocus
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setStage('view');
          }}
        />
        <div className="flex justify-end gap-2">
          <Button type="button" intent="ghost" size="sm" onClick={() => setStage('view')}>
            {t('AgentChat.retry.cancel')}
          </Button>
          <Button type="submit" intent="primary" size="sm" disabled={!draft.trim()}>
            {t('AgentChat.retry.send')}
          </Button>
        </div>
      </form>
    );
  }

  return (
    <div className="flex flex-col items-end gap-1.5">
      <p className="max-w-[85%] whitespace-pre-wrap rounded-lg rounded-br-xs bg-sage-50 px-4 py-2.5 text-body leading-relaxed text-ink-900 shadow-soft ring-1 ring-sage-300/25">
        {text}
      </p>

      {canRetry && stage === 'view' && (
        <div className="flex gap-1">
          {canEdit && (
            <Button type="button" intent="ghost" size="sm" onClick={startEdit}>
              <Icon name="Pencil" size={14} className="text-current" />
              {t('AgentChat.retry.edit')}
            </Button>
          )}
          <Button type="button" intent="ghost" size="sm" onClick={() => run(undefined)}>
            <Icon name="RefreshCw" size={14} className="text-current" />
            {t('AgentChat.retry.retry')}
          </Button>
        </div>
      )}

      {canRetry && stage === 'confirm' && (
        <div
          ref={confirmRef}
          tabIndex={-1}
          role="group"
          aria-label={t('AgentChat.retry.confirmTitle')}
          className="w-full max-w-[85%] rounded-md border border-state-alert/35 bg-state-alert/[0.06] px-3.5 py-3 outline-none"
        >
          <p className="text-small font-semibold text-ink-900">{t('AgentChat.retry.confirmTitle')}</p>
          <p className="mt-1 text-small leading-relaxed text-ink-700">
            {t('AgentChat.retry.confirmBody', { items: items.join(t('AgentChat.retry.separator')) })}
          </p>
          <div className="mt-2 flex justify-end gap-2">
            <Button type="button" intent="ghost" size="sm" onClick={() => setStage('view')}>
              {t('AgentChat.retry.cancel')}
            </Button>
            <Button type="button" intent="primary" size="sm" onClick={confirm}>
              {t('AgentChat.retry.confirm')}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

RetryableMessage.propTypes = {
  text: PropTypes.string.isRequired,
  canRetry: PropTypes.bool.isRequired,
  canEdit: PropTypes.bool.isRequired,
  impact: PropTypes.shape({
    figures: PropTypes.number,
    answered: PropTypes.number,
    asides: PropTypes.number,
    quizzes: PropTypes.number,
    review: PropTypes.bool,
  }),
  onRetry: PropTypes.func.isRequired,
};

export default RetryableMessage;
