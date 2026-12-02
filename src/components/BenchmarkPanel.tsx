import { useMemo, useState } from 'react';
import { compile, runMatch } from '../engine/index';

interface Row {
  n: number;
  btExp: number;
  nfaExp: number;
  btPeak: number;
  nfaPeak: number;
  btVerdict: string;
  nfaVerdict: string;
}

const MAX_N = 10;

export function BenchmarkPanel() {
  const [logScale, setLogScale] = useState(true);
  const rows: Row[] = useMemo(() => {
    const c = compile('(a|aa)*b');
    if (!c.ok || !c.compiled) return [];
    const out: Row[] = [];
    for (let n = 0; n <= MAX_N; n++) {
      const input = 'a'.repeat(n);
      // 基准需要完整跑到底，给足预算。
      const budget = { maxEvents: 200000, maxExpansions: 200000 };
      const bt = runMatch(c.compiled, input, 'backtrack', budget);
      const nfa = runMatch(c.compiled, input, 'nfa', budget);
      out.push({
        n,
        btExp: bt.expansions,
        nfaExp: nfa.expansions,
        btPeak: bt.peakConfigs,
        nfaPeak: nfa.peakConfigs,
        btVerdict: bt.verdict,
        nfaVerdict: nfa.verdict,
      });
    }
    return out;
  }, []);

  const W = 640;
  const H = 260;
  const PAD = 46;
  const maxVal = Math.max(...rows.map((r) => Math.max(r.btExp, r.nfaExp)), 1);
  const yOf = (v: number) => {
    const t = logScale ? Math.log10(v + 1) / Math.log10(maxVal + 1) : v / maxVal;
    return H - PAD - t * (H - PAD * 2);
  };
  const xOf = (n: number) => PAD + (n / MAX_N) * (W - PAD * 2);
  const line = (key: 'btExp' | 'nfaExp') =>
    rows.map((r, i) => `${i === 0 ? 'M' : 'L'} ${xOf(r.n)} ${yOf(r[key])}`).join(' ');

  return (
    <section className="panel benchmark">
      <h2>对照基准：(a|aa)*b 匹配逐级增长的全 a 串</h2>
      <p className="hint-text">
        全 a 串永远缺少结尾的 <code>b</code>，两路引擎都必须得出<b>不匹配</b>；差别在“等待结论”过程中付出的代价。
      </p>
      <div className="bench-chart-wrap">
        <svg width={W} height={H} role="img" aria-label="展开次数对比折线图">
          {[0, 0.25, 0.5, 0.75, 1].map((t) => {
            const y = H - PAD - t * (H - PAD * 2);
            return (
              <g key={t}>
                <line x1={PAD} y1={y} x2={W - PAD} y2={y} className="grid-line" />
                <text x={PAD - 6} y={y + 4} textAnchor="end" className="axis-label">
                  {logScale ? '10^' + (t * Math.log10(maxVal + 1)).toFixed(1) : Math.round(t * maxVal)}
                </text>
              </g>
            );
          })}
          {rows.map((r) => (
            <text key={r.n} x={xOf(r.n)} y={H - PAD + 18} textAnchor="middle" className="axis-label">
              {r.n}
            </text>
          ))}
          <text x={W / 2} y={H - 6} textAnchor="middle" className="axis-title">
            全 a 串长度 n
          </text>
          <path d={line('btExp')} className="line-bt" fill="none" />
          <path d={line('nfaExp')} className="line-nfa" fill="none" />
          {rows.map((r) => (
            <circle key={`b${r.n}`} cx={xOf(r.n)} cy={yOf(r.btExp)} r={3.5} className="dot-bt" />
          ))}
          {rows.map((r) => (
            <circle key={`n${r.n}`} cx={xOf(r.n)} cy={yOf(r.nfaExp)} r={3.5} className="dot-nfa" />
          ))}
        </svg>
        <div className="legend">
          <span><i className="swatch swatch-bt" /> 回溯机展开次数</span>
          <span><i className="swatch swatch-nfa" /> NFA 展开/处理次数</span>
          <label className="log-toggle">
            <input type="checkbox" checked={logScale} onChange={(e) => setLogScale(e.target.checked)} />
            对数纵轴
          </label>
        </div>
      </div>

      <table className="bench-table">
        <thead>
          <tr>
            <th>n（a 的个数）</th>
            <th>回溯机展开</th>
            <th>回溯机峰值配置</th>
            <th>NFA 处理量</th>
            <th>NFA 峰值活跃集</th>
            <th>两路结论</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.n}>
              <td>{r.n}</td>
              <td className="num strong-bt">{r.btExp}</td>
              <td className="num">{r.btPeak}</td>
              <td className="num strong-nfa">{r.nfaExp}</td>
              <td className="num">{r.nfaPeak}</td>
              <td>
                {r.btVerdict === 'reject' && r.nfaVerdict === 'reject' ? (
                  <span className="verdict-badge reject">均不匹配</span>
                ) : (
                  <span>{r.btVerdict} / {r.nfaVerdict}</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="explain-box">
        <h3>“等待”来自何处？</h3>
        <ol>
          <li>
            量词 <code>(a|aa)*</code> 对同一段全 a 前缀存在多种切分：每一步都可选单字符分支
            <code>a</code> 或双字符分支 <code>aa</code>，n 个 a 的切分数随 n 指数增长（斐波那契量级）。
          </li>
          <li>
            回溯机深度优先逐条路径试探：每条路径都要先把 <code>*</code> 的所有切分耗尽、走到需要
            <code>b</code> 却发现输入只剩 a（或已耗尽），才失败回退，然后<b>重新展开相同前缀的另一条切分</b>——
            这就是“相同前缀反复试到最后”，表现为展开次数指数上升，但同一时刻栈上存活配置很少。
          </li>
          <li>
            Thompson 模拟机在每个输入位置只持有<b>去重后的活跃状态集合</b>：不同切分到达同一状态时被合并为一份，
            所以处理量随 n 线性增长，代价是每一步都要持有一整组活跃状态（本例峰值恒定，与 n 无关）。
          </li>
          <li>
            两条路最终都确认：没有任何路径能在消费完全部 a 之后再消费结尾的 <code>b</code>，因此结论同为不匹配；
            若预算先耗尽，界面会明确标注“尚未完成”，而不是提前给出布尔结论。
          </li>
        </ol>
      </div>
    </section>
  );
}
