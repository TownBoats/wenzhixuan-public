/**
 * 复盘的 HTML 副本（V5，纯函数）：单文件，离线可读，自用或分享。
 *
 * - 内容：标题、学习目标、总结、概念图（内联 SVG，程序绘制）、按概念的结论与步骤、误解转述、待检验点、相关的图
 * - 模型生成的图维持现有沙箱与 CSP：交互图（visualize）用 `sandbox="allow-scripts"` 的 srcdoc iframe，
 *   静态图（explain_card）用 `sandbox=""` 的 srcdoc iframe；都沿用应用里同一份 srcDoc 装配（含 CSP）
 * - 整页不加 CSP：srcdoc 会继承外层策略，加了会拦掉交互图的 CDN 脚本；整页只含转义后的文字与本文件的高度脚本
 * - 不含配置、端点、密钥、推理、候选答案、学习计划的证据原文；「附上原话」默认关
 */
import { buildExplainSrcDoc } from '../components/ExplainCard/srcDoc.js';
import { VIZ_MESSAGE_TAG, buildSrcDoc } from '../components/VisualizeCard/srcDoc.js';
import { conceptLevels } from './conceptGraph.js';

const STATUS_COLORS = {
  verified: { fill: '#6B8E8C', stroke: '#4F6D7A', text: '#FFFFFF' },
  gap: { fill: '#F8E7D3', stroke: '#E8A87C', text: '#1F2330' },
  claimed: { fill: '#FFFFFF', stroke: '#6B8E8C', text: '#1F2330' },
  unknown: { fill: '#FFFFFF', stroke: '#C9C3B8', text: '#6B7280' },
};

/** 文本转义（元素内容与属性值通用）。 */
export function escapeHtml(value) {
  return String(value ?? '')
    .split('​').join('')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 行内格式：转义后只还原 `代码` 与 **加粗**；公式保留原文。 */
function inline(value) {
  return escapeHtml(value)
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
}

const cut = (text, max) => ([...text].length > max ? `${[...text].slice(0, max - 1).join('')}…` : text);

/** 概念图：按前置分层，同层均分；连线从前置的底边指向依赖者的顶边。 */
export function buildConceptGraphSvg(concepts, { cardIds = new Set(), statusLabels = {}, label = '' } = {}) {
  const rows = conceptLevels(concepts);
  if (rows.length === 0) return '';
  const width = 720;
  const nodeWidth = 156;
  const nodeHeight = 34;
  const gap = 84;
  const top = 16;
  const positions = new Map();
  rows.forEach((row, level) => {
    row.forEach((concept, index) => {
      positions.set(concept.id, { x: ((index + 0.5) * width) / row.length, y: top + level * gap });
    });
  });
  const height = top * 2 + (rows.length - 1) * gap + nodeHeight;
  const edges = concepts.flatMap((concept) =>
    concept.requires
      .filter((ref) => positions.has(ref))
      .map((ref) => {
        const from = positions.get(ref);
        const to = positions.get(concept.id);
        const y1 = from.y + nodeHeight;
        const y2 = to.y;
        const mid = (y1 + y2) / 2;
        return `<path d="M${from.x},${y1} C${from.x},${mid} ${to.x},${mid} ${to.x},${y2 - 2}" fill="none" stroke="#C9C3B8" stroke-width="1.5" marker-end="url(#arrow)"/>`;
      }),
  );
  const nodes = concepts.map((concept) => {
    const { x, y } = positions.get(concept.id);
    const color = STATUS_COLORS[concept.status] ?? STATUS_COLORS.unknown;
    const dashed = cardIds.has(concept.id) ? '' : ' stroke-dasharray="4 3"';
    const name = `${concept.name}（${statusLabels[concept.status] ?? concept.status}）`;
    const shape = `<rect x="${x - nodeWidth / 2}" y="${y}" width="${nodeWidth}" height="${nodeHeight}" rx="17" fill="${color.fill}" stroke="${color.stroke}" stroke-width="1.5"${dashed}/>`;
    const text = `<text x="${x}" y="${y + nodeHeight / 2 + 5}" text-anchor="middle" font-size="13" fill="${color.text}">${escapeHtml(cut(concept.name, 11))}</text>`;
    const body = `<title>${escapeHtml(name)}</title>${shape}${text}`;
    return cardIds.has(concept.id) ? `<a href="#concept-${escapeHtml(concept.id)}">${body}</a>` : `<g>${body}</g>`;
  });
  return [
    `<svg class="graph" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(label)}" xmlns="http://www.w3.org/2000/svg">`,
    '<defs><marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L8,4 L0,8 z" fill="#C9C3B8"/></marker></defs>',
    ...edges,
    ...nodes,
    '</svg>',
  ].join('');
}

/** 一张图：交互图与静态图都放进沙箱 iframe（srcdoc 内含应用里同一份 CSP）。 */
function figureHtml(figure, labels) {
  const caption = escapeHtml(labels.figure(figure.number, figure.title));
  if (figure.kind === 'visualize' && figure.html) {
    return [
      '<figure class="figure">',
      `<figcaption>${caption}<span class="hint">${escapeHtml(labels.needsNetwork)}</span></figcaption>`,
      `<iframe class="viz" title="${escapeHtml(figure.title)}" sandbox="allow-scripts" srcdoc="${escapeHtml(buildSrcDoc(figure.html))}" style="height:360px"></iframe>`,
      '</figure>',
    ].join('');
  }
  if (figure.kind === 'explain_card' && figure.svg) {
    const box = figure.viewBox && figure.viewBox.width > 0 && figure.viewBox.height > 0 ? figure.viewBox : { width: 680, height: 340 };
    return [
      '<figure class="figure">',
      `<figcaption>${caption}</figcaption>`,
      `<iframe title="${escapeHtml(figure.title)}" sandbox="" srcdoc="${escapeHtml(buildExplainSrcDoc(figure.svg))}" style="aspect-ratio:${box.width} / ${box.height}"></iframe>`,
      '</figure>',
    ].join('');
  }
  return '';
}

function originalHtml(original, labels) {
  if (!original) return `<p class="original muted">${escapeHtml(labels.originalMissing)}</p>`;
  if (original.kind === 'message') return `<p class="original">${escapeHtml(labels.yourMessage)}${escapeHtml(original.text)}</p>`;
  const answer = original.skipped ? escapeHtml(labels.youSkipped) : `${escapeHtml(original.picked ? labels.youPicked : labels.youWrote)}${escapeHtml(original.answer)}`;
  return `<div class="original"><p class="muted">${escapeHtml(labels.questionWas(original.question))}</p><p>${answer}</p></div>`;
}

const STYLE = `
:root { color-scheme: light; }
* { box-sizing: border-box; }
body { margin: 0; background: #FBF8F3; color: #1F2330; font: 15px/1.7 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif; }
main { max-width: 760px; margin: 0 auto; padding: 32px 16px 48px; }
h1 { font-size: 26px; line-height: 1.3; margin: 4px 0 8px; }
h2 { font-size: 19px; margin: 0; display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 12px; align-items: baseline; }
h3 { font-size: 13px; color: #4B5160; margin: 14px 0 4px; }
p { margin: 4px 0; }
ol, ul { margin: 4px 0; padding-left: 22px; }
code { background: #F4EFE6; border-radius: 4px; padding: 0 4px; font-size: 0.92em; }
.eyebrow, .muted, .meta { color: #6B7280; font-size: 13px; }
.summary { background: #EEF2F1; border-radius: 12px; padding: 12px 16px; margin: 20px 0; }
.card { background: #FFFFFF; border: 1px solid #E9E2D2; border-radius: 12px; padding: 16px 18px; margin: 16px 0; scroll-margin-top: 16px; }
.status { font-size: 12px; font-weight: 400; color: #6B7280; }
.status.gap { color: #A8622E; }
.graph-box { background: #FFFFFF; border: 1px solid #E9E2D2; border-radius: 12px; padding: 12px; margin: 16px 0; }
.graph { width: 100%; height: auto; display: block; }
.misconception { background: rgba(248, 231, 211, 0.45); border-radius: 8px; padding: 8px 12px; margin: 6px 0; list-style: none; }
.misconceptions { padding-left: 0; }
.original { border-left: 2px solid #E9E2D2; padding-left: 10px; margin-top: 6px; font-size: 14px; }
.figure { margin: 12px 0; }
.figure figcaption { font-size: 13px; color: #4B5160; margin-bottom: 6px; }
.figure .hint { color: #6B7280; margin-left: 8px; }
.figure iframe { display: block; width: 100%; border: 1px solid #E9E2D2; border-radius: 8px; background: #FFFFFF; }
footer { color: #6B7280; font-size: 12px; margin-top: 32px; border-top: 1px solid #E9E2D2; padding-top: 12px; }
`.trim();

/** 交互图的高度回报：只认来自本页某个图 iframe、带约定标记的消息。 */
const HEIGHT_SCRIPT = `
(function () {
  var frames = Array.prototype.slice.call(document.querySelectorAll('iframe.viz'));
  window.addEventListener('message', function (event) {
    var data = event.data;
    if (!data || data.${VIZ_MESSAGE_TAG} !== 'height') return;
    for (var i = 0; i < frames.length; i += 1) {
      if (frames[i].contentWindow !== event.source) continue;
      var height = Math.min(2000, Math.max(80, Number(data.height) || 0));
      frames[i].style.height = height + 'px';
    }
  });
})();
`.trim();

/**
 * 生成复盘的 HTML 副本。
 *
 * @param {Object} params
 * @param {string} params.title 会话标题
 * @param {Object} params.review 复盘（`restoreReview` 的形状）
 * @param {Object|null} params.plan 当前计划（目标、概念、状态、前置）
 * @param {Map<string, { kind: string, number: number, title: string, html?: string, svg?: string, viewBox?: Object }>} params.figures
 * @param {(source: Object) => Object|null} [params.originalOf] 误解来源 → 原话；只在 `includeOriginals` 时使用
 * @param {boolean} [params.includeOriginals] 附上原话（默认否）
 * @param {string} [params.lang]
 * @param {Object} params.labels 界面文案（见 `reviewHtmlLabels`）
 * @returns {string}
 */
export function buildReviewHtml({ title, review, plan, figures = new Map(), originalOf, includeOriginals = false, lang = 'zh-CN', labels }) {
  const names = new Map((plan?.concepts ?? []).map((concept) => [concept.id, concept.name]));
  const statusOf = (id) => plan?.concepts.find((concept) => concept.id === id)?.status;
  const cardIds = new Set(review.concepts.map((concept) => concept.conceptId));
  const heading = title || labels.untitled;

  const cards = review.concepts.map((concept) => {
    const status = statusOf(concept.conceptId);
    const figureBlocks = concept.figures.map((ref) => figures.get(ref)).filter(Boolean).map((figure) => figureHtml(figure, labels)).join('');
    const misconceptions = concept.misconceptions
      .map((item) => {
        const originals = includeOriginals && typeof originalOf === 'function' ? item.sources.map((source) => originalHtml(originalOf(source), labels)).join('') : '';
        return `<li class="misconception"><p>${inline(item.text)}</p>${originals}</li>`;
      })
      .join('');
    return [
      `<article class="card" id="concept-${escapeHtml(concept.conceptId)}">`,
      `<h2><span>${escapeHtml(names.get(concept.conceptId) ?? labels.unknownConcept)}</span>${status ? `<span class="status ${status}">${escapeHtml(labels.status[status] ?? status)}</span>` : ''}</h2>`,
      `<p>${inline(concept.conclusion)}</p>`,
      concept.steps.length ? `<ol>${concept.steps.map((step) => `<li>${inline(step)}</li>`).join('')}</ol>` : '',
      figureBlocks ? `<h3>${escapeHtml(labels.figuresTitle)}</h3>${figureBlocks}` : '',
      misconceptions ? `<h3>${escapeHtml(labels.misconceptions)}</h3><ul class="misconceptions">${misconceptions}</ul>` : '',
      concept.openPoints.length ? `<h3>${escapeHtml(labels.openPoints)}</h3><ul>${concept.openPoints.map((item) => `<li>${inline(item)}</li>`).join('')}</ul>` : '',
      '</article>',
    ].join('');
  });

  const graph = plan?.concepts?.length
    ? `<section class="graph-box" aria-label="${escapeHtml(labels.graph)}"><p class="muted">${escapeHtml(labels.graph)}</p>${buildConceptGraphSvg(plan.concepts, { cardIds, statusLabels: labels.status, label: labels.graph })}</section>`
    : '';

  return [
    '<!doctype html>',
    `<html lang="${escapeHtml(lang)}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(`${heading} · ${labels.title}`)}</title>`,
    `<style>${STYLE}</style>`,
    '</head>',
    '<body>',
    '<main>',
    `<p class="eyebrow">${escapeHtml(labels.eyebrow)}</p>`,
    `<h1>${escapeHtml(heading)}</h1>`,
    plan?.goal ? `<p class="meta">${escapeHtml(labels.goal(plan.goal))}</p>` : '',
    labels.createdAt ? `<p class="meta">${escapeHtml(labels.createdAt)}</p>` : '',
    `<section class="summary"><p class="muted">${escapeHtml(labels.summary)}</p><p>${inline(review.summary)}</p></section>`,
    graph,
    ...cards,
    `<footer>${escapeHtml(includeOriginals ? labels.footerWithOriginals : labels.footer)}</footer>`,
    '</main>',
    `<script>${HEIGHT_SCRIPT}</script>`,
    '</body>',
    '</html>',
  ].join('\n');
}

/** 文件名：会话标题去掉文件系统不允许的字符。 */
export function reviewFileName(title, suffix = '复盘') {
  const visible = [...String(title ?? '')].map((char) => (char.charCodeAt(0) < 32 ? ' ' : char)).join('');
  const base = visible.replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  return `${base || 'wenzhixuan'}-${suffix}.html`;
}
