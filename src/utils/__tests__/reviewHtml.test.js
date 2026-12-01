/**
 * 复盘 HTML 副本（V5）：不含密钥与端点、沙箱与 CSP、转义、附上原话的开关、概念图、离线可读、文件名。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildConceptGraphSvg, buildReviewHtml, escapeHtml, reviewFileName } from '../reviewHtml.js';

const PLAN = {
  goal: '理解闭包 <b>目标</b>',
  conventions: ['用 JavaScript 举例'],
  concepts: [
    { id: 'scope', name: '作用域', status: 'verified', requires: [], evidence: '学生原话证据不该导出' },
    { id: 'closure', name: '闭包<script>alert(1)</script>', status: 'gap', requires: ['scope'] },
    { id: 'gc', name: '内存回收', status: 'unknown', requires: ['closure'] },
  ],
  currentConceptId: 'closure',
  nextStep: '',
};

const REVIEW = {
  createdAt: 1,
  afterTurnId: 't2',
  summary: '你学完了**作用域**，`closure` 还要再练。<img src=x onerror=alert(1)>',
  concepts: [
    { conceptId: 'scope', conclusion: '变量在声明处可见。', steps: ['内层读外层'], figures: ['fig-aaaaaa', 'fig-bbbbbb'], misconceptions: [], openPoints: [] },
    {
      conceptId: 'closure',
      conclusion: '闭包保留词法环境。',
      steps: [],
      figures: [],
      misconceptions: [{ text: '曾以为变量会被回收。', sources: [{ turnId: 't2', questionId: 'k1' }] }],
      openPoints: ['用自己的话说明'],
    },
  ],
};

const FIGURES = new Map([
  ['fig-aaaaaa', { kind: 'visualize', number: 1, title: '交互"图"', html: '<script src="https://cdn.jsdelivr.net/npm/x"></script><div>交互</div>' }],
  ['fig-bbbbbb', { kind: 'explain_card', number: 2, title: '静态图', svg: '<svg viewBox="0 0 10 5"><rect width="10" height="5"/></svg>', viewBox: { width: 10, height: 5 } }],
]);

const LABELS = {
  title: '复盘',
  eyebrow: '问知轩 · 复盘',
  untitled: '对话记录',
  goal: (goal) => `学习目标：${goal}`,
  createdAt: '生成于 11/30',
  summary: '总结',
  graph: '概念图',
  figuresTitle: '相关的图',
  figure: (number, title) => `图 ${number}：${title}`,
  needsNetwork: '交互图，需联网查看',
  misconceptions: '绊过的地方',
  openPoints: '仍待检验',
  unknownConcept: '已移出计划的概念',
  status: { verified: '已验证', claimed: '自称会', gap: '有缺口', unknown: '未学' },
  originalMissing: '原话已找不到',
  yourMessage: '你写的：',
  questionWas: (text) => `题目：${text}`,
  youSkipped: '你跳过了',
  youPicked: '你点选的：',
  youWrote: '你写的：',
  footer: '不含原话',
  footerWithOriginals: '附有原话',
};

const ORIGINAL = { kind: 'question', question: '外层返回后还能读吗', answer: '我以为会被回收掉', picked: false, skipped: false };
const build = (extra = {}) =>
  buildReviewHtml({ title: '闭包学习', review: REVIEW, plan: PLAN, figures: FIGURES, originalOf: () => ORIGINAL, labels: LABELS, ...extra });

/** 去掉 srcdoc 属性值，只看外层页面。 */
const outer = (html) => html.replace(/srcdoc="[^"]*"/g, 'srcdoc=""');

test('不含密钥、端点、配置、计划证据与原话（默认）；整页没有外部资源', () => {
  const html = build();
  for (const secret of ['apiKey', 'example.invalid', 'mock-key', 'Bearer', '学生原话证据不该导出', '我以为会被回收掉', 'reasoning']) {
    assert.ok(!html.includes(secret), secret);
  }
  const page = outer(html);
  assert.ok(!/<script[^>]*\ssrc=/.test(page), '外层页面不加载外部脚本');
  assert.ok(!/<link\b/.test(page), '外层页面不加载外部样式');
  // xmlns 是命名空间声明，不加载任何东西
  assert.ok(!/https?:\/\//.test(page.replace(/xmlns="[^"]*"/g, '')), '外层页面没有任何外部地址');
  assert.match(html, /<footer>不含原话<\/footer>/);
});

test('模型生成的图都在沙箱 iframe 里，srcdoc 带 CSP；静态图零脚本', () => {
  const html = build();
  const frames = [...html.matchAll(/<iframe([^>]*)>/g)].map((match) => match[1]);
  assert.equal(frames.length, 2);
  const viz = frames.find((attrs) => attrs.includes('class="viz"'));
  const svg = frames.find((attrs) => !attrs.includes('class="viz"'));
  assert.match(viz, /sandbox="allow-scripts"/);
  assert.ok(!/allow-same-origin/.test(viz));
  assert.match(viz, /Content-Security-Policy/);
  assert.match(svg, /sandbox=""/);
  assert.match(svg, /Content-Security-Policy/);
  assert.match(svg, /aspect-ratio:10 \/ 5/);
  // srcdoc 属性值里不能有未转义的引号，否则会跳出属性
  for (const attrs of frames) assert.ok(!/srcdoc="[^"]*<[^"]*"[^"]*"/.test(attrs.replace(/&quot;/g, '')), '属性未被截断');
  assert.match(html, /交互图，需联网查看/);
});

test('文字全部转义：概念名、总结里的标签不会成为元素；只还原行内代码与加粗', () => {
  const page = outer(build());
  assert.ok(!page.includes('<script>alert(1)</script>'));
  assert.ok(!page.includes('<img src=x'));
  assert.match(page, /闭包&lt;script&gt;/);
  assert.match(page, /<strong>作用域<\/strong>/);
  assert.match(page, /<code>closure<\/code>/);
  assert.match(page, /学习目标：理解闭包 &lt;b&gt;目标&lt;\/b&gt;/);
  assert.equal(escapeHtml('a"b\'c&'), 'a&quot;b&#39;c&amp;');
});

test('附上原话：勾选时出现当时的题目与回答，页脚提示；不勾选时没有', () => {
  const plain = build();
  const withOriginals = build({ includeOriginals: true });
  assert.notEqual(plain, withOriginals);
  assert.match(withOriginals, /题目：外层返回后还能读吗/);
  assert.match(withOriginals, /你写的：我以为会被回收掉/);
  assert.match(withOriginals, /<footer>附有原话<\/footer>/);
  assert.match(build({ includeOriginals: true, originalOf: () => null }), /原话已找不到/);
});

test('概念图：节点按前置分层、连线数与计划一致；只有有卡片的节点可跳转', () => {
  const svg = buildConceptGraphSvg(PLAN.concepts, { cardIds: new Set(['scope', 'closure']), statusLabels: LABELS.status, label: '概念图' });
  assert.equal((svg.match(/<rect /g) ?? []).length, 3);
  assert.equal((svg.match(/marker-end=/g) ?? []).length, 2);
  assert.equal((svg.match(/<a href="#concept-/g) ?? []).length, 2);
  assert.match(svg, /stroke-dasharray/, '没有卡片的节点虚线');
  assert.match(build(), /id="concept-scope"/);
  assert.equal(buildConceptGraphSvg([]), '');
});

test('文件名：用会话标题，去掉不允许的字符；没有标题时用默认名', () => {
  assert.equal(reviewFileName('闭包: 入门/练习?'), '闭包 入门 练习-复盘.html');
  assert.equal(reviewFileName('', 'Review'), 'wenzhixuan-Review.html');
  assert.equal(reviewFileName('a\u0001b'), 'a b-复盘.html');
});
