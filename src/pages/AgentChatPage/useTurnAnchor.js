import { useLayoutEffect, useRef, useState } from 'react';

const TOP_GAP = 16;
// 正文底部留白
const BOTTOM_PADDING = 32;

/**
 * 新一轮开始时把滚动容器定位到该轮开头；之后不再跟随，学生上翻不会被拉回。
 *
 * 新一轮内容很短，需要给它留出一屏高度才滚得到顶部。
 * 打开历史会话时没有正在生成的轮次，因此不会触发。
 */
export function useTurnAnchor({ scrollRef, turn, enabled, onAnchor }) {
  const seenRef = useRef(null);
  const [anchor, setAnchor] = useState(null);
  const turnId = turn?.id ?? null;
  const streaming = turn?.status === 'streaming';

  useLayoutEffect(() => {
    if (seenRef.current === turnId) return;
    seenRef.current = turnId;
    if (!enabled || !streaming || !scrollRef.current) return;
    // 输入区在同一滚动区内吸附在底部，也要扣除
    const footer = scrollRef.current.querySelector('footer')?.offsetHeight ?? 0;
    setAnchor({ id: turnId, minHeight: scrollRef.current.clientHeight - TOP_GAP - BOTTOM_PADDING - footer });
  }, [enabled, scrollRef, streaming, turnId]);

  useLayoutEffect(() => {
    const root = scrollRef.current;
    if (!anchor || !root) return;
    const element = [...root.querySelectorAll('[data-turn]')].find((item) => item.dataset.turn === anchor.id);
    if (!element) return;
    onAnchor();
    // 焦点随提交的题一起消失时，落到新一轮，不掉回页面顶端
    const focused = document.activeElement;
    if (!focused || focused === document.body || !focused.isConnected || !focused.offsetParent) {
      element.querySelector('[tabindex="-1"]')?.focus({ preventScroll: true });
    }
    root.scrollTop += element.getBoundingClientRect().top - root.getBoundingClientRect().top - TOP_GAP;
  }, [anchor, onAnchor, scrollRef]);

  return enabled ? anchor : null;
}
