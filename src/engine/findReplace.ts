// 带编号捕获的有序查找与替换引擎（与整串实验的 NFA/回溯引擎并存、互不影响）。
//
// 优先级口径（严格按题目）：
//  1. 全局查找从“最小可行起点”开始：起点码点位置升序尝试；
//  2. 同一起点的 DFS 中，选择按源码左支优先，量词贪心“先多取、再回退”；
//  3. 取第一条成功路径作为命中——不把它改写成“最长匹配优先”；
//  4. 捕获向量沿候选路径不可变传递：每个候选工作项自带一份向量，
//     写组/清组都复制新向量；失败路径的向量随栈项丢弃（等价快照回退），
//     因此胜利命中的组值在结构上不可能来自已经退回的分支；
//  5. 重复体每轮开始先把体内组清为 null（未参与）；本轮成功后才填充；
//     本轮整体失败时，循环入口携带的旧向量仍在栈上（恢复此前快照）；
//     最终只保留末次成功轮参与的捕获；null（未参与）与 {start===end}（空串捕获）三态分明。
//
// 另提供决策链重放（策略 B）：搜索只产出优先决策链，再沿链确定性重放一遍填组，
// 用于教学对照“候选向量复制”与“决策链规模 + 重放工作”两种安排，并交叉校验一致性。

import { parse } from './parser';
import { cpPosToUtf16, isSurrogate, toCodePoints, type CodePoint } from './utf';
import type {
  AstNode,
  CaptureSlot,
  DecisionStep,
  FindBudget,
  FindCost,
  FindPatternError,
  FindResult,
  GroupInfo,
  MatchHit,
  TemplateEval,
  TemplateToken,
} from './types';
import { DEFAULT_FIND_BUDGET } from './types';

/** 编译后的查找模式：解析结果 + 编号组表。 */
export interface FindPattern {
  source: string;
  ast: AstNode;
  groups: GroupInfo[];
  groupCount: number;
}

export type FindCompileOutcome =
  | { ok: true; pattern: FindPattern }
  | { ok: false; error: FindPatternError };

// ---------- 可空性与“量词体可空”拒绝 ----------

/** 该 AST 节点是否能匹配空串 ε。 */
export function isNullable(node: AstNode): boolean {
  switch (node.kind) {
    case 'empty':
      return true;
    case 'char':
    case 'dot':
    case 'class':
      return false;
    case 'capture':
      return isNullable(node.child);
    case 'concat':
      return node.children.every(isNullable);
    case 'alt':
      return node.options.some(isNullable);
    case 'repeat':
      // '*' 与 '?' 自身可零轮；'+' 至少一轮，但体可空时一轮也消费零码点。
      return node.op === '*' || node.op === '?' || isNullable(node.child);
  }
}

function childrenOf(node: AstNode): AstNode[] {
  switch (node.kind) {
    case 'concat':
      return node.children;
    case 'alt':
      return node.options;
    case 'repeat':
      return [node.child];
    case 'capture':
      return [node.child];
    default:
      return [];
  }
}

/**
 * 查找替换功能专用校验：任何量词（* + ?）的**体**若可匹配空串则拒绝。
 * 基础整串实验仍使用原编译器，不受此限制；顶层零长命中（如 () 或 a* 的零轮）仍允许。
 */
export function findEmptyBodyQuantifier(node: AstNode): FindPatternError | null {
  if (node.kind === 'repeat' && isNullable(node.child)) {
    // repeat.span = { start: 原子起点, end: 量词位置 + 1 }，故量词字符在下标 end-1。
    const opPos = node.span.end - 1;
    return {
      code: 'empty-quantifier-body',
      message:
        `量词 "${node.op}" 的体可以匹配空串：查找替换要求量词体至少消费一个码点，` +
        '否则重复轮次可能零推进并使捕获残留语义失控；本功能拒绝该表达式（基础整串实验不受影响，顶层零长命中仍允许）。',
      pos: opPos,
      end: node.span.end,
    };
  }
  for (const child of childrenOf(node)) {
    const err = findEmptyBodyQuantifier(child);
    if (err) return err;
  }
  return null;
}

export function compileFindPattern(source: string): FindCompileOutcome {
  const parsed = parse(source);
  if (!parsed.ok || !parsed.ast) {
    const e = parsed.error;
    if (!e) return { ok: false, error: { code: 'parse', message: '表达式解析失败', pos: 0, end: 1 } };
    return { ok: false, error: { code: 'parse', message: e.message, pos: e.pos, end: e.pos + 1 } };
  }
  const emptyBody = findEmptyBodyQuantifier(parsed.ast);
  if (emptyBody) return { ok: false, error: emptyBody };
  return { ok: true, pattern: { source, ast: parsed.ast, groups: parsed.groups, groupCount: parsed.groups.length } };
}

// ---------- 捕获向量与代价计量 ----------

type Caps = CaptureSlot[];

interface Meter {
  expansions: number;
  vectorCopies: number;
  slotsCopied: number;
  slotWrites: number;
  slotClears: number;
}

const freshMeter = (): Meter => ({
  expansions: 0,
  vectorCopies: 0,
  slotsCopied: 0,
  slotWrites: 0,
  slotClears: 0,
});

function zeroCaps(groupCount: number): Caps {
  return new Array<CaptureSlot>(groupCount + 1).fill(null);
}

/** 不可变更新：复制整向量后写入一个组槽。 */
function setSlot(caps: Caps, group: number, slot: CaptureSlot, meter: Meter): Caps {
  const next = caps.slice();
  meter.vectorCopies += 1;
  meter.slotsCopied += caps.length;
  next[group] = slot;
  meter.slotWrites += 1;
  return next;
}

/** 重复体每轮开始：把体内所有组清空为“未参与”，同样以复制向量实现快照隔离。 */
function clearBodySlots(caps: Caps, groupIds: number[], meter: Meter): Caps {
  if (groupIds.length === 0) return caps;
  const next = caps.slice();
  meter.vectorCopies += 1;
  meter.slotsCopied += caps.length;
  for (const id of groupIds) {
    next[id] = null;
    meter.slotClears += 1;
  }
  return next;
}

/** 收集一个 AST 子树内出现的全部捕获组号（按编号升序）。 */
export function collectGroupIds(node: AstNode): number[] {
  const set = new Set<number>();
  const walk = (n: AstNode): void => {
    if (n.kind === 'capture') set.add(n.index);
    for (const c of childrenOf(n)) walk(c);
  };
  walk(node);
  return [...set].sort((a, b) => a - b);
}

const nodeKeyOf = (node: AstNode): string => `${node.kind}@${node.span.start}-${node.span.end}`;

// ---------- 显式栈 DFS 状态机（首条成功路径） ----------

type Chain = DecisionStep[];

/** 持久化续延链表：节点求值成功后如何继续。 */
type K =
  | { tag: 'root' }
  | { tag: 'seq'; kids: AstNode[]; i: number; k: K }
  | { tag: 'cap'; group: number; start: number; k: K }
  | { tag: 'repNext'; node: Extract<AstNode, { kind: 'repeat' }>; done: number; k: K };

/** 工作栈项：eval 求值一个节点；repLoop/repIter/repStop 是量词的选择点。 */
type Work =
  | { w: 'eval'; node: AstNode; pos: number; caps: Caps; chain: Chain; k: K }
  | { w: 'repLoop'; node: Extract<AstNode, { kind: 'repeat' }>; pos: number; caps: Caps; chain: Chain; done: number; k: K }
  | { w: 'repIter'; node: Extract<AstNode, { kind: 'repeat' }>; pos: number; caps: Caps; chain: Chain; done: number; k: K }
  | { w: 'repStop'; node: Extract<AstNode, { kind: 'repeat' }>; pos: number; caps: Caps; chain: Chain; done: number; k: K };

interface RunContext {
  pts: CodePoint[];
  fp: FindPattern;
  meter: Meter;
  budget: FindBudget;
  seq: number;
}

interface Win {
  end: number;
  caps: Caps;
  chain: Chain;
}

function makeStep(
  ctx: RunContext,
  partial: Omit<DecisionStep, 'seq'>,
): DecisionStep {
  return { seq: ctx.seq++, ...partial };
}

/**
 * 在指定起点运行一次有序 DFS，返回第一条成功路径的结果。
 * 栈式搜索无递归深度问题；预算按弹出的工作项总数计。
 */
function runAtStart(ctx: RunContext, start: number): { won: Win | null; truncated: boolean } {
  const { pts, meter, budget } = ctx;
  const stack: Work[] = [
    { w: 'eval', node: ctx.fp.ast, pos: start, caps: zeroCaps(ctx.fp.groupCount), chain: [], k: { tag: 'root' } },
  ];
  let won: Win | null = null;

  /** 一个节点匹配成功后，沿续延链表推进；需要继续求值时把新工作项压栈。 */
  const deliver = (end: number, caps: Caps, chain: Chain, k: K): void => {
    let curK: K = k;
    let curEnd = end;
    let curCaps = caps;
    let curChain = chain;
    for (;;) {
      if (curK.tag === 'root') {
        won = { end: curEnd, caps: curCaps, chain: curChain };
        return;
      }
      if (curK.tag === 'cap') {
        curCaps = setSlot(curCaps, curK.group, { start: curK.start, end: curEnd }, meter);
        curK = curK.k;
        continue;
      }
      if (curK.tag === 'seq') {
        if (curK.i < curK.kids.length) {
          stack.push({
            w: 'eval',
            node: curK.kids[curK.i],
            pos: curEnd,
            caps: curCaps,
            chain: curChain,
            k: { tag: 'seq', kids: curK.kids, i: curK.i + 1, k: curK.k },
          });
          return;
        }
        curK = curK.k;
        continue;
      }
      // repNext：一轮体成功。'?' 取一轮即停；'*'/'+' 回到循环入口，贪心再取。
      const repNode = curK.node;
      const completed = curK.done + 1;
      if (repNode.op === '?') {
        const stop = makeStep(ctx, {
          kind: 'repeat',
          nodeKey: nodeKeyOf(repNode),
          span: repNode.span,
          op: '?',
          phase: 'stop',
          iteration: completed,
          detail: `量词 ? 成功取 1 轮后停止（左支/贪心次序内的首条路径），交后续表达式`,
        });
        deliver(curEnd, curCaps, [...curChain, stop], curK.k);
        return;
      }
      stack.push({
        w: 'repLoop',
        node: repNode,
        pos: curEnd,
        caps: curCaps,
        chain: curChain,
        done: completed,
        k: curK.k,
      });
      return;
    }
  };

  const charMatches = (node: Extract<AstNode, { kind: 'char' | 'dot' | 'class' }>, pos: number): boolean => {
    if (pos >= pts.length) return false;
    const p = pts[pos];
    if (p.lone || isSurrogate(p.cp)) return false;
    if (node.kind === 'char') return p.cp === node.cp;
    if (node.kind === 'dot') return true; // 任意 Unicode 标量，含换行
    return node.ranges.some((r) => p.cp >= r.lo && p.cp <= r.hi);
  };

  while (stack.length > 0) {
    const work = stack.pop()!;
    meter.expansions += 1;
    if (meter.expansions > budget.maxExpansions) return { won: null, truncated: true };

    if (work.w === 'eval') {
      const { node, pos, caps, chain, k } = work;
      switch (node.kind) {
        case 'empty':
          deliver(pos, caps, chain, k);
          break;
        case 'char':
        case 'dot':
        case 'class':
          if (charMatches(node, pos)) deliver(pos + 1, caps, chain, k);
          break;
        case 'capture':
          // 捕获节点：先求子表达式，成功续延里把 [进入位置, 结束位置) 绑定到组号。
          stack.push({
            w: 'eval',
            node: node.child,
            pos,
            caps,
            chain,
            k: { tag: 'cap', group: node.index, start: pos, k },
          });
          break;
        case 'concat':
          if (node.children.length === 0) {
            deliver(pos, caps, chain, k);
          } else {
            // 逆序无关：通过 seq 续延按 children[0]、[1]… 顺序推进。
            stack.push({
              w: 'eval',
              node: node.children[0],
              pos,
              caps,
              chain,
              k: { tag: 'seq', kids: node.children, i: 1, k },
            });
          }
          break;
        case 'alt': {
          // 左支优先：逆序压栈使 options[0] 最先弹出；每支携带自己的决策链追加。
          for (let oi = node.options.length - 1; oi >= 0; oi--) {
            const step = makeStep(ctx, {
              kind: 'alt',
              nodeKey: nodeKeyOf(node),
              span: node.span,
              chosen: oi,
              total: node.options.length,
              detail: `选择第 ${oi + 1}/${node.options.length} 个分支（选择按左支优先）`,
            });
            stack.push({
              w: 'eval',
              node: node.options[oi],
              pos,
              caps,
              chain: [...chain, step],
              k,
            });
          }
          break;
        }
        case 'repeat':
          // 进入量词循环：done=0 表示尚未完成任何一轮。
          stack.push({ w: 'repLoop', node, pos, caps, chain, done: 0, k });
          break;
      }
      // 首条成功路径：deliver 到 root 时 won 已记录，立即结束本起点搜索。
      if (won) return { won, truncated: false };
      continue;
    }

    if (work.w === 'repLoop') {
      const { node, pos, caps, chain, done, k } = work;
      // 优先级次序：先压“停止/回退到较少轮数”（低优先，栈底），
      // 再压“再取一轮（贪心先多取）”（高优先，栈顶先探索）。
      stack.push({ w: 'repStop', node, pos, caps, chain, done, k });
      stack.push({ w: 'repIter', node, pos, caps, chain, done, k });
      continue;
    }

    if (work.w === 'repIter') {
      const { node, pos, caps, chain, done, k } = work;
      const bodyIds = collectGroupIds(node.child);
      // 每轮尝试先清空体内组（复制向量）；失败时本工作项携带的 cleared 向量随子树丢弃，
      // 而 repStop 仍引用循环入口的旧 caps——即“失败恢复此前快照”。
      const cleared = clearBodySlots(caps, bodyIds, meter);
      const enter = makeStep(ctx, {
        kind: 'repeat',
        nodeKey: nodeKeyOf(node),
        span: node.span,
        op: node.op,
        phase: 'enter-body',
        iteration: done + 1,
        detail: `量词 ${node.op} 第 ${done + 1} 轮尝试：先清空体内组${
          bodyIds.length ? ' #' + bodyIds.join('、#') : '（无捕获组）'
        }，再按左支优先/贪心次序求体`,
      });
      stack.push({
        w: 'eval',
        node: node.child,
        pos,
        caps: cleared,
        chain: [...chain, enter],
        k: { tag: 'repNext', node, done, k },
      });
      continue;
    }

    // repStop：结束重复，把循环入口向量（末次成功轮的捕获）交后续续延。
    const { node, pos, caps, chain, done, k } = work;
    const minIters = node.op === '+' ? 1 : 0; // '+' 至少一轮；'*'/'?' 可零轮
    if (done < minIters) continue; // '+' 首轮体即失败：此停止选择无效
    const stop = makeStep(ctx, {
      kind: 'repeat',
      nodeKey: nodeKeyOf(node),
      span: node.span,
      op: node.op,
      phase: 'stop',
      iteration: done,
      detail:
        done === 0
          ? `量词 ${node.op} 按零轮跳过（体无可用路径）`
          : `量词 ${node.op} 在完成 ${done} 轮后停止（贪心多取受阻或后缀需要回退），交后续表达式`,
    });
    deliver(pos, caps, [...chain, stop], k);
    if (won) return { won, truncated: false };
  }

  return { won: null, truncated: false };
}

// ---------- 命中装配与全局查找 ----------

interface SearchNextOutcome {
  hit?: MatchHit;
  noHit?: boolean;
  truncated?: boolean;
}

function buildHit(
  fp: FindPattern,
  source: string,
  pts: CodePoint[],
  ordinal: number,
  start: number,
  won: Win,
  meter: Meter,
  before: Meter,
  startsTried: number,
): MatchHit {
  const u16 = (cpPos: number): number => cpPosToUtf16(pts, cpPos);
  // 命中与组文本都从“被查找的源文”切出，而不是表达式原文。
  const matchUtf16 = { start: u16(start), end: u16(won.end) };
  const text = source.slice(matchUtf16.start, matchUtf16.end);
  const groups: Caps = won.caps.slice();
  const groupTexts: (string | null)[] = [null];
  const groupUtf16: ({ start: number; end: number } | null)[] = [null];
  for (let g = 1; g <= fp.groupCount; g++) {
    const slot: CaptureSlot = won.caps[g] ?? null;
    groups[g] = slot;
    if (slot === null) {
      // 未参与：与“捕获空串”严格区分。
      groupTexts[g] = null;
      groupUtf16[g] = null;
    } else {
      const us = u16(slot.start);
      const ue = u16(slot.end);
      groupTexts[g] = source.slice(us, ue);
      groupUtf16[g] = { start: us, end: ue };
    }
  }
  const cost: FindCost = {
    expansions: meter.expansions - before.expansions,
    vectorCopies: meter.vectorCopies - before.vectorCopies,
    slotsCopied: meter.slotsCopied - before.slotsCopied,
    slotWrites: meter.slotWrites - before.slotWrites,
    slotClears: meter.slotClears - before.slotClears,
    chainLength: won.chain.length,
    startPositionsTried: startsTried,
  };
  return { ordinal, start, end: won.end, text, matchUtf16, groups, groupTexts, groupUtf16, chain: won.chain, cost };
}

/** 从 minStart（码点位置）起找下一个命中：起点升序，每个起点取优先首路径。 */
function searchNext(
  fp: FindPattern,
  source: string,
  pts: CodePoint[],
  minStart: number,
  meter: Meter,
  budget: FindBudget,
  ordinal: number,
): SearchNextOutcome {
  const before: Meter = { ...meter };
  let startsTried = 0;
  for (let s = minStart; s <= pts.length; s++) {
    if (meter.expansions > budget.maxExpansions) return { truncated: true };
    startsTried += 1;
    const ctx: RunContext = { pts, fp, meter, budget, seq: 0 };
    const run = runAtStart(ctx, s);
    if (run.truncated || meter.expansions > budget.maxExpansions) return { truncated: true };
    if (run.won) {
      return { hit: buildHit(fp, source, pts, ordinal, s, run.won, meter, before, startsTried) };
    }
  }
  return { noHit: true };
}

/**
 * 全局查找替换扫描。
 * 推进规则：从前一命中末端继续；零长命中后查找起点推进一个码点（防死循环、不吞字符）；
 * 被跨过的原字符仍由替换装配阶段按区间原样保留。
 */
export function findAll(
  source: string,
  fp: FindPattern,
  budget: FindBudget = DEFAULT_FIND_BUDGET,
): FindResult {
  const pts = toCodePoints(source);
  const meter = freshMeter();
  const hits: MatchHit[] = [];
  let cursor = 0;
  let truncated = false;
  let truncatedReason: string | undefined;
  let ordinal = 0;

  while (cursor <= pts.length) {
    const out = searchNext(fp, source, pts, cursor, meter, budget, ordinal);
    if (out.truncated) {
      truncated = true;
      truncatedReason = `查找预算中断：DFS 展开总数超过上限 ${budget.maxExpansions}，已列出的 ${hits.length} 个命中未扫完全文，清单标记为“未查完”，不能当作完整替换提交`;
      break;
    }
    if (out.noHit || !out.hit) break;
    const hit = out.hit;
    hits.push(hit);
    ordinal += 1;
    if (hits.length >= budget.maxMatches) {
      truncated = true;
      truncatedReason = `命中数达到安全上限 ${budget.maxMatches}，清单未查完，不能当作完整替换提交`;
      break;
    }
    cursor = hit.end > hit.start ? hit.end : hit.start + 1;
  }

  return {
    ok: true,
    groupCount: fp.groupCount,
    hits,
    complete: !truncated,
    truncatedReason,
    totalExpansions: meter.expansions,
    totalVectorCopies: meter.vectorCopies,
    sourceLength: pts.length,
  };
}

// ---------- 替换模板 ----------

/**
 * 解析替换模板。仅支持：
 *  - $0：整段命中；
 *  - $n：已有编号的组（1..groupCount）；
 *  - $$：字面美元符；
 * 未知编号或非法 $ 写法返回带位置的错误（界面定位拒绝）。
 */
export function evalTemplate(tpl: string, groupCount: number): TemplateEval {
  const tokens: TemplateToken[] = [];
  let i = 0;
  let maxReferenced = 0;
  while (i < tpl.length) {
    const ch = tpl[i];
    if (ch !== '$') {
      let j = i + 1;
      while (j < tpl.length && tpl[j] !== '$') j += 1;
      tokens.push({ kind: 'text', text: tpl.slice(i, j) });
      i = j;
      continue;
    }
    const next = tpl[i + 1];
    if (next === '$') {
      tokens.push({ kind: 'dollar', pos: i });
      i += 2;
      continue;
    }
    if (next !== undefined && next >= '0' && next <= '9') {
      let j = i + 1;
      while (j < tpl.length && tpl[j] >= '0' && tpl[j] <= '9') j += 1;
      const digits = tpl.slice(i + 1, j);
      const n = Number(digits);
      if (n === 0) {
        tokens.push({ kind: 'group', index: 0, raw: '$' + digits, pos: i });
        i = j;
        continue;
      }
      if (n >= 1 && n <= groupCount) {
        tokens.push({ kind: 'group', index: n, raw: '$' + digits, pos: i });
        maxReferenced = Math.max(maxReferenced, n);
        i = j;
        continue;
      }
      return {
        ok: false,
        error: {
          message: `模板引用了未知编号 $${digits}：当前表达式只有 ${groupCount} 个编号捕获组，仅支持 $0、$1..$${groupCount} 与 $$`,
          pos: i,
          end: j,
          code: 'unknown-group',
        },
      };
    }
    return {
      ok: false,
      error: {
        message: `模板中第 ${i + 1} 个字符处的 "$" 后必须是 $、0 或已有组号（如 $1）；不支持该写法`,
        pos: i,
        end: Math.min(tpl.length, i + 1),
        code: 'bad-dollar',
      },
    };
  }
  return { ok: true, tokens, maxReferenced };
}

/** 按已解析模板渲染单个命中；组值（含其中的 $ 字符）原样插入，不再当模板解释。 */
export function renderTemplate(ev: TemplateEval, hit: MatchHit): string {
  if (!ev.ok || !ev.tokens) return '';
  let out = '';
  for (const t of ev.tokens) {
    if (t.kind === 'text') out += t.text;
    else if (t.kind === 'dollar') out += '$';
    else if (t.index === 0) out += hit.text;
    else out += hit.groupTexts[t.index] ?? ''; // 未参与 → 空串；空捕获本身也是 ''
  }
  return out;
}

/** 预览分段（供界面着色）。 */
export interface ReplacementSegment {
  kind: 'source' | 'replacement' | 'kept';
  text: string;
  ordinal?: number;
}

export interface ReplacementOutput {
  /** 最终替换后的完整源文。 */
  text: string;
  /** 与 text 等价的分段，用于高亮预览。 */
  segments: ReplacementSegment[];
  /** 实际被替换的命中数（未排除）。 */
  replacedCount: number;
  /** 被逐项排除、保留原文的命中数。 */
  excludedCount: number;
}

/**
 * 依据命中清单、模板与排除集合重建替换结果。
 * 纯函数：不改源文；确认动作由 UI 把 text 写回源文状态。
 */
export function buildReplacement(
  source: string,
  result: FindResult,
  template: TemplateEval,
  excluded: ReadonlySet<number>,
): ReplacementOutput {
  const pts = toCodePoints(source);
  const u16 = (cpPos: number): number => cpPosToUtf16(pts, cpPos);
  const segments: ReplacementSegment[] = [];
  let out = '';
  let cursorCp = 0;
  let replacedCount = 0;
  let excludedCount = 0;

  const pushSource = (s: number, e: number): void => {
    if (e <= s) return;
    const txt = source.slice(u16(s), u16(e));
    if (txt.length === 0) return;
    out += txt;
    segments.push({ kind: 'source', text: txt });
  };

  for (const hit of result.hits) {
    if (hit.start > cursorCp) pushSource(cursorCp, hit.start);
    if (excluded.has(hit.ordinal)) {
      out += hit.text;
      segments.push({ kind: 'kept', text: hit.text, ordinal: hit.ordinal });
      excludedCount += 1;
    } else {
      const rep = template.ok ? renderTemplate(template, hit) : '';
      out += rep;
      segments.push({ kind: 'replacement', text: rep, ordinal: hit.ordinal });
      replacedCount += 1;
    }
    if (hit.end > cursorCp) cursorCp = hit.end;
  }
  if (cursorCp < pts.length) pushSource(cursorCp, pts.length);

  return { text: out, segments, replacedCount, excludedCount };
}

// ---------- 策略 B：决策链重放 + 两策略一致性校验 ----------

export interface ReplayReport {
  /** 重放是否沿链走完并到达命中终点。 */
  ok: boolean;
  /** 重放得到的组向量与策略 A（候选向量）是否完全一致。 */
  consistent: boolean;
  /** 重放填充的组向量。 */
  groups: Caps;
  /** 决策链步数。 */
  chainSteps: number;
  /** 重放实际访问的 AST 节点数（重放工作量）。 */
  nodeVisits: number;
  /** 重放消费的决策步数。 */
  decisionsConsumed: number;
  error?: string;
}

function slotsEqual(a: Caps, b: Caps): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x === null || y === null) {
      if (x !== y) return false;
    } else if (x.start !== y.start || x.end !== y.end) {
      return false;
    }
  }
  return true;
}

/**
 * 沿命中的胜利决策链确定性重放同一模式，重新填组（策略 B）。
 * 重放严格按链上的 alt 选择与 repeat enter/stop 推进，不再做分支搜索。
 */
export function replayChain(fp: FindPattern, source: string, hit: MatchHit): ReplayReport {
  const pts = toCodePoints(source);
  const chain = hit.chain;
  let ci = 0;
  let nodeVisits = 0;
  const caps: Caps = zeroCaps(fp.groupCount);

  const fail = (error: string): ReplayReport => ({
    ok: false,
    consistent: false,
    groups: caps,
    chainSteps: chain.length,
    nodeVisits,
    decisionsConsumed: ci,
    error,
  });

  const consumeAlt = (node: AstNode): number | null => {
    const s = chain[ci];
    if (!s || s.kind !== 'alt' || s.nodeKey !== nodeKeyOf(node)) return null;
    ci += 1;
    return s.chosen ?? 0;
  };

  function evalNode(node: AstNode, pos: number, capsIn: Caps): { end: number; caps: Caps } | null {
    nodeVisits += 1;
    switch (node.kind) {
      case 'empty':
        return { end: pos, caps: capsIn };
      case 'char':
      case 'dot':
      case 'class': {
        if (pos >= pts.length) return null;
        const p = pts[pos];
        if (p.lone || isSurrogate(p.cp)) return null;
        if (node.kind === 'char') {
          if (p.cp !== node.cp) return null;
        } else if (node.kind === 'dot') {
          // 标量即可
        } else if (!node.ranges.some((r) => p.cp >= r.lo && p.cp <= r.hi)) {
          return null;
        }
        return { end: pos + 1, caps: capsIn };
      }
      case 'capture': {
        const r = evalNode(node.child, pos, capsIn);
        if (!r) return null;
        const next = r.caps.slice();
        next[node.index] = { start: pos, end: r.end };
        return { end: r.end, caps: next };
      }
      case 'concat': {
        let p = pos;
        let c = capsIn;
        for (const child of node.children) {
          const r = evalNode(child, p, c);
          if (!r) return null;
          p = r.end;
          c = r.caps;
        }
        return { end: p, caps: c };
      }
      case 'alt': {
        const chosen = consumeAlt(node);
        if (chosen === null || chosen < 0 || chosen >= node.options.length) return null;
        return evalNode(node.options[chosen], pos, capsIn);
      }
      case 'repeat': {
        const bodyIds = collectGroupIds(node.child);
        let p = pos;
        let c = capsIn;
        for (;;) {
          const s = chain[ci];
          if (!s || s.kind !== 'repeat' || s.nodeKey !== nodeKeyOf(node)) return null;
          if (s.phase === 'enter-body') {
            ci += 1;
            const cleared = c.slice();
            for (const id of bodyIds) cleared[id] = null;
            const r = evalNode(node.child, p, cleared);
            if (!r) return null;
            p = r.end;
            c = r.caps;
          } else if (s.phase === 'stop') {
            ci += 1;
            return { end: p, caps: c };
          } else {
            return null;
          }
        }
      }
    }
  }

  const root = evalNode(fp.ast, hit.start, caps);
  if (!root) return fail('决策链重放未能沿链走完（链与 AST 不对齐）');
  if (root.end !== hit.end) return fail(`重放终点 ${root.end} 与命中终点 ${hit.end} 不一致`);
  if (ci !== chain.length) return fail(`决策链未消费完：${ci}/${chain.length}`);
  return {
    ok: true,
    consistent: slotsEqual(root.caps, hit.groups),
    groups: root.caps,
    chainSteps: chain.length,
    nodeVisits,
    decisionsConsumed: ci,
  };
}

/** 策略 A（候选向量）与策略 B（决策链重放）的对照指标，供教学面板使用。 */
export interface StrategyComparison {
  hit: MatchHit;
  replay: ReplayReport;
  /** 策略 A 该命中的向量复制代价。 */
  vectorCopies: number;
  slotsCopied: number;
  expansions: number;
}

export function compareStrategies(
  fp: FindPattern,
  source: string,
  ordinal = 0,
  budget: FindBudget = DEFAULT_FIND_BUDGET,
): StrategyComparison | null {
  const result = findAll(source, fp, budget);
  const hit = result.hits[ordinal];
  if (!hit) return null;
  const replay = replayChain(fp, source, hit);
  return {
    hit,
    replay,
    vectorCopies: hit.cost.vectorCopies,
    slotsCopied: hit.cost.slotsCopied,
    expansions: hit.cost.expansions,
  };
}
