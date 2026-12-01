import { useLayoutEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useTranslation } from 'react-i18next';
import { cn } from '@/components/ui';
import { conceptLevels } from '../../utils/conceptGraph';

/**
 * ConceptGraph：复盘视图上方的概念图。按前置关系分层（没有前置的在最上），同层按计划顺序；
 * 连线从前置概念指向依赖它的概念。节点颜色沿用学习路径的状态色。
 *
 * - 节点是按钮：有复盘卡片的点击滚到卡片，没有的（没讲过）不可点
 * - 连线按节点实际位置测量绘制，随容器宽度换行与缩放重算
 */

const DOT_CLASS = {
  verified: 'border-sage-500 bg-sage-500',
  gap: 'border-sun-500 bg-sun-300',
  claimed: 'border-sage-500 bg-paper-50',
  unknown: 'border-ink-300 bg-paper-50',
};

function ConceptGraph({ concepts, cardIds, onSelect }) {
  const { t } = useTranslation();
  const boxRef = useRef(null);
  const [edges, setEdges] = useState([]);
  const rows = conceptLevels(concepts);

  // 连线：测量节点位置后画三次贝塞尔曲线（前置的底边中点 → 依赖者的顶边中点）
  const signature = concepts.map((concept) => `${concept.id}:${concept.requires.join(',')}`).join('|');
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return undefined;
    const measure = () => {
      const origin = box.getBoundingClientRect();
      const rect = (id) => box.querySelector(`[data-graph-node="${CSS.escape(id)}"]`)?.getBoundingClientRect();
      const next = [];
      for (const concept of concepts) {
        const to = rect(concept.id);
        for (const ref of concept.requires) {
          const from = rect(ref);
          if (!from || !to) continue;
          const x1 = from.left + from.width / 2 - origin.left;
          const y1 = from.bottom - origin.top;
          const x2 = to.left + to.width / 2 - origin.left;
          const y2 = to.top - origin.top;
          const mid = (y1 + y2) / 2;
          next.push({ key: `${ref}>${concept.id}`, d: `M${x1},${y1} C${x1},${mid} ${x2},${mid} ${x2},${y2}` });
        }
      }
      setEdges(next);
    };
    measure();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    observer?.observe(box);
    return () => observer?.disconnect();
    // 只随概念与前置关系变化重算；尺寸变化交给 ResizeObserver
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  return (
    <figure aria-labelledby="concept-graph-title" className="rounded-lg border border-paper-200 bg-white px-3 py-4 sm:px-4">
      <figcaption id="concept-graph-title" className="mb-3 text-caption font-semibold text-ink-700">
        {t('AgentChat.review.graph')}
      </figcaption>
      <div ref={boxRef} className="relative space-y-6">
        <svg aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full overflow-visible">
          <defs>
            <marker id="concept-graph-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M0,0 L8,4 L0,8 z" className="fill-ink-300" />
            </marker>
          </defs>
          {edges.map((edge) => (
            <path key={edge.key} d={edge.d} fill="none" strokeWidth="1.5" className="stroke-ink-300" markerEnd="url(#concept-graph-arrow)" />
          ))}
        </svg>
        {rows.map((row, index) => (
          <ul key={index} className="relative flex flex-wrap justify-center gap-x-3 gap-y-2">
            {row.map((concept) => {
              const hasCard = cardIds.has(concept.id);
              const status = t(`AgentChat.plan.status.${concept.status}`);
              const requires = concept.requires
                .map((ref) => concepts.find((item) => item.id === ref)?.name)
                .filter(Boolean)
                .join('、');
              return (
                <li key={concept.id}>
                  <button
                    type="button"
                    data-graph-node={concept.id}
                    disabled={!hasCard}
                    onClick={() => onSelect(concept.id)}
                    aria-label={t(hasCard ? 'AgentChat.review.nodeLabel' : 'AgentChat.review.nodeLabelNoCard', {
                      name: concept.name,
                      status,
                      requires: requires || t('AgentChat.review.noRequires'),
                    })}
                    className={cn(
                      'flex max-w-[13rem] items-center gap-1.5 rounded-pill border bg-white px-3 py-1.5 text-left text-small transition-colors duration-fast',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage-500/40',
                      hasCard ? 'border-paper-200 text-ink-900 hover:border-sage-300 hover:bg-sage-50' : 'cursor-default border-dashed border-paper-200 text-ink-500',
                    )}
                  >
                    <span aria-hidden="true" className={cn('h-2.5 w-2.5 shrink-0 rounded-full border-2', DOT_CLASS[concept.status] ?? DOT_CLASS.unknown)} />
                    <span className="min-w-0 truncate">{concept.name}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        ))}
      </div>
    </figure>
  );
}

ConceptGraph.propTypes = {
  /** 计划里的概念（按计划顺序）：`{ id, name, status, requires }` */
  concepts: PropTypes.arrayOf(
    PropTypes.shape({
      id: PropTypes.string.isRequired,
      name: PropTypes.string.isRequired,
      status: PropTypes.string.isRequired,
      requires: PropTypes.arrayOf(PropTypes.string).isRequired,
    }),
  ).isRequired,
  /** 有复盘卡片的概念 id */
  cardIds: PropTypes.instanceOf(Set).isRequired,
  onSelect: PropTypes.func.isRequired,
};

export default ConceptGraph;
