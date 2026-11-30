import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { Icon, cn } from '@/components/ui';
import { ASIDE_STATUS } from '../../utils/conversationState';

/** AsideChips：一轮末尾的旁注入口，点开重新查看或继续追问。 */
function AsideChips({ asides, titleOf, activeId, onOpen }) {
  const { t } = useTranslation();
  if (asides.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-caption text-ink-500">{t('AgentChat.aside.saved')}</span>
      {asides.map((aside) => {
        const unfinished = aside.status !== ASIDE_STATUS.COMPLETED && aside.status !== ASIDE_STATUS.STREAMING;
        return (
          <button
            key={aside.id}
            type="button"
            aria-pressed={aside.id === activeId}
            onClick={(event) => onOpen(aside.id, event.currentTarget)}
            className={cn(
              'inline-flex max-w-full items-center gap-1 rounded-pill border px-2.5 py-0.5 text-caption transition-colors duration-fast max-lg:min-h-8',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-500/30',
              aside.id === activeId
                ? 'border-sage-300 bg-sage-50 text-sage-900'
                : 'border-paper-200 bg-white text-ink-700 hover:border-sage-300 hover:text-sage-900',
            )}
          >
            <Icon
              name={aside.status === ASIDE_STATUS.STREAMING ? 'LoaderCircle' : 'MessageCircleQuestion'}
              size={12}
              className={cn('text-sage-700', aside.status === ASIDE_STATUS.STREAMING && 'animate-spin')}
            />
            <span className="max-w-[16rem] truncate">{titleOf(aside)}</span>
            {unfinished && <span className="text-sun-700">· {t('AgentChat.aside.unfinished')}</span>}
          </button>
        );
      })}
    </div>
  );
}

AsideChips.propTypes = {
  asides: PropTypes.arrayOf(PropTypes.object).isRequired,
  /** 旁注 → 显示名（概念名或片段） */
  titleOf: PropTypes.func.isRequired,
  activeId: PropTypes.string,
  onOpen: PropTypes.func.isRequired,
};

export default AsideChips;
