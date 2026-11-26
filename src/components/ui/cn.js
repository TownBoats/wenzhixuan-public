import { clsx } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

/**
 * tailwind-merge 不认识项目自定义的字号，会把 `text-caption` 当成文字颜色，
 * 与 `text-sage-700` 同用时丢掉字号。与 tailwind.config.js 的 fontSize 保持一致。
 */
const twMerge = extendTailwindMerge({
  // 字号不覆盖行高：样式表里 leading-* 本就排在字号之后
  override: { conflictingClassGroups: { 'font-size': [] } },
  extend: {
    classGroups: {
      'font-size': [{ text: ['display', 'h1', 'h2', 'body', 'small', 'caption'] }],
    },
  },
});

/**
 * className 合并工具：clsx 处理条件 + tailwind-merge 处理类名冲突。
 *
 * @example
 *   cn('p-4', condition && 'p-6')           // -> 'p-6'（后者覆盖前者）
 *   cn('text-ink-700', className)           // 合并外部 className
 */
export function cn(...inputs) {
  return twMerge(clsx(inputs));
}
