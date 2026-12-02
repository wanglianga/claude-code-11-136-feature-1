// 回溯匹配引擎（深度优先 + 路径局部防环）。
// 配置 = (NFA 状态, 输入码点位置)。沿候选路径深度优先回溯；
// 每条路径携带一个“祖先配置集合”（父链持久化），阻止同一路径在相同
// 输入位置重进同一程序状态——epsilon 回环（如 (a?)* 的空闭包）因此不会
// 卡死单步，路径长度也有了有限上界。不同路径允许到达同一配置并重新探索，
// 这正是歧义前缀被反复试探的来源；峰值同时保留的配置数很小（栈深）。

import type { MatchBudget, MatchResult, Nfa, TraceEvent } from './types';
import { cpLabel, isSurrogate, toCodePoints } from './utf';

/** 父链持久化的路径集合：只存本配置新增的 key，查询沿祖先链向上。 */
class PathSet {
  private constructor(
    private readonly key: string | null,
    private readonly parent: PathSet | null,
  ) {}

  static empty(): PathSet {
    return new PathSet(null, null);
  }

  has(k: string): boolean {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    let cur: PathSet | null = this;
    while (cur !== null) {
      if (cur.key === k) return true;
      cur = cur.parent;
    }
    return false;
  }

  add(k: string): PathSet {
    return new PathSet(k, this);
  }
}

interface BConfig {
  /** 配置编号，即候选路径上的一次展开。 */
  id: number;
  state: number;
  pos: number;
  /** 父配置 id，构成可检查的搜索树。 */
  parent: number;
  /** 经由哪条边到达（展示用）。 */
  via: string;
  /** 本路径上已出现过的 (状态,位置) 组合，用于路径局部防环。 */
  path: PathSet;
  /** 关联源码区间。 */
  span: TraceEvent['span'];
}

export function runBacktrack(nfa: Nfa, input: string, budget: MatchBudget): MatchResult {
  const points = toCodePoints(input);
  const events: TraceEvent[] = [];
  let expansions = 0;
  let peakConfigs = 0;
  let budgetNote: string | undefined;

  // 候选快照：事件携带事件发生后栈上真实存活的程序状态序列。
  const snap = (extra: BConfig[] = []): number[] => {
    const out: number[] = [];
    for (const c of stack) out.push(c.state);
    for (const c of extra) out.push(c.state);
    return out;
  };

  const emit = (e: Omit<TraceEvent, 'seq' | 'liveConfigs' | 'candidates'>, candidates: number[]): boolean => {
    if (events.length >= budget.maxEvents) {
      budgetNote = `事件数达到上限 ${budget.maxEvents}，执行被截断，尚未得出最终结论`;
      return false;
    }
    events.push({ ...e, seq: events.length, liveConfigs: candidates.length, candidates });
    return true;
  };

  const keyOf = (s: number, p: number) => `${s}:${p}`;

  const stack: BConfig[] = [
    {
      id: 0,
      state: nfa.start,
      pos: 0,
      parent: -1,
      via: '起点',
      path: PathSet.empty().add(keyOf(nfa.start, 0)),
      span: nfa.states[nfa.start].origin,
    },
  ];
  let nextId = 1;
  peakConfigs = 1;

  const finish = (
    verdict: MatchResult['verdict'],
    rejectAt?: number,
    rejectReason?: string,
  ): MatchResult => ({
    verdict,
    events,
    expansions,
    peakConfigs,
    inputLength: points.length,
    engine: 'backtrack',
    budgetNote,
    rejectAt,
    rejectReason,
  });

  while (stack.length > 0) {
    const cfg = stack.pop()!;
    expansions += 1;
    if (expansions > budget.maxExpansions) {
      emit(
        {
          pos: cfg.pos,
          type: 'budget',
          detail: `候选展开次数达到预算上限 ${budget.maxExpansions}，停止继续试探（尚未完成）`,
          states: [cfg.state],
          consumedCp: null,
          span: cfg.span,
        },
        snap(),
      );
      return finish('budget', cfg.pos, '展开预算耗尽，尚未完成');
    }

    if (
      !emit(
        {
          pos: cfg.pos,
          type: 'visit',
          detail: `进入候选 #${cfg.id}：状态#${cfg.state}，输入位置 ${cfg.pos}/${points.length}（${cfg.via}）`,
          states: [cfg.state],
          consumedCp: null,
          span: cfg.span,
        },
        [cfg.state, ...snap()],
      )
    ) {
      return finish('budget');
    }

    // 接受态：必须同时耗尽全部输入，整串匹配才成立（不做子串查找）。
    if (cfg.state === nfa.accept) {
      if (cfg.pos === points.length) {
        emit(
          {
            pos: cfg.pos,
            type: 'match',
            detail: '到达接受态且全部输入消费完毕，整个输入属于该表达式语言',
            states: [cfg.state],
            consumedCp: null,
            span: cfg.span,
          },
          snap(),
        );
        return finish('match');
      }
      if (
        !emit(
          {
            pos: cfg.pos,
            type: 'dead-accept',
            detail: `已到接受态但仍有 ${points.length - cfg.pos} 个码点未消费；本实验台只判断整串归属，不做子串查找，此路失败`,
            states: [cfg.state],
            consumedCp: null,
            span: cfg.span,
          },
          snap(),
        )
      ) {
        return finish('budget');
      }
      continue;
    }

    const s = nfa.states[cfg.state];
    const children: BConfig[] = [];

    for (const edge of s.transitions) {
      if (edge.guard === null) {
        const k = keyOf(edge.to, cfg.pos);
        if (cfg.path.has(k)) {
          if (
            !emit(
              {
                pos: cfg.pos,
                type: 'memo-block',
                detail: `ε 边指向 (状态#${edge.to}, 位置${cfg.pos})，该配置已在当前路径上——零长回环被路径防环拦截，不会卡死`,
                states: [cfg.state, edge.to],
                consumedCp: null,
                span: nfa.states[edge.to].origin,
              },
              snap(children),
            )
          ) {
            return finish('budget');
          }
          continue;
        }
        const child: BConfig = {
          id: nextId++,
          state: edge.to,
          pos: cfg.pos,
          parent: cfg.id,
          via: 'ε 零长迁移',
          path: cfg.path.add(k),
          span: nfa.states[edge.to].origin,
        };
        children.push(child);
        if (
          !emit(
            {
              pos: cfg.pos,
              type: 'epsilon',
              detail: `沿 ε 边从状态#${cfg.state} 走到状态#${edge.to}（不消费输入）`,
              states: [cfg.state, edge.to],
              consumedCp: null,
              span: nfa.states[edge.to].origin,
            },
            snap(children),
          )
        ) {
          return finish('budget');
        }
      } else {
        if (cfg.pos >= points.length) {
          if (
            !emit(
              {
                pos: cfg.pos,
                type: 'guard-fail',
                detail: `边需要 "${edge.guard.label}"，但输入已耗尽`,
                states: [cfg.state, edge.to],
                consumedCp: null,
                span: edge.guard.span,
              },
              snap(children),
            )
          ) {
            return finish('budget');
          }
          continue;
        }
        const point = points[cfg.pos];
        if (point.lone || isSurrogate(point.cp) || !edge.guard.test(point.cp)) {
          if (
            !emit(
              {
                pos: cfg.pos,
                type: 'guard-fail',
                detail: `边期望 "${edge.guard.label}"，当前码点 ${
                  point.lone ? '是孤立代理项（非 Unicode 标量）' : '是 ' + cpLabel(point.cp)
                }，判定不通过`,
                states: [cfg.state, edge.to],
                consumedCp: null,
                span: edge.guard.span,
              },
              snap(children),
            )
          ) {
            return finish('budget');
          }
          continue;
        }
        const k = keyOf(edge.to, cfg.pos + 1);
        const cyclic = cfg.path.has(k);
        const child: BConfig = {
          id: nextId++,
          state: edge.to,
          pos: cfg.pos + 1,
          parent: cfg.id,
          via: `消费 ${cpLabel(point.cp)}`,
          path: cyclic ? cfg.path : cfg.path.add(k),
          span: edge.guard.span,
        };
        children.push(child);
        if (
          !emit(
            {
              pos: cfg.pos,
              type: 'consume',
              detail: `状态#${cfg.state} 消费码点 ${cpLabel(point.cp)} → 状态#${edge.to}，输入位置推进到 ${cfg.pos + 1}`,
              states: [cfg.state, edge.to],
              consumedCp: point.cp,
              span: edge.guard.span,
            },
            snap(children),
          )
        ) {
          return finish('budget');
        }
      }
    }

    if (children.length === 0) {
      if (
        !emit(
          {
            pos: cfg.pos,
            type: 'backtrack',
            detail: `候选 #${cfg.id} 没有可继续的子配置，路径失败，回退到栈中的下一个候选`,
            states: [cfg.state],
            consumedCp: null,
            span: cfg.span,
          },
          snap(),
        )
      ) {
        return finish('budget');
      }
    }

    // 逆序压栈，使边表中的第一条候选最先被探索。
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
    peakConfigs = Math.max(peakConfigs, stack.length);
  }

  emit(
    {
      pos: points.length,
      type: 'reject',
      detail: '所有候选路径均已试探完毕且无一到达“接受态 + 输入耗尽”，整个输入不属于该表达式语言',
      states: [],
      consumedCp: null,
      span: null,
    },
    [],
  );
  return finish('reject', points.length, '候选耗尽：不存在任何通向接受态且消费全部输入的路径');
}
