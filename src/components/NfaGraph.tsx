import { useMemo } from 'react';
import type { Nfa, Span } from '../engine/types';
import { layoutNfa } from './nfaLayout';

interface Props {
  nfa: Nfa;
  /** 当前事件后真实存活的候选状态。 */
  activeStates: number[];
  /** 当前事件直接涉及的状态（描边强调）。 */
  focusStates: number[];
  activeSpan: Span | null;
  onHoverSpan: (span: Span | null) => void;
}

export function NfaGraph({ nfa, activeStates, focusStates, activeSpan, onHoverSpan }: Props) {
  const layout = useMemo(() => layoutNfa(nfa), [nfa]);
  const activeSet = useMemo(() => new Set(activeStates), [activeStates]);
  const focusSet = useMemo(() => new Set(focusStates), [focusStates]);

  return (
    <div className="svg-scroll">
      <svg width={layout.width + 40} height={layout.height + 30} role="img" aria-label="Thompson NFA 图">
        <defs>
          <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" className="arrow-head" />
          </marker>
        </defs>
        {nfa.states.map((s) =>
          s.transitions.map((edge, i) => {
            const from = layout.positions.get(s.id)!;
            const to = layout.positions.get(edge.to)!;
            const backward = to.x < from.x;
            const sameLayer = to.x === from.x;
            const x1 = from.x + 18;
            const y1 = from.y + (sameLayer ? 12 : 0);
            const x2 = to.x - 18;
            const y2 = to.y + (sameLayer ? -12 : 0);
            const midX = (x1 + x2) / 2;
            const bend = backward || sameLayer ? 46 : 0;
            const d = `M ${x1} ${y1} Q ${midX} ${(y1 + y2) / 2 - bend} ${x2} ${y2}`;
            const highlighted = focusSet.has(s.id) && focusSet.has(edge.to);
            const cls = edge.guard === null ? 'edge eps' : 'edge char';
            return (
              <g key={`${s.id}-${i}`}>
                <path
                  d={d}
                  className={`${cls} ${highlighted ? 'is-focus' : ''}`}
                  markerEnd="url(#arrow)"
                  fill="none"
                />
                <text x={midX} y={(y1 + y2) / 2 - bend - 6} textAnchor="middle" className="edge-label">
                  {edge.guard === null ? 'ε' : edge.guard.label}
                </text>
              </g>
            );
          }),
        )}
        {nfa.states.map((s) => {
          const p = layout.positions.get(s.id)!;
          const isAccept = s.id === nfa.accept;
          const isStart = s.id === nfa.start;
          const stateCls = [
            'nfa-state',
            activeSet.has(s.id) ? 'is-active' : '',
            focusSet.has(s.id) ? 'is-focus' : '',
            activeSpan && s.origin.start === activeSpan.start && s.origin.end === activeSpan.end ? 'span-active' : '',
          ]
            .filter(Boolean)
            .join(' ');
          return (
            <g
              key={s.id}
              transform={`translate(${p.x}, ${p.y})`}
              className={stateCls}
              onMouseEnter={() => onHoverSpan(s.origin)}
              onMouseLeave={() => onHoverSpan(null)}
            >
              {isStart && <text x={-26} y={5} className="state-tag">起</text>}
              <circle r={18} />
              {isAccept && <circle r={13} className="accept-inner" />}
              <text y={5} textAnchor="middle" className="state-id">
                {s.id}
              </text>
              <title>{`状态 #${s.id}${isAccept ? '（接受态）' : ''}`}</title>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
