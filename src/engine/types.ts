// 正则引擎公共类型定义。
// 本引擎不依赖浏览器 RegExp：语法、解析、NFA、匹配全部自行实现。

/** 抽象语法树节点。span 为表达式源码中的 UTF-16 下标区间 [start, end)。 */
export type AstNode =
  | { kind: 'empty'; span: Span }
  | { kind: 'char'; cp: number; span: Span }
  | { kind: 'dot'; span: Span }
  | { kind: 'class'; ranges: CharRange[]; span: Span }
  | { kind: 'concat'; children: AstNode[]; span: Span }
  | { kind: 'alt'; options: AstNode[]; span: Span }
  | { kind: 'repeat'; child: AstNode; op: '*' | '+' | '?'; span: Span }
  /**
   * 编号捕获组：所有括号都按左括号在源码中出现的次序从 1 编号
   * （外层先于内层，与递归下降遇到 '(' 的顺序一致）。
   * 整串实验的 NFA/回溯引擎把它当作透明节点；查找替换引擎据此记录组范围。
   */
  | { kind: 'capture'; index: number; child: AstNode; span: Span };

/** 捕获组在表达式源码中的编号信息（位置为 UTF-16 下标）。 */
export interface GroupInfo {
  /** 组号，从 1 开始。 */
  index: number;
  /** 左括号 '(' 的位置。 */
  openPos: number;
  /** 右括号 ')' 的位置。 */
  closePos: number;
}

export interface CharRange {
  /** 闭区间，按 Unicode 码点；lo <= hi，由解析器保证递增。 */
  lo: number;
  hi: number;
  /** 该边界在表达式源码中的 UTF-16 位置，便于 UI 定位。 */
  loPos: number;
  hiPos: number;
}

export interface Span {
  start: number;
  end: number;
}

export interface ParseError {
  message: string;
  /** 出错位置（UTF-16 下标），用于在编辑器中精确标红。 */
  pos: number;
  /** 错误分类，UI 可据此给出针对性的修复提示。 */
  code:
    | 'lone-surrogate'
    | 'dangling-escape'
    | 'bad-escape'
    | 'reversed-range'
    | 'empty-class'
    | 'unclosed-class'
    | 'unclosed-group'
    | 'quantifier-target'
    | 'consecutive-quantifier'
    | 'extra-paren'
    | 'empty-alt-atom';
}

/** 一次匹配使用的引擎策略。 */
export type EngineKind = 'backtrack' | 'nfa';

/** 单条迁移的触发条件。null 表示 epsilon（零长）迁移。 */
export type Guard = CharTest | null;

export interface CharTest {
  /** 展示用标签，例如字面量 a、点号 . 或区间 [a-z]。 */
  label: string;
  /** 真正的判定函数；点号对换行也返回 true。 */
  test: (cp: number) => boolean;
  /** 对应 AST 节点源码区间，供界面联动高亮。 */
  span: Span;
}

/** Thompson NFA 的一个状态（程序状态）。 */
export interface NfaState {
  id: number;
  /** 出边；epsilon 边 guard 为 null。 */
  transitions: { to: number; guard: Guard }[];
  /** 该状态由哪个 AST 节点生成，界面联动源码片段时使用。 */
  origin: Span;
}

export interface Nfa {
  states: NfaState[];
  start: number;
  accept: number;
}

/** 追踪事件：单步执行的最小可检查单位。 */
export interface TraceEvent {
  /** 事件序号，从 0 开始。 */
  seq: number;
  /** 当前输入位置（码点下标，0..codepoints.length）。 */
  pos: number;
  /** 事件类型，见各引擎实现。 */
  type: string;
  /** 人类可读的说明。 */
  detail: string;
  /** 本事件涉及的程序状态（NFA 状态 id 或回溯机配置 id）。 */
  states: number[];
  /** 本事件之后同时存活的配置数量（回溯机为存活栈深度，NFA 为去重后活跃状态数）。 */
  liveConfigs: number;
  /** 本事件之后真实存活的候选程序状态（回溯机为栈上状态序列，NFA 为去重活跃集合），单步时直接展示。 */
  candidates: number[];
  /** 本事件消费的码点；未消费为 null。 */
  consumedCp: number | null;
  /** 关联的源码区间，用于编辑器联动。 */
  span: Span | null;
}

export interface MatchBudget {
  /** 最多记录/执行的事件数，超出后明确报告“尚未完成”。 */
  maxEvents: number;
  /** 回溯机最多展开的候选配置数。 */
  maxExpansions: number;
}

export const DEFAULT_BUDGET: MatchBudget = {
  maxEvents: 20000,
  maxExpansions: 50000,
};

export type MatchVerdict = 'match' | 'reject' | 'budget';

export interface MatchResult {
  verdict: MatchVerdict;
  /** 完整事件流（受预算截断）。 */
  events: TraceEvent[];
  /** 候选配置展开总次数。 */
  expansions: number;
  /** 整个执行过程中同时存活配置的峰值。 */
  peakConfigs: number;
  /** 输入码点总数。 */
  inputLength: number;
  engine: EngineKind;
  /** verdict 为 budget 时的说明。 */
  budgetNote?: string;
  /** 拒绝时给出最后停在的输入位置与原因摘要。 */
  rejectAt?: number;
  rejectReason?: string;
}

// ---------- 带编号捕获的查找与替换 ----------

/** 捕获值：码点半开区间 [start,end)。start===end 表示“参与了但捕获空串”。 */
export interface CaptureRange {
  start: number;
  end: number;
}

/**
 * 一个组在某次命中里的状态：
 * - null：未参与（本轮/本分支没有经过该组，或被重复体新一轮清空）；
 * - {start,end}：参与并捕获了对应码点区间（允许 start===end 的空串捕获）。
 */
export type CaptureSlot = CaptureRange | null;

/** 优先路径上的一个决策点（用于决策链展示与重放）。 */
export interface DecisionStep {
  seq: number;
  kind: 'alt' | 'repeat';
  /** 所属 AST 节点的源码区间，重放时据此对齐同一节点的决策。 */
  nodeKey: string;
  span: Span;
  detail: string;
  /** alt：实际选择的分支下标（0 起，左支为 0）。 */
  chosen?: number;
  total?: number;
  /** repeat：量词符号。 */
  op?: '*' | '+' | '?';
  /** repeat：'enter-body' 表示进入新一轮体尝试；'stop' 表示结束重复、交后续。 */
  phase?: 'enter-body' | 'stop';
  /** enter-body 时是第几轮（从 1 起）；stop 时是实际完成的轮数。 */
  iteration?: number;
}

/** 单次命中搜索过程中的捕获向量/决策代价计量（教学展示用）。 */
export interface FindCost {
  /** 该次“找下一个命中”的 DFS 节点访问/展开次数。 */
  expansions: number;
  /** 产生新捕获向量的次数（每次写组或清空组都不可变复制整向量）。 */
  vectorCopies: number;
  /** 累计被复制的捕获槽位数（向量长度 × 复制次数）。 */
  slotsCopied: number;
  /** 捕获提交次数（组节点成功绑定区间）。 */
  slotWrites: number;
  /** 重复体每轮开始清空体内组的槽位次数。 */
  slotClears: number;
  /** 胜利决策链步数。 */
  chainLength: number;
  /** 为找到该命中而尝试过的起点码点数（含最终成功起点）。 */
  startPositionsTried: number;
}

/** 一个查找命中：整段范围 + 各组三态值 + 优先决策链与代价。 */
export interface MatchHit {
  /** 全局序号，从 0 开始，也是排除清单使用的稳定键。 */
  ordinal: number;
  /** 命中起点（码点下标，含）。 */
  start: number;
  /** 命中终点（码点下标，不含）；start===end 为顶层零长命中。 */
  end: number;
  /** 命中原文（按 UTF-16 切片得到的 JS 字符串）。 */
  text: string;
  /** 整段命中在源文中的 UTF-16 区间 [start,end)。 */
  matchUtf16: { start: number; end: number };
  /** 长度 groupCount+1；groups[0] 保留为 null，groups[n] 为第 n 组。 */
  groups: CaptureSlot[];
  /** 各组原文：null=未参与；''=捕获空串；其余为组内文本。 */
  groupTexts: (string | null)[];
  /** 各组原文的 UTF-16 区间（未参与为 null），供界面在源文中定位。 */
  groupUtf16: ({ start: number; end: number } | null)[];
  /** 该命中的胜利优先决策链。 */
  chain: DecisionStep[];
  /** 该命中的搜索代价。 */
  cost: FindCost;
}

/** 查找预算：对整轮全局扫描的 DFS 展开总量与命中数量设防。 */
export interface FindBudget {
  /** 整轮扫描允许的 DFS 展开（节点访问）总数，超出即标“未查完”。 */
  maxExpansions: number;
  /** 最多收集的命中数（安全上限），达到后同样按未查完处理。 */
  maxMatches: number;
}

export const DEFAULT_FIND_BUDGET: FindBudget = {
  maxExpansions: 300000,
  maxMatches: 20000,
};

export type FindPatternErrorCode = 'parse' | 'empty-quantifier-body';

/** 查找替换模式的可用性错误（与整串实验的 ParseError 分开，不影响基础实验）。 */
export interface FindPatternError {
  code: FindPatternErrorCode;
  message: string;
  /** 错误在表达式源码中的 UTF-16 位置（定位用）。 */
  pos: number;
  /** 可选的区间末端。 */
  end?: number;
}

export interface FindResult {
  ok: boolean;
  /** 模式不可用于查找替换时的错误。 */
  error?: FindPatternError;
  /** 括号编号总数。 */
  groupCount: number;
  /** 已找到的命中（按起点升序、同起点取优先首路径）。 */
  hits: MatchHit[];
  /** 是否完整扫完整个源文；false 表示预算/上限中断，清单不能当完整替换提交。 */
  complete: boolean;
  /** 中断原因（complete=false 时）。 */
  truncatedReason?: string;
  /** 整轮扫描累计 DFS 展开。 */
  totalExpansions: number;
  /** 整轮扫描累计向量复制次数。 */
  totalVectorCopies: number;
  /** 源文码点总数。 */
  sourceLength: number;
}

/** 替换模板解析后的 token；渲染时组值原样插入，不再二次解释。 */
export type TemplateToken =
  | { kind: 'text'; text: string }
  | { kind: 'group'; index: number; raw: string; pos: number }
  | { kind: 'dollar'; pos: number };

export interface TemplateEval {
  ok: boolean;
  error?: { message: string; pos: number; end: number; code: 'unknown-group' | 'bad-dollar' };
  tokens?: TemplateToken[];
  /** 模板中引用到的最大组号（用于提示）。 */
  maxReferenced?: number;
}
