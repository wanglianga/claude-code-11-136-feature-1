import { useMemo } from 'react';
import type { CodePoint } from '../engine/utf';
import { cpLabel, toCodePoints } from '../engine/utf';

interface Props {
  input: string;
  /** 当前码点位置（0..码点数），其左侧均视为已消费。 */
  pos: number;
}

export function InputStrip({ input, pos }: Props) {
  const points: CodePoint[] = useMemo(() => toCodePoints(input), [input]);
  return (
    <div className="input-strip-wrap">
      <div className="input-strip" aria-label="输入码点与边界">
        <div className={`cp-cell boundary-cell ${pos === 0 ? 'at-boundary' : ''}`}>
          <span className="boundary-line" />
          <span className="cp-index">0</span>
        </div>
        {points.map((p, i) => {
          const consumed = i < pos;
          const current = i === pos;
          return (
            <div key={i} className={`cp-cell ${consumed ? 'consumed' : ''} ${current ? 'current' : ''} ${p.lone ? 'lone' : ''}`}>
              <span className="cp-glyph">{p.lone ? '�' : cpLabel(p.cp)}</span>
              <span className="cp-meta">
                {p.lone ? '孤立代理' : `U+${p.cp.toString(16).toUpperCase().padStart(4, '0')}`}
                {p.utf16End - p.utf16Start === 2 ? ' · UTF16×2' : ''}
              </span>
              <span className={`boundary-line ${i + 1 === pos ? 'at-boundary' : ''}`} />
              <span className="cp-index">{i + 1}</span>
            </div>
          );
        })}
      </div>
      {points.some((p) => p.lone) && (
        <p className="warn-text">输入含孤立代理项：它不是 Unicode 标量，任何字符边（含点号）都不会接受它。</p>
      )}
      <p className="hint-text">
        共 {points.length} 个码点 / {input.length} 个 UTF-16 码元；匹配按码点推进，边界下标为码点位置。
      </p>
    </div>
  );
}
