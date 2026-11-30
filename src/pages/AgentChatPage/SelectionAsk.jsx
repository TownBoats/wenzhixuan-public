import { useEffect, useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { Icon, cn } from '@/components/ui';

/**
 * SelectionAsk：在讲解或题目里选中一段文字后，选区下方出现「问一问」。
 *
 * - 只认同一轮（`data-aside-turn`）里的选区；跨轮、输入框、按钮里的选区不出现
 * - 按钮放在选区下方，避开系统菜单（通常在上方）；放不下时放到上方
 * - 按下时不夺走选区，点击后清掉选区
 */

const MIN_CHARS = 2;
const BUTTON_WIDTH = 96;
const BUTTON_HEIGHT = 36;
const GAP = 8;

function readSelection(root) {
  const selection = window.getSelection?.();
  if (!root || !selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const node = range.commonAncestorContainer;
  const element = node.nodeType === 1 ? node : node.parentElement;
  if (!element || !root.contains(element)) return null;
  if (element.closest('input, textarea, button, [contenteditable="true"]')) return null;
  const host = element.closest('[data-aside-turn]');
  if (!host?.dataset.asideTurn) return null;
  const quote = selection.toString().replace(/\s+/g, ' ').trim();
  if ([...quote].length < MIN_CHARS) return null;
  const rect = range.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0)) return null;
  return { turnId: host.dataset.asideTurn, quote, rect: { top: rect.top, bottom: rect.bottom, left: rect.left, width: rect.width } };
}

function SelectionAsk({ rootRef, enabled, onAsk }) {
  const { t } = useTranslation();
  const [hit, setHit] = useState(null);

  useEffect(() => {
    if (!enabled) {
      setHit(null);
      return undefined;
    }
    let timer = null;
    const update = () => {
      clearTimeout(timer);
      timer = setTimeout(() => setHit(readSelection(rootRef.current)), 120);
    };
    // 右栏有自己的滚动容器，scroll 不冒泡：在捕获阶段统一监听
    document.addEventListener('selectionchange', update);
    document.addEventListener('scroll', update, { capture: true, passive: true });
    window.addEventListener('resize', update);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('selectionchange', update);
      document.removeEventListener('scroll', update, { capture: true });
      window.removeEventListener('resize', update);
    };
  }, [enabled, rootRef]);

  if (!hit) return null;

  const below = hit.rect.bottom + GAP;
  const top = below + BUTTON_HEIGHT > window.innerHeight - GAP ? Math.max(GAP, hit.rect.top - GAP - BUTTON_HEIGHT) : below;
  const left = Math.min(
    Math.max(GAP, hit.rect.left + hit.rect.width / 2 - BUTTON_WIDTH / 2),
    window.innerWidth - BUTTON_WIDTH - GAP,
  );

  return (
    <button
      type="button"
      style={{ top, left }}
      // 按下时不让选区消失
      onPointerDown={(event) => event.preventDefault()}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        onAsk({ turnId: hit.turnId, quote: hit.quote });
        window.getSelection?.()?.removeAllRanges();
        setHit(null);
      }}
      className={cn(
        'fixed z-40 inline-flex h-9 items-center gap-1.5 rounded-pill bg-ink-900 px-3.5 text-small font-medium text-white shadow-lift',
        'transition-colors duration-fast hover:bg-sage-900',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-500/40',
      )}
    >
      <Icon name="MessageCircleQuestion" size={14} className="text-current" />
      {t('AgentChat.aside.ask')}
    </button>
  );
}

SelectionAsk.propTypes = {
  /** 主滚动区：选区必须在它里面 */
  rootRef: PropTypes.object.isRequired,
  enabled: PropTypes.bool.isRequired,
  /** `({ turnId, quote }) => void` */
  onAsk: PropTypes.func.isRequired,
};

export default SelectionAsk;
