import { useMemo } from 'react';
import type { ParseError, Span } from '../engine/types';

interface Props {
  value: string;
  onChange: (v: string) => void;
  error: ParseError | null;
  /** 图/AST 悬停或当前事件联动的源码区间。 */
  activeSpan: Span | null;
}

// textarea 与底层 pre 必须保持完全一致的排版，叠加高亮才能对齐。
const SHARED_TEXT_STYLE = {
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  fontSize: '15px',
  lineHeight: '22px',
  padding: '10px 12px',
  whiteSpace: 'pre-wrap' as const,
  wordBreak: 'break-all' as const,
  margin: 0,
  border: '1px solid transparent',
};

export function PatternEditor({ value, onChange, error, activeSpan }: Props) {
  const overlay = useMemo(() => {
    // 生成与原文等长的高亮片段：错误位置、联动区间。
    const marks: { start: number; end: number; cls: string }[] = [];
    if (activeSpan && activeSpan.end > activeSpan.start) {
      marks.push({ start: activeSpan.start, end: activeSpan.end, cls: 'hl-span' });
    }
    if (error) {
      const end = Math.min(value.length, error.pos + 1);
      marks.push({ start: error.pos, end: Math.max(end, error.pos + 1), cls: 'hl-error' });
    }
    marks.sort((a, b) => a.start - b.start);
    const parts: { text: string; cls: string | null }[] = [];
    let cur = 0;
    for (const m of marks) {
      if (m.start > cur) parts.push({ text: value.slice(cur, m.start), cls: null });
      parts.push({ text: value.slice(m.start, m.end) || ' ', cls: m.cls });
      cur = m.end;
    }
    if (cur < value.length) parts.push({ text: value.slice(cur), cls: null });
    return parts;
  }, [value, error, activeSpan]);

  return (
    <div>
      <div className="editor-wrap">
        <pre className="editor-overlay" style={SHARED_TEXT_STYLE} aria-hidden>
          {overlay.map((p, i) =>
            p.cls ? (
              <span key={i} className={p.cls}>
                {p.text}
              </span>
            ) : (
              <span key={i}>{p.text}</span>
            ),
          )}
          {'\n'}
        </pre>
        <textarea
          className="editor-textarea"
          style={SHARED_TEXT_STYLE}
          value={value}
          spellCheck={false}
          onChange={(e) => onChange(e.target.value)}
          aria-label="正则表达式编辑器"
          rows={2}
        />
      </div>
      {error && (
        <p className="error-text" role="alert">
          ✕ {error.message}（定位：第 {error.pos + 1} 个 UTF-16 字符处，错误码 {error.code}）
        </p>
      )}
    </div>
  );
}
