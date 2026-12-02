// 递归下降解析器。
// 语法（优先级从低到高：选择 < 连接 < 量词）：
//   expr    := alt
//   alt     := concat ('|' concat)*
//   concat  := quant*                    （空连接 = 空串 ε）
//   quant   := atom ('*' | '+' | '?')*   （连续量词在第二处定位拒绝）
//   atom    := '(' expr ')' | '[' class ']' | '.' | escaped | 字面量码点
// 不支持：取反集合、锚点、反向引用、捕获、{n,m} 量词。
// 所有错误带 UTF-16 位置，孤立代理项、倒序范围、未闭括号、连续量词均定位拒绝。

import type { AstNode, CharRange, GroupInfo, ParseError, Span } from './types';
import { isHighSurrogate, isLowSurrogate } from './utf';

export interface ParseOutcome {
  ok: boolean;
  ast?: AstNode;
  error?: ParseError;
  /** 全部捕获组，按左括号出现次序编号（index 从 1 起）。 */
  groups: GroupInfo[];
}

const ESCAPABLE = new Set(['.', '*', '+', '?', '(', ')', '|', '[', ']', '\\']);
// 字符集合内部，- 与 ] 也是元字符，允许转义。
const CLASS_ESCAPABLE = new Set([...ESCAPABLE, '-']);

class Parser {
  private readonly src: string;
  private pos = 0;
  /** 已遇到的捕获组；在消费左括号时按出现次序分配编号。 */
  private readonly groups: GroupInfo[] = [];
  private nextGroup = 1;

  constructor(src: string) {
    this.src = src;
  }

  parse(): ParseOutcome {
    try {
      const ast = this.parseAlt(0);
      if (this.pos < this.src.length) {
        // 只可能是多余的右括号。
        return this.fail({
          message: `存在无法匹配的右括号 ")"`,
          pos: this.pos,
          code: 'extra-paren',
        });
      }
      return { ok: true, ast, groups: this.groups };
    } catch (e) {
      if (e instanceof LocatedError) return { ok: false, error: e.error, groups: [] };
      throw e;
    }
  }

  // ---- 词法：读下一个码点（代理对合并，孤立代理直接报错） ----
  private peekCp(): { cp: number; start: number; len: number } | null {
    if (this.pos >= this.src.length) return null;
    const start = this.pos;
    const u = this.src.charCodeAt(this.pos);
    if (isHighSurrogate(u)) {
      if (this.pos + 1 < this.src.length && isLowSurrogate(this.src.charCodeAt(this.pos + 1))) {
        const cp =
          0x10000 + ((u - 0xd800) << 10) + (this.src.charCodeAt(this.pos + 1) - 0xdc00);
        return { cp, start, len: 2 };
      }
      throw new LocatedError({
        message: '表达式中存在孤立的高代理项，无法构成完整 Unicode 标量',
        pos: start,
        code: 'lone-surrogate',
      });
    }
    if (isLowSurrogate(u)) {
      throw new LocatedError({
        message: '表达式中存在孤立的低代理项，无法构成完整 Unicode 标量',
        pos: start,
        code: 'lone-surrogate',
      });
    }
    return { cp: u, start, len: 1 };
  }

  private fail(error: ParseError): ParseOutcome {
    return { ok: false, error, groups: [] };
  }

  // ---- 语法层 ----
  private parseAlt(openPos: number): AstNode {
    const start = this.pos;
    const options: AstNode[] = [this.parseConcat()];
    const barPositions: number[] = [];
    while (this.peekChar() === '|') {
      barPositions.push(this.pos);
      this.pos += 1;
      options.push(this.parseConcat());
    }
    const span: Span = { start, end: this.pos };
    if (options.length === 1) return options[0];
    // 记录 | 位置到节点上（挂在 span 之外的元信息通过 detail 不必要，UI 可自行扫描源码）。
    void barPositions;
    void openPos;
    return { kind: 'alt', options, span };
  }

  private parseConcat(): AstNode {
    const start = this.pos;
    const children: AstNode[] = [];
    for (;;) {
      const c = this.peekChar();
      if (c === null || c === '|' || c === ')') break;
      children.push(this.parseQuant());
    }
    const span: Span = { start, end: this.pos };
    if (children.length === 0) return { kind: 'empty', span };
    if (children.length === 1) return children[0];
    return { kind: 'concat', children, span };
  }

  private parseQuant(): AstNode {
    const atomStart = this.pos;
    let node = this.parseAtom();
    // 量词可重复书写，但第二个量词必须被拒绝，且定位在第二个量词处。
    let quantCount = 0;
    while (this.peekChar() === '*' || this.peekChar() === '+' || this.peekChar() === '?') {
      quantCount += 1;
      if (quantCount >= 2) {
        throw new LocatedError({
          message: '连续量词不允许：一个原子只能带一个后缀量词',
          pos: this.pos,
          code: 'consecutive-quantifier',
        });
      }
      const op = this.peekChar() as '*' | '+' | '?';
      const opPos = this.pos;
      this.pos += 1;
      node = { kind: 'repeat', child: node, op, span: { start: atomStart, end: opPos + 1 } };
    }
    return node;
  }

  private parseAtom(): AstNode {
    const tok = this.peekCp();
    if (tok === null) {
      throw new LocatedError({
        message: '此处期望一个原子（字面量、.、集合或括号），但表达式已经结束',
        pos: this.pos,
        code: 'empty-alt-atom',
      });
    }
    const start = tok.start;
    if (tok.cp === 0x28 /* ( */) {
      // 左括号一出现就按次序领号：外层先编号，随后递归解析到的内层依次编号。
      const index = this.nextGroup++;
      const openPos = start;
      this.groups.push({ index, openPos, closePos: -1 });
      this.pos += 1;
      const inner = this.parseAlt(this.pos);
      if (this.peekChar() !== ')') {
        throw new LocatedError({
          message: '括号未闭合：缺少对应的 ")"',
          pos: this.pos,
          code: 'unclosed-group',
        });
      }
      const closePos = this.pos;
      const end = this.pos + 1;
      this.pos += 1;
      const group = this.groups[index - 1];
      if (group) group.closePos = closePos;
      // 捕获节点保留内部表达式自己的 span；capture.span 覆盖整对括号，供界面联动。
      return { kind: 'capture', index, child: inner, span: { start, end } };
    }
    if (tok.cp === 0x5b /* [ */) {
      return this.parseClass();
    }
    if (tok.cp === 0x2e /* . */) {
      this.pos += 1;
      return { kind: 'dot', span: { start, end: start + 1 } };
    }
    if (tok.cp === 0x5c /* \ */) {
      return this.parseEscape(start);
    }
    if (tok.cp === 0x29 /* ) */) {
      throw new LocatedError({
        message: '存在无法匹配的右括号 ")"',
        pos: start,
        code: 'extra-paren',
      });
    }
    if (tok.cp === 0x2a || tok.cp === 0x2b || tok.cp === 0x3f /* * + ? */) {
      throw new LocatedError({
        message: `量词 "${String.fromCodePoint(tok.cp)}" 前面没有可作用的原子`,
        pos: start,
        code: 'quantifier-target',
      });
    }
    // 普通 Unicode 标量字面量。
    this.pos += tok.len;
    return { kind: 'char', cp: tok.cp, span: { start, end: this.pos } };
  }

  private parseEscape(backslashPos: number, allow: Set<string> = ESCAPABLE): AstNode {
    // 当前字符是反斜杠。
    const next = this.peekCpAt(this.pos + 1);
    if (next === null) {
      throw new LocatedError({
        message: '转义符 "\\" 后没有字符',
        pos: this.pos,
        code: 'dangling-escape',
      });
    }
    if (next.lone) {
      throw new LocatedError({
        message: '转义符后是孤立代理项，不是合法的 Unicode 标量',
        pos: next.start,
        code: 'lone-surrogate',
      });
    }
    if (!allow.has(String.fromCodePoint(next.cp))) {
      throw new LocatedError({
        message: `不支持的转义 "\\${String.fromCodePoint(next.cp)}"：仅可转义元字符 . * + ? ( ) | [ ] \\${
          allow === CLASS_ESCAPABLE ? ' -' : ''
        }`,
        pos: next.start,
        code: 'bad-escape',
      });
    }
    this.pos = next.start + next.len;
    return { kind: 'char', cp: next.cp, span: { start: backslashPos, end: this.pos } };
  }

  private parseClass(): AstNode {
    const start = this.pos; // '['
    this.pos += 1;
    const ranges: CharRange[] = [];
    let pending: { cp: number; pos: number; end: number } | null = null;
    let sawAny = false;

    const flushPending = () => {
      if (pending !== null) {
        ranges.push({ lo: pending.cp, hi: pending.cp, loPos: pending.pos, hiPos: pending.end });
        pending = null;
      }
    };

    for (;;) {
      const tok = this.peekCp();
      if (tok === null) {
        throw new LocatedError({
          message: '字符集合未闭合：缺少对应的 "]"',
          pos: this.pos,
          code: 'unclosed-class',
        });
      }
      if (!sawAny && tok.cp === 0x5d /* ] */) {
        // [] 直接定位为空集合；本语法要求集合非空。
        throw new LocatedError({
          message: '字符集合不能为空：[] 不表示“空集”，请至少放入一个字符或范围',
          pos: tok.start,
          code: 'empty-class',
        });
      }
      if (tok.cp === 0x5d /* ] */ && sawAny) {
        flushPending();
        this.pos += 1;
        if (ranges.length === 0) {
          throw new LocatedError({
            message: '字符集合不能为空：[] 不表示“空集”，请至少放入一个字符或范围',
            pos: start,
            code: 'empty-class',
          });
        }
        return { kind: 'class', ranges, span: { start, end: this.pos } };
      }
      sawAny = true;
      // 集合内部：转义元字符、字面量；未转义的 - 才是范围连接符。
      let cp: number;
      let itemPos: number;
      let itemEnd: number;
      let escaped = false;
      if (tok.cp === 0x5c /* \ */) {
        const esc = this.parseEscape(tok.start, CLASS_ESCAPABLE);
        if (esc.kind !== 'char') throw new Error('内部错误：转义应产生 char 节点');
        cp = esc.cp;
        itemPos = tok.start;
        itemEnd = esc.span.end;
        escaped = true;
      } else if (tok.cp === 0x5e /* ^ */) {
        throw new LocatedError({
          message: '本实验台不支持取反集合 "[^...]"',
          pos: tok.start,
          code: 'bad-escape',
        });
      } else {
        cp = tok.cp;
        itemPos = tok.start;
        itemEnd = tok.start + tok.len;
        this.pos += tok.len;
      }

      if (cp === 0x2d /* - */ && !escaped) {
        if (pending === null) {
          // 前无操作数：当作普通字面量 '-'（非空集合中的常见宽容写法，仍在受限语法内）。
          ranges.push({ lo: 0x2d, hi: 0x2d, loPos: itemPos, hiPos: itemPos + 1 });
          continue;
        }
        const lo = pending;
        const dashPos = itemPos;
        const hiTok = this.peekCp();
        if (hiTok === null) {
          throw new LocatedError({
            message: '范围 "-" 后缺少右端字符，且集合未闭合',
            pos: this.pos,
            code: 'unclosed-class',
          });
        }
        if (hiTok.cp === 0x5d) {
          // a-] ：把 '-' 当字面量，pending 的 a 也落盘，] 下一轮处理。
          ranges.push({ lo: lo.cp, hi: lo.cp, loPos: lo.pos, hiPos: lo.end });
          ranges.push({ lo: 0x2d, hi: 0x2d, loPos: dashPos, hiPos: dashPos + 1 });
          pending = null;
          continue;
        }
        let hiCp: number;
        let hiPos: number;
        if (hiTok.cp === 0x5c) {
          const esc = this.parseEscape(hiTok.start, CLASS_ESCAPABLE);
          if (esc.kind !== 'char') throw new Error('内部错误');
          hiCp = esc.cp;
          hiPos = esc.span.end; // 区间右端覆盖整个 \x 转义
        } else {
          hiCp = hiTok.cp;
          hiPos = hiTok.start + hiTok.len;
          this.pos += hiTok.len;
        }
        if (hiCp < lo.cp) {
          throw new LocatedError({
            message: `倒序范围拒绝：${cpStr(lo.cp)}-${cpStr(hiCp)} 的左端码点大于右端`,
            pos: dashPos,
            code: 'reversed-range',
          });
        }
        ranges.push({
          lo: lo.cp,
          hi: hiCp,
          loPos: lo.pos,
          hiPos: hiPos + cpLen(hiCp),
        });
        pending = null;
      } else {
        flushPending();
        pending = { cp, pos: itemPos, end: itemEnd };
      }
    }
  }

  private peekChar(): string | null {
    if (this.pos >= this.src.length) return null;
    return this.src[this.pos];
  }

  private peekCpAt(from: number): { cp: number; start: number; len: number; lone: boolean } | null {
    if (from >= this.src.length) return null;
    const u = this.src.charCodeAt(from);
    if (isHighSurrogate(u)) {
      if (from + 1 < this.src.length && isLowSurrogate(this.src.charCodeAt(from + 1))) {
        const cp =
          0x10000 + ((u - 0xd800) << 10) + (this.src.charCodeAt(from + 1) - 0xdc00);
        return { cp, start: from, len: 2, lone: false };
      }
      return { cp: u, start: from, len: 1, lone: true };
    }
    if (isLowSurrogate(u)) return { cp: u, start: from, len: 1, lone: true };
    return { cp: u, start: from, len: 1, lone: false };
  }
}

class LocatedError extends Error {
  constructor(public readonly error: ParseError) {
    super(error.message);
  }
}

function cpLen(cp: number): number {
  return cp > 0xffff ? 2 : 1;
}

function cpStr(cp: number): string {
  return cp > 0x20 && cp < 0x7f ? String.fromCodePoint(cp) : 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
}

export function parse(src: string): ParseOutcome {
  return new Parser(src).parse();
}
