import { useLayoutEffect, useState } from 'react';

/** 元素的可视高度，随窗口与提示条变化更新。 */
export function useClientHeight(ref) {
  const [height, setHeight] = useState(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    const update = () => setHeight(element.clientHeight);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return height;
}
