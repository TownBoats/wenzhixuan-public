import PropTypes from 'prop-types';
import { Icon, cn } from '@/components/ui';

/**
 * PathEntry：学习路径展开区与窄屏计划浮层里的功能入口（小测、复盘）。
 * 一行标题 + 一行说明；进行中时图标转动；需要提醒时加强调色。
 */
function PathEntry({ icon, title, detail, busy, highlight, onOpen, className }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        'flex w-full items-center gap-3 rounded-lg border px-4 py-3 text-left transition-colors duration-fast focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-500/40',
        highlight ? 'border-sage-300 bg-sage-50 hover:bg-sage-300/30' : 'border-paper-200 bg-white hover:bg-paper-100',
        className,
      )}
    >
      <Icon
        name={busy ? 'LoaderCircle' : icon}
        size={16}
        className={cn('text-sage-700', busy && 'animate-spin motion-reduce:animate-none')}
      />
      <span className="min-w-0 flex-1">
        <span className="block text-body font-medium text-ink-900">{title}</span>
        <span className="block break-words text-small text-ink-500">{detail}</span>
      </span>
      <Icon name="ChevronRight" size={16} className="text-ink-500" />
    </button>
  );
}

PathEntry.propTypes = {
  icon: PropTypes.string.isRequired,
  title: PropTypes.string.isRequired,
  detail: PropTypes.string.isRequired,
  busy: PropTypes.bool,
  highlight: PropTypes.bool,
  onOpen: PropTypes.func.isRequired,
  className: PropTypes.string,
};

export default PathEntry;
