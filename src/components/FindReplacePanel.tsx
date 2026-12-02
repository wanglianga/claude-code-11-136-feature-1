import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  buildReplacement,
  compileFindPattern,
  evalTemplate,
  findAll,
  toCodePoints,
} from '../engine/index';
import { DEFAULT_FIND_BUDGET, type FindBudget, type FindResult, type MatchHit } from '../engine/types';
import { FindStrategyMetrics } from './FindStrategyMetrics';

export interface FindExample {
  name: string;
  pattern: string;
  source: string;
  template: string;
}

/** 面板内一键载入的题目示例 / 教学长前缀。 */
export const FIND_EXAMPLES: FindExample[] = [
  {
    name: '题目用例 ((a)|ab)+c / aabc',
    pattern: '((a)|ab)+c',
    source: 'aabc',
    template: '【$1】【$2】',
  },
  {
    name: '零长边界 () 对 🚲x',
    pattern: '()',
    source: '🚲x',
    template: '_',
  },
  {
    name: '多层捕获长前缀 (((a|aa)))+b',
    pattern: '(((a|aa)))+b',
    source: 'aaaaaaaaab',
    template: '$1-$2-$3',
  },
  {
    name: '转义美元 $$ 与组内 $',
    pattern: '(..)',
    source: '$1',
    template: '$$=$1',
  },
  {
    name: '逐项排除 (a|aa) / aaaa',
    pattern: '(a|aa)',
    source: 'aaaa',
    template: '[$1]',
  },
];

interface Props {
  pattern: string;
  source: string;
  template: string;
  onTemplateChange: (v: string) => void;
  maxExpansions: number;
  onMaxExpansionsChange: (v: number) => void;
  excluded: number[];
  onExcludedChange: (ords: number[]) => void;
  onApply: (nextSource: string, info: { replaced: number; excluded: number }) => void;
  onLoadExample: (ex: FindExample) => void;
}

export function FindReplacePanel(props: Props) {
  const {
    pattern,
    source,
    template,
    onTemplateChange,
    maxExpansions,
    onMaxExpansionsChange,
    excluded,
    onExcludedChange,
    onApply,
    onLoadExample,
  } = props;

  const [selectedOrdinal, setSelectedOrdinal] = useState<number | null>(null);
  const [selectedGroup, setSelectedGroup] = useState<number | null>(null);
  const templateRef = useRef<HTMLInputElement>(null);

  // 编译 + 查找只依赖表达式/源文/预算；模板不参与命中计算。
  const fpOutcome = useMemo(() => compileFindPattern(pattern), [pattern]);
  const fp = fpOutcome.ok ? fpOutcome.pattern : null;

  const findBudget: FindBudget = useMemo(
    () => ({
      maxExpansions: Math.max(1, Math.floor(maxExpansions) || 1),
      maxMatches: DEFAULT_FIND_BUDGET.maxMatches,
    }),
    [maxExpansions],
  );

  const result: FindResult | null = useMemo(
    () => (fp ? findAll(source, fp, findBudget) : null),
    [fp, source, findBudget],
  );

  const templateEval = useMemo(() => evalTemplate(template, fp?.groupCount ?? 0), [template, fp]);
  const excludedSet = useMemo(() => new Set(excluded), [excluded]);
  const replacement = useMemo(
    () => (result ? buildReplacement(source, result, templateEval, excludedSet) : null),
    [source, result, templateEval, excludedSet],
  );

  // 表达式/源文/预算变化即产生新扫描：清空选择与排除（首次挂载保留持久化恢复的排除序号）。
  const scanKey = useMemo(
    () => JSON.stringify([pattern, source, findBudget.maxExpansions]),
    [pattern, source, findBudget.maxExpansions],
  );
  const firstScanRef = useRef(true);
  useEffect(() => {
    if (firstScanRef.current) {
      firstScanRef.current = false;
      return;
    }
    setSelectedOrdinal(null);
    setSelectedGroup(null);
    onExcludedChange([]);
    // 仅以扫描签名为触发条件；onExcludedChange 为 App 的稳定 setter。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanKey]);

  const canApply = !!fp && !!result && result.complete && templateEval.ok && !!replacement;
  const disabledReason = !fp
    ? '当前表达式不能用于查找替换（见上方拒绝原因）'
    : !templateEval.ok
      ? '替换模板存在未知编号或非法 $ 写法'
      : result && !result.complete
        ? '命中清单预算中断、尚未查完，不能作为完整替换提交'
        : '';

  const toggleExclude = (ordinal: number) => {
    if (excludedSet.has(ordinal)) {
      onExcludedChange(excluded.filter((o) => o !== ordinal));
    } else {
      onExcludedChange([...excluded, ordinal].sort((a, b) => a - b));
    }
  };

  const insertTemplateToken = (token: string) => {
    const el = templateRef.current;
    if (!el) {
      onTemplateChange(template + token);
      return;
    }
    const start = el.selectionStart ?? template.length;
    const end = el.selectionEnd ?? template.length;
    const next = template.slice(0, start) + token + template.slice(end);
    onTemplateChange(next);
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + token.length;
      el.setSelectionRange(pos, pos);
    });
  };

  const handleApply = () => {
    if (!canApply || !replacement) return;
    // 始终应用当前渲染周期内由最新表达式/源文重建的预览文本，绝不使用缓存旧预览。
    onApply(replacement.text, { replaced: replacement.replacedCount, excluded: replacement.excludedCount });
  };

  return (
    <section className="panel find-panel" aria-label="查找与替换实验台">
      <div className="find-heading">
        <h2>查找与替换：带编号捕获的有序首路径</h2>
        <p className="hint-text">
          括号按左括号出现次序编号；从最小可行起点搜索，同起点按<strong>左支优先、量词先多取再回退</strong>
          取第一条成功路径。组值与命中、替换共用同一条胜利路径，退回分支的捕获不会残留。
        </p>
      </div>

      <div className="preset-row find-example-row">
        {FIND_EXAMPLES.map((ex) => (
          <button key={ex.name} type="button" className="chip" onClick={() => onLoadExample(ex)}>
            {ex.name}
          </button>
        ))}
      </div>

      {!fp && fpOutcome && !fpOutcome.ok && (
        <div className="find-pattern-error error-text" role="alert">
          ✕ 查找替换不可用（定位第 {fpOutcome.error.pos + 1} 个 UTF-16 字符
          {fpOutcome.error.end ? `–${fpOutcome.error.end + 1}` : ''}，错误码 {fpOutcome.error.code}）：
          <div>{fpOutcome.error.message}</div>
        </div>
      )}

      {fp && (
        <div className="group-legend">
          <span className="group-legend-title">编号捕获组（{fp.groupCount} 个，按左括号次序）：</span>
          {fp.groups.length === 0 && <span className="hint-text">本表达式没有括号，模板只有 $0 / $$ 可用。</span>}
          {fp.groups.map((g) => (
            <code key={g.index} className="group-chip" title={`左括号 UTF-16 位置 ${g.openPos}，右括号 ${g.closePos}`}>
              #{g.index} <span className="group-src-range">[{g.openPos}, {g.closePos + 1})</span>
            </code>
          ))}
        </div>
      )}

      <div className="find-controls">
        <label className="template-field">
          <span>替换模板（仅 <code>$0</code>、已有编号 <code>$n</code>、<code>$$</code>）</span>
          <input
            ref={templateRef}
            className="template-input"
            value={template}
            spellCheck={false}
            onChange={(e) => onTemplateChange(e.target.value)}
            aria-label="替换模板"
            placeholder="例如 $1-$2 或 $$"
          />
        </label>
        <label className="budget-field">
          <span>查找展开预算</span>
          <input
            type="number"
            min={1}
            value={maxExpansions}
            aria-label="查找展开预算"
            onChange={(e) => onMaxExpansionsChange(Math.max(1, Number(e.target.value) || 1))}
          />
        </label>
        <div className="template-quick" aria-label="模板插入">
          <button type="button" className="chip tiny" onClick={() => insertTemplateToken('$0')}>$0 整段</button>
          {fp?.groups.map((g) => (
            <button key={g.index} type="button" className="chip tiny" onClick={() => insertTemplateToken(`$${g.index}`)}>
              ${g.index} 组{g.index}
            </button>
          ))}
          <button type="button" className="chip tiny" onClick={() => insertTemplateToken('$$')}>$$ 美元符</button>
        </div>
      </div>
      {templateEval.error && (
        <p className="error-text template-error" role="alert">
          ✕ 模板定位（第 {templateEval.error.pos + 1} 个字符）：{templateEval.error.message}
        </p>
      )}

      {result && (
        <div className={`find-status ${result.complete ? 'is-complete' : 'is-truncated'}`} role="status">
          {result.complete ? (
            <>
              <span>✓ 已完整扫完源文：<b>{result.hits.length}</b> 个命中</span>
              <span>累计 DFS 展开 <b>{result.totalExpansions}</b></span>
              <span>捕获向量复制 <b>{result.totalVectorCopies}</b> 次</span>
              <span>源文 {result.sourceLength} 码点</span>
            </>
          ) : (
            <span>⚠ {result.truncatedReason}</span>
          )}
        </div>
      )}

      <div className="find-grid">
        <div className="find-hits-col">
          <h3 className="find-col-title">命中与组原文范围（点击选中；“排除”逐项剔除）</h3>
          <div className="hit-list">
            {result && result.hits.length === 0 && (
              <p className="hint-text">当前表达式在源文中没有命中。可点上方示例载入题目用例。</p>
            )}
            {result?.hits.map((h) => (
              <HitCard
                key={h.ordinal}
                hit={h}
                excluded={excludedSet.has(h.ordinal)}
                selected={selectedOrdinal === h.ordinal}
                selectedGroup={selectedOrdinal === h.ordinal ? selectedGroup : null}
                onSelect={() => {
                  setSelectedOrdinal(h.ordinal);
                  setSelectedGroup(null);
                }}
                onSelectGroup={(g) => {
                  setSelectedOrdinal(h.ordinal);
                  setSelectedGroup(g);
                }}
                onToggleExclude={() => toggleExclude(h.ordinal)}
              />
            ))}
          </div>
        </div>

        <div className="find-preview-col">
          <h3 className="find-col-title">源文范围联动（选中命中/组高亮）</h3>
          <SourceRangeView
            source={source}
            result={result}
            selectedOrdinal={selectedOrdinal}
            selectedGroup={selectedGroup}
            onSelectHit={(ord) => {
              setSelectedOrdinal(ord);
              setSelectedGroup(null);
            }}
          />

          <h3 className="find-col-title preview-title">替换预览（确认前绝不修改源文）</h3>
          <div className="replace-preview" aria-label="替换预览">
            {replacement &&
              replacement.segments.map((seg, i) => (
                <span key={i} className={`rp-seg rp-${seg.kind}`} data-ordinal={seg.ordinal ?? null}>
                  {seg.text}
                </span>
              ))}
            {replacement && replacement.text.length === 0 && <span className="hint-text">（替换结果为空串）</span>}
          </div>
          <div className="preview-legend">
            <span><i className="rp-swatch rp-source" /> 保留源文</span>
            <span><i className="rp-swatch rp-replacement" /> 替换内容</span>
            <span><i className="rp-swatch rp-kept" /> 已排除保留</span>
          </div>

          <div className="apply-row">
            <button type="button" className="primary apply-btn" disabled={!canApply} onClick={handleApply}>
              确认替换并写回源文（{replacement?.replacedCount ?? 0} 处替换
              {excludedSet.size > 0 ? `，排除 ${excludedSet.size} 项` : ''}）
            </button>
            {!canApply && <p className="error-text apply-disabled-reason">🔒 {disabledReason}</p>}
            {canApply && (
              <p className="hint-text">
                预览随当前表达式与源文实时重建；点击后把结果写入左侧“输入文本”，随后可在整串实验中继续验证。
              </p>
            )}
          </div>
        </div>
      </div>

      <FindStrategyMetrics fp={fp} source={source} result={result} selectedOrdinal={selectedOrdinal} />
    </section>
  );
}

// ---------- 命中卡片 ----------

function HitCard({
  hit,
  excluded,
  selected,
  selectedGroup,
  onSelect,
  onSelectGroup,
  onToggleExclude,
}: {
  hit: MatchHit;
  excluded: boolean;
  selected: boolean;
  selectedGroup: number | null;
  onSelect: () => void;
  onSelectGroup: (g: number) => void;
  onToggleExclude: () => void;
}) {
  return (
    <div
      className={`hit-item ${selected ? 'selected' : ''} ${excluded ? 'excluded' : ''}`}
      data-ordinal={hit.ordinal}
      role="button"
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect();
        }
      }}
    >
      <div className="hit-head">
        <span className="hit-ord">#{hit.ordinal + 1}</span>
        <span className="hit-range mono">
          码点 [{hit.start},{hit.end}){hit.start === hit.end ? ' · 顶层零长' : ''}
        </span>
        <span className="hit-utf16 mono">UTF-16 [{hit.matchUtf16.start}, {hit.matchUtf16.end})</span>
        <button
          type="button"
          className={`exclude-btn ${excluded ? 'is-excluded' : ''}`}
          aria-pressed={excluded}
          onClick={(e) => {
            e.stopPropagation();
            onToggleExclude();
          }}
        >
          {excluded ? '↩ 恢复此项' : '✕ 排除此命中'}
        </button>
      </div>
      <div className="hit-text mono" title={hit.text}>
        {hit.text === '' ? <i className="zero-hit-label">∅ 零长命中（空串）</i> : hit.text}
      </div>
      <div className="group-rows">
        {hit.groupTexts.slice(1).map((gt, i) => {
          const g = i + 1;
          const stateCls = gt === null ? 'g-not-participated' : gt === '' ? 'g-empty' : 'g-filled';
          return (
            <button
              key={g}
              type="button"
              className={`group-row ${stateCls} ${selectedGroup === g ? 'group-selected' : ''}`}
              data-group={g}
              onClick={(e) => {
                e.stopPropagation();
                onSelectGroup(g);
              }}
              title={
                gt === null
                  ? `组 ${g} 未参与本次胜利路径（重复末次轮未经过该组/被清空）`
                  : gt === ''
                    ? `组 ${g} 参与但捕获空串`
                    : `组 ${g} 捕获：${gt}`
              }
            >
              <span className="group-tag mono">$${g}</span>
              <span className="group-value mono">
                {gt === null ? '未参与（null）' : gt === '' ? '空串捕获（""）' : gt}
              </span>
              <span className="group-range mono">
                {hit.groupUtf16[g]
                  ? `原文 UTF-16 [${hit.groupUtf16[g]!.start}, ${hit.groupUtf16[g]!.end})`
                  : '无原文范围'}
              </span>
            </button>
          );
        })}
        {hit.groupTexts.length <= 1 && <p className="hint-text group-none">该表达式无编号组。</p>}
      </div>
      <details className="chain-details">
        <summary>优先决策链（{hit.chain.length} 步）与搜索代价</summary>
        <ol className="chain-list">
          {hit.chain.map((s) => (
            <li key={s.seq} className={`chain-step chain-${s.kind}-${s.phase ?? s.kind}`}>
              <span className="chain-seq">{s.seq}</span>
              <span>{s.detail}</span>
            </li>
          ))}
        </ol>
        <div className="cost-line mono">
          展开 {hit.cost.expansions} · 起点尝试 {hit.cost.startPositionsTried} · 向量复制 {hit.cost.vectorCopies}
          （槽位 {hit.cost.slotsCopied}）· 写组 {hit.cost.slotWrites} · 清组 {hit.cost.slotClears}
        </div>
      </details>
    </div>
  );
}

// ---------- 源文范围视图 ----------

function SourceRangeView({
  source,
  result,
  selectedOrdinal,
  selectedGroup,
  onSelectHit,
}: {
  source: string;
  result: FindResult | null;
  selectedOrdinal: number | null;
  selectedGroup: number | null;
  onSelectHit: (ordinal: number) => void;
}) {
  const pts = useMemo(() => toCodePoints(source), [source]);
  const selected = result?.hits.find((h) => h.ordinal === selectedOrdinal) ?? null;

  const cpClass = useMemo(() => {
    const cls = new Array<string>(pts.length).fill('');
    for (const h of result?.hits ?? []) {
      for (let i = h.start; i < h.end; i++) if (!cls[i]) cls[i] = 'sv-hit';
    }
    if (selected) {
      for (let i = selected.start; i < selected.end; i++) cls[i] = 'sv-hit-sel';
      if (selectedGroup !== null) {
        const slot = selected.groups[selectedGroup];
        if (slot) for (let i = slot.start; i < slot.end; i++) cls[i] = 'sv-group';
      }
    }
    return cls;
  }, [pts, result, selected, selectedGroup]);

  const zeroAt = useMemo(() => {
    const map = new Map<number, MatchHit[]>();
    for (const h of result?.hits ?? []) {
      if (h.start !== h.end) continue;
      const arr = map.get(h.start) ?? [];
      arr.push(h);
      map.set(h.start, arr);
    }
    return map;
  }, [result]);

  const nodes: ReactNode[] = [];
  for (let p = 0; p <= pts.length; p++) {
    const zeros = zeroAt.get(p);
    if (zeros) {
      for (const h of zeros) {
        nodes.push(
          <button
            key={`zero-${h.ordinal}`}
            type="button"
            className={`sv-zero ${selectedOrdinal === h.ordinal ? 'sel' : ''}`}
            aria-label={`选择零长命中 ${h.ordinal + 1}（码点边界 ${p}）`}
            title={`零长命中 #${h.ordinal + 1} @码点边界 ${p}，替换不吞字符`}
            onClick={() => onSelectHit(h.ordinal)}
          >
            ⦙
          </button>,
        );
      }
    }
    if (p < pts.length) {
      const cp = pts[p];
      nodes.push(
        <span
          key={`cp-${p}`}
          className={`sv-cp ${cpClass[p]}`}
          title={`码点 ${p}：U+${cp.cp.toString(16).toUpperCase().padStart(4, '0')}${cp.lone ? '（孤立代理）' : ''}`}
          onClick={() => {
            const h = result?.hits.find((hh) => p >= hh.start && p < hh.end);
            if (h) onSelectHit(h.ordinal);
          }}
        >
          {source.slice(cp.utf16Start, cp.utf16End)}
        </span>,
      );
    }
  }

  return (
    <div className="source-view" aria-label="源文范围视图">
      {nodes.length > 0 ? nodes : <span className="hint-text">源文为空。</span>}
    </div>
  );
}
