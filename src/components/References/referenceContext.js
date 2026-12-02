import { createContext } from 'react';

/**
 * 引用目录与跳转命令；没有提供者时所有引用都按失效处理。
 * `askConcept(conceptId, source)` 打开概念浮窗；`concepts` 是当前计划里的概念（id → 名称）。
 * `askTerm(term, source)` 打开浮窗解释计划外的术语。
 */
export const ReferenceContext = createContext({
  references: new Map(),
  jump: null,
  askConcept: null,
  askTerm: null,
  concepts: new Map(),
});
