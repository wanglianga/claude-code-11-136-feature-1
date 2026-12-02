import { useMemo } from 'react';
import { compileFindPattern, findAll, replayChain, type FindPattern, type ReplayReport } from '../engine/findReplace';
import type { FindResult, MatchHit } from '../engine/types';

/**
 * 捕获实现的两种安排对照：
 *  A. 候选向量随 DFS 更新/回退——命中即可得组值，但多组分支要复制更多捕获项；
 *  B. 共享决策链先确定优先成功路径，再重放该路径填组——候选复制少，但每命中多跑一遍获胜路径。
 * 本实验台的查找引擎采用 A（不可变向量随候选栈项传递），并实现 B 的重放作为交叉校验，
 * 保证“最终组、命中、替换”来自同一条优先规则选出的路径。
 */

const TEACH_PATTERN = '(((a|aa)))+b';
const GROWTH_NS = [2, 4, 8, 16];

interface GrowthRow {
  n: number;
  sourceLen: number;
  hit: MatchHit;
  replay: ReplayReport;
}

export function FindStrategyMetrics({
  fp,
  source,
  result,
  selectedOrdinal,
}: {
  fp: FindPattern | null;
  source: string;
  result: FindResult | null;
  selectedOrdinal: number | null;
}) {
  const selectedHit: MatchHit | null = useMemo(() => {
    if (!result || result.hits.length === 0) return null;
    return result.hits.find((h) => h.ordinal === selectedOrdinal) ?? result.hits[0];
  }, [result, selectedOrdinal]);

  const selectedReplay: ReplayReport | null = useMemo(
    () => (fp && selectedHit ? replayChain(fp, source, selectedHit) : null),
    [fp, source, selectedHit],
  );

  // 长前缀多层例子的规模对照（固定模式，n 递增），同时跑策略 A 扫描与策略 B 重放。
  const growth = useMemo<GrowthRow[]>(() => {
    const c = compileFindPattern(TEACH_PATTERN);
    if (!c.ok) return [];
    const pattern = c.pattern;
    const rows: GrowthRow[] = [];
    for (const n of GROWTH_NS) {
      const teachSource = 'a'.repeat(n) + 'b';
      const r = findAll(teachSource, pattern, { maxExpansions: 500000, maxMatches: 100 });
      const hit = r.hits[0];
      if (!hit) continue;
      rows.push({ n, sourceLen: teachSource.length, hit, replay: replayChain(pattern, teachSource, hit) });
    }
    return rows;
  }, []);

  return (
    <section className="find-metrics explain-box" aria-label="捕获策略与代价度量">
      <h3>捕获如何随优先路径落地：两种安排的代价对照</h3>
      <p className="hint-text">
        题目要求的优先次序（最小起点升序 → 同起点左支优先 → 量词先多取再回退 → 第一条成功路径）
        在引擎中由显式栈 DFS 保证；捕获向量沿候选路径不可变传递，退回分支的向量随栈项丢弃，
        所以预览里的组值只可能来自最终胜利路径。下面的长前缀例子为
        <code> {TEACH_PATTERN} </code>（三层括号包住 <code>(a|aa)</code>，后接 <code>b</code>），
        输入为 n 个 a 加结尾 b。
      </p>

      {selectedHit && selectedReplay && (
        <div className="strategy-cards">
          <div className="strategy-card strategy-a">
            <h4>策略 A：候选向量随路径更新/回退（本引擎采用）</h4>
            <ul>
              <li>当前选中命中 <b>#{selectedHit.ordinal + 1}</b>（码点 [{selectedHit.start},{selectedHit.end})
                {selectedHit.start === selectedHit.end ? '，零长' : ''}）</li>
              <li>该次搜索 DFS 展开：<b>{selectedHit.cost.expansions}</b></li>
              <li>捕获向量复制次数：<b>{selectedHit.cost.vectorCopies}</b>（每次写组/清组复制整向量）</li>
              <li>累计复制捕获槽位：<b>{selectedHit.cost.slotsCopied}</b></li>
              <li>组写入 {selectedHit.cost.slotWrites} 次；重复体清组 {selectedHit.cost.slotClears} 槽次</li>
              <li>命中即直接得到全部组值，无需二次执行</li>
            </ul>
          </div>
          <div className="strategy-card strategy-b">
            <h4>策略 B：共享决策链 + 重放填组（已实现并交叉校验）</h4>
            <ul>
              <li>胜利决策链步数：<b>{selectedHit.cost.chainLength}</b>（alt 选择 + repeat 轮次/停止）</li>
              <li>重放访问 AST 节点：<b>{selectedReplay.nodeVisits}</b>；消费决策 {selectedReplay.decisionsConsumed}/{selectedReplay.chainSteps}</li>
              <li>重放不再做分支搜索，只按链确定性走一遍获胜路径</li>
              <li>两策略组值一致性：
                {selectedReplay.consistent ? (
                  <span className="verdict-badge match small">一致 ✓</span>
                ) : (
                  <span className="verdict-badge reject small">不一致 ✕ {selectedReplay.error ?? ''}</span>
                )}
              </li>
              <li>权衡：B 候选阶段不复制多组向量，但每个命中要再执行一次获胜路径</li>
            </ul>
          </div>
        </div>
      )}

      <table className="bench-table growth-table">
        <thead>
          <tr>
            <th>前缀 a 数 n</th>
            <th>源文码点</th>
            <th>A：向量复制次数</th>
            <th>A：累计复制槽位</th>
            <th>A：DFS 展开</th>
            <th>B：决策链步数</th>
            <th>B：重放 AST 节点</th>
            <th>两策略组值一致</th>
          </tr>
        </thead>
        <tbody>
          {growth.map((row) => (
            <tr key={row.n}>
              <td className="num">{row.n}</td>
              <td className="num">{row.sourceLen}</td>
              <td className="num strong-bt">{row.hit.cost.vectorCopies}</td>
              <td className="num">{row.hit.cost.slotsCopied}</td>
              <td className="num">{row.hit.cost.expansions}</td>
              <td className="num strong-nfa">{row.hit.cost.chainLength}</td>
              <td className="num">{row.replay.nodeVisits}</td>
              <td>
                {row.replay.consistent ? (
                  <span className="verdict-badge match small">一致 ✓</span>
                ) : (
                  <span className="verdict-badge reject small">不一致 ✕</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <p className="hint-text">
        读法：n 增大时，三层捕获在每个贪心轮次都要随向量复制与清空，A 的复制槽位与 B 的链长/重放工作量
        都随前缀线性增长；括号组数越多，A 每个候选复制的槽位越多，这正是题目要求观察的权衡。
        对 <code>((a)|ab)+c</code> 匹配 <code>aabc</code> 的特例，末轮回退到右支 <code>ab</code> 后，
        组 1 为末尾 <code>ab</code>、组 2 未参与（null），前一轮左支的 <code>a</code> 不会残留——
        主命中清单与替换预览始终按这同一条胜利路径渲染。
      </p>
    </section>
  );
}
