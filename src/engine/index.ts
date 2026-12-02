// 引擎门面：一次编译（解析 + Thompson 构造），两路执行共享同一份 NFA。
// 更换表达式必须重新 compile；只换输入时复用编译产物，保证旧计算不会回填新实验。

import { runBacktrack } from './backtrack';
import { buildNfa } from './nfa';
import { runNfa } from './nfaSim';
import { parse, type ParseOutcome } from './parser';
import type {
  AstNode,
  EngineKind,
  MatchBudget,
  MatchResult,
  Nfa,
  ParseError,
} from './types';
import { DEFAULT_BUDGET } from './types';

export interface CompiledRegex {
  source: string;
  ast: AstNode;
  nfa: Nfa;
  /** 编译时间戳，UI 据此判断旧执行结果是否已失效。 */
  compiledAt: number;
}

export interface CompileOutcome {
  ok: boolean;
  compiled?: CompiledRegex;
  error?: ParseError;
}

export function compile(source: string): CompileOutcome {
  const parsed: ParseOutcome = parse(source);
  if (!parsed.ok || !parsed.ast) {
    return { ok: false, error: parsed.error };
  }
  const nfa: Nfa = buildNfa(parsed.ast);
  return { ok: true, compiled: { source, ast: parsed.ast, nfa, compiledAt: Date.now() } };
}

export function runMatch(
  compiled: CompiledRegex,
  input: string,
  engine: EngineKind,
  budget: MatchBudget = DEFAULT_BUDGET,
): MatchResult {
  return engine === 'backtrack'
    ? runBacktrack(compiled.nfa, input, budget)
    : runNfa(compiled.nfa, input, budget);
}

/** 仅取布尔结论（match / 非 match），供两路等价性对照与测试使用。 */
export function accepts(compiled: CompiledRegex, input: string, engine: EngineKind): boolean {
  return runMatch(compiled, input, engine).verdict === 'match';
}

export * from './types';
export { parse } from './parser';
export { toCodePoints, cpLabel, cpPosToUtf16, utf16ToCpPos, boundaryMarkers } from './utf';
export {
  compileFindPattern,
  findAll,
  evalTemplate,
  renderTemplate,
  buildReplacement,
  replayChain,
  compareStrategies,
  isNullable,
  collectGroupIds,
  type FindPattern,
  type FindCompileOutcome,
  type ReplacementOutput,
  type ReplacementSegment,
  type ReplayReport,
  type StrategyComparison,
} from './findReplace';
