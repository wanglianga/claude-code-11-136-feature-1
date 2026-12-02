import { useMemo } from 'react';
import type { AstNode, Span } from '../engine/types';
import { layoutAst } from './astLayout';

interface Props {
  ast: AstNode;
  /** 当前事件关联的源码区间，联动高亮命中节点。 */
  activeSpan: Span | null;
  onHoverSpan: (span: Span | null) => void;
}

const spanEqual = (a: Span | null, b: Span | null) =>
  !!a && !!b && a.start === b.start && a.end === b.end;

export function AstTree({ ast, activeSpan, onHoverSpan }: Props) {
  const layout = useMemo(() => layoutAst(ast), [ast]);
  return (
    <div className="svg-scroll">
      <svg width={layout.width + 24} height={layout.height + 16} role="img" aria-label="抽象语法树">
        {layout.links.map((l, i) => {
          const a = layout.nodes.find((n) => n.key === l.from)!;
          const b = layout.nodes.find((n) => n.key === l.to)!;
          return (
            <line
              key={`link-${i}`}
              x1={a.x + 46}
              y1={a.y + 26}
              x2={b.x + 46}
              y2={b.y + 4}
              className="edge"
            />
          );
        })}
        {layout.nodes.map((n) => {
          const active = spanEqual(n.node.span, activeSpan);
          return (
            <g
              key={`node-${n.key}`}
              transform={`translate(${n.x}, ${n.y})`}
              className={`ast-node ${active ? 'is-active' : ''}`}
              onMouseEnter={() => onHoverSpan(n.node.span)}
              onMouseLeave={() => onHoverSpan(null)}
            >
              <rect width={92} height={30} rx={7} />
              <text x={46} y={19} textAnchor="middle">
                {n.label.length > 9 ? n.label.slice(0, 8) + '…' : n.label}
              </text>
              <title>{n.label}</title>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
