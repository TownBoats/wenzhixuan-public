/**
 * 教学指令的唯一读取入口（Vite `?raw`）。
 *
 * Node 无法直接导入 `.md`，因此把读取方式隔离在本文件，
 * `modes.js` 保持为纯函数。测试导入 `modes.js`，不经过这里。
 */
import normalMd from './skills/normal.md?raw';
import baseMd from './skills/teaching-base.md?raw';
import socraticMd from './skills/socratic.md?raw';
import directMd from './skills/direct.md?raw';
import asideMd from './skills/aside.md?raw';
import quizMd from './skills/quiz.md?raw';
import reviewMd from './skills/review.md?raw';
import { composeTeaching, createModes, MODE_NORMAL, MODE_SOCRATIC, STYLE_DIRECT } from './modes.js';

/** 概念浮窗的讲解指令（旁路调用，不进主运行）。 */
export const ASIDE_PROMPT = asideMd.trim();

/** 小测出题指令（旁路结构化调用，不进主对话）。 */
export const QUIZ_PROMPT = quizMd.trim();

/** 复盘写作指令（旁路结构化调用，不进主对话）。 */
export const REVIEW_PROMPT = reviewMd.trim();

export const MODES = createModes({
  [MODE_NORMAL]: normalMd,
  [MODE_SOCRATIC]: composeTeaching(baseMd, socraticMd),
  [STYLE_DIRECT]: composeTeaching(baseMd, directMd),
});

export default MODES;
