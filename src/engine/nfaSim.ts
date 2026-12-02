// Thompson NFA 模拟引擎（宽度优先、活跃集合去重）。
// 每个输入位置维护一组去重后的活跃状态；先做零长 epsilon 闭包，
// 再让集合中每条消费边尝试当前码点，得到下一组状态后再次闭包。
// 歧义前缀在此被合并：同一状态在同一位置只保留一份，
// 因此不会像回溯机那样为相同前缀反复失败；代价是要持有一整组活跃状态。

import type { MatchBudget, MatchResult, Nfa, TraceEvent } from './types';
import { cpLabel, isSurrogate, toCodePoints } from './utf';

export function runNfa(nfa: Nfa, input: string, budget: MatchBudget): MatchResult {
  const points = toCodePoints(input);
  const events: TraceEvent[] = [];
  let expansions = 0;
  let peakConfigs = 0;
  let budgetNote: string | undefined;

  const emit = (e: Omit<TraceEvent, 'seq' | 'liveConfigs' | 'candidates'>, candidates: number[]): boolean => {
    if (events.length >= budget.maxEvents) {
      budgetNote = `事件数达到上限 ${budget.maxEvents}，执行被截断，尚未得出最终结论`;
      return false;
    }
    events.push({ ...e, seq: events.length, liveConfigs: candidates.length, candidates });
    return true;
  };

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
    engine: 'nfa',
    budgetNote,
    rejectAt,
    rejectReason,
  });

  // 零长 epsilon 闭包：从 seeds 出发沿 epsilon 边扩展，Set 天然去重，回环不会重复加入也不会卡死。
  const epsilonClosure = (seeds: Set<number>, pos: number, phase: string): Set<number> => {
    const closure = new Set<number>(seeds);
    const queue = [...seeds];
    if (
      !emit(
        {
          pos,
          type: 'closure-start',
          detail: `${phase}：对 ${seeds.size} 个种子状态求 ε 闭包`,
          states: [...seeds],
          consumedCp: null,
          span: null,
        },
        [...closure],
      )
    ) {
      throw new BudgetSignal();
    }
    while (queue.length > 0) {
      const s = queue.shift()!;
      expansions += 1;
      for (const edge of nfa.states[s].transitions) {
        if (edge.guard !== null) continue;
        if (closure.has(edge.to)) {
          if (
            !emit(
              {
                pos,
                type: 'closure-dedup',
                detail: `ε 边指向状态#${edge.to}，该状态已在活跃集合中——歧义尝试被合并，不重复持有`,
                states: [s, edge.to],
                consumedCp: null,
                span: nfa.states[edge.to].origin,
              },
              [...closure],
            )
          ) {
            throw new BudgetSignal();
          }
          continue;
        }
        closure.add(edge.to);
        queue.push(edge.to);
        peakConfigs = Math.max(peakConfigs, closure.size);
        if (
          !emit(
            {
              pos,
              type: 'closure-add',
              detail: `沿 ε 边把状态#${edge.to} 加入活跃集合（零长，不消费输入）`,
              states: [s, edge.to],
              consumedCp: null,
              span: nfa.states[edge.to].origin,
            },
              [...closure],
          )
        ) {
          throw new BudgetSignal();
        }
      }
    }
    return closure;
  };

  try {
    // 初始闭包。
    let active = epsilonClosure(new Set<number>([nfa.start]), 0, '初始闭包');
    peakConfigs = Math.max(peakConfigs, active.size);

    for (let pos = 0; pos < points.length; pos++) {
      const point = points[pos];
      const next = new Set<number>();

      if (
        !emit(
          {
            pos,
            type: 'char-start',
            detail: `处理第 ${pos + 1}/${points.length} 个码点：${
              point.lone ? '孤立代理项（非 Unicode 标量，任何字符边都不接受）' : cpLabel(point.cp)
            }；当前活跃状态 ${active.size} 个`,
            states: [...active],
            consumedCp: null,
            span: null,
          },
          [...active],
        )
      ) {
        return finish('budget', pos, budgetNote);
      }

      for (const s of active) {
        expansions += 1;
        if (expansions > budget.maxExpansions) {
          emit(
            {
              pos,
              type: 'budget',
              detail: `状态处理次数达到预算上限 ${budget.maxExpansions}，停止推进`,
              states: [s],
              consumedCp: null,
              span: nfa.states[s].origin,
            },
            [...active],
          );
          return finish('budget', pos, '展开预算耗尽');
        }
        for (const edge of nfa.states[s].transitions) {
          if (edge.guard === null) continue;
          if (point.lone || isSurrogate(point.cp) || !edge.guard.test(point.cp)) {
            if (
              !emit(
                {
                  pos,
                  type: 'guard-fail',
                  detail: `状态#${s} 的字符边 "${edge.guard.label}" 与当前码点不匹配，该分支消亡`,
                  states: [s, edge.to],
                  consumedCp: null,
                  span: edge.guard.span,
                },
                [...active],
              )
            ) {
              return finish('budget', pos, budgetNote);
            }
            continue;
          }
          if (next.has(edge.to)) {
            if (
              !emit(
                {
                  pos,
                  type: 'move-dedup',
                  detail: `消费 ${cpLabel(point.cp)} 后状态#${edge.to} 已在新集合中，多条路径合并为一份`,
                  states: [s, edge.to],
                  consumedCp: point.cp,
                  span: edge.guard.span,
                },
                [...next],
              )
            ) {
              return finish('budget', pos, budgetNote);
            }
            continue;
          }
          next.add(edge.to);
          if (
            !emit(
              {
                pos,
                type: 'consume',
                detail: `状态#${s} 消费 ${cpLabel(point.cp)} → 状态#${edge.to}，输入位置推进到 ${pos + 1}`,
                states: [s, edge.to],
                consumedCp: point.cp,
                span: edge.guard.span,
              },
              [...next],
            )
          ) {
            return finish('budget', pos, budgetNote);
          }
        }
      }

      if (next.size === 0) {
        emit(
          {
            pos,
            type: 'dead-set',
            detail: '没有任何活跃状态能消费当前码点，活跃集合清空，后续位置不可能再恢复',
            states: [],
            consumedCp: null,
            span: null,
          },
          [],
        );
        emit(
          {
            pos: pos + 1,
            type: 'reject',
            detail: '活跃集合已空，整个输入不属于该表达式语言',
            states: [],
            consumedCp: null,
            span: null,
          },
          [],
        );
        return finish('reject', pos, '活跃集合清空：当前码点无可行迁移');
      }

      // 对新集合再做零长闭包，进入下一字符。
      active = epsilonClosure(next, pos + 1, `位置 ${pos + 1} 的闭包`);
      peakConfigs = Math.max(peakConfigs, active.size);
    }

    // 输入耗尽：接受态是否在最终活跃集合中。
    const ok = active.has(nfa.accept);
    emit(
      {
        pos: points.length,
        type: ok ? 'match' : 'reject',
        detail: ok
          ? '输入全部消费完毕，接受态位于最终活跃集合中，整个输入属于该表达式语言'
          : `输入已耗尽但接受态不在活跃集合（活跃状态：${[...active].map((s) => '#' + s).join(', ') || '无'}），不匹配`,
        states: [...active],
        consumedCp: null,
        span: null,
      },
      [...active],
    );
    return ok
      ? finish('match')
      : finish('reject', points.length, '输入耗尽但接受态未被激活');
  } catch (e) {
    if (e instanceof BudgetSignal) {
      return finish('budget', undefined, budgetNote ?? '预算耗尽，尚未完成');
    }
    throw e;
  }
}

class BudgetSignal extends Error {}
