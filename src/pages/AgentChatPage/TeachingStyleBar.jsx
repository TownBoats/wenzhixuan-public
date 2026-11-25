import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { STYLE_DIRECT } from '../../agent/modes.js';
import { Button, Icon, cn } from '@/components/ui';

/**
 * TeachingStyleBar：输入框上方的教学方式切换与「继续」。
 *
 * 切换任何时候可用，只影响下一轮；「继续」由页面按会话状态决定是否显示。
 */
function TeachingStyleBar({
  direct,
  changePending,
  onChange,
  showContinue,
  continueDisabled,
  hasPending,
  onContinue,
}) {
  const { t } = useTranslation();
  const options = [
    { value: null, label: t('AgentChat.style.socratic'), selected: !direct },
    { value: STYLE_DIRECT, label: t('AgentChat.style.direct'), selected: direct },
  ];

  return (
    <div className="mb-2 flex min-h-8 items-center gap-2">
      <div
        role="group"
        aria-label={t('AgentChat.style.label')}
        className="flex shrink-0 rounded-sm bg-paper-100 p-0.5"
      >
        {options.map(({ value, label, selected }) => (
          <button
            key={label}
            type="button"
            aria-pressed={selected}
            onClick={() => onChange(value)}
            className={cn(
              'h-7 whitespace-nowrap rounded-xs px-2.5 text-small transition-colors duration-fast',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-500/40',
              selected ? 'bg-white font-medium text-ink-900 shadow-soft' : 'text-ink-500 hover:text-ink-700',
            )}
          >
            {label}
          </button>
        ))}
      </div>
      <span role="status" className="min-w-0 flex-1 truncate text-caption text-ink-500">
        {changePending ? t('AgentChat.style.nextTurn') : ''}
      </span>
      {showContinue && (
        <Button
          intent="secondary"
          size="sm"
          className="shrink-0 whitespace-nowrap"
          onClick={onContinue}
          disabled={continueDisabled}
          title={hasPending ? t('AgentChat.style.continueHint') : undefined}
        >
          <Icon name="ArrowRight" size={14} className="text-current" />
          {t('AgentChat.style.continue')}
        </Button>
      )}
    </div>
  );
}

TeachingStyleBar.propTypes = {
  direct: PropTypes.bool.isRequired,
  changePending: PropTypes.bool.isRequired,
  onChange: PropTypes.func.isRequired,
  showContinue: PropTypes.bool.isRequired,
  continueDisabled: PropTypes.bool.isRequired,
  hasPending: PropTypes.bool.isRequired,
  onContinue: PropTypes.func.isRequired,
};

export default TeachingStyleBar;
