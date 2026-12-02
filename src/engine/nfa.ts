// Thompson 构造：把 AST 编成带 epsilon 边的 NFA。
// 每个状态记录来源 AST 的源码区间，界面可据此联动高亮。

import type { AstNode, CharTest, Guard, Nfa, NfaState, Span } from './types';
import { cpLabel, isSurrogate } from './utf';

interface Fragment {
  start: number;
  accept: number;
}

export class NfaBuilder {
  readonly states: NfaState[] = [];

  private addState(origin: Span): number {
    const id = this.states.length;
    this.states.push({ id, transitions: [], origin });
    return id;
  }

  private addEdge(from: number, to: number, guard: Guard): void {
    this.states[from].transitions.push({ to, guard });
  }

  build(ast: AstNode): Nfa {
    const f = this.gen(ast);
    return { states: this.states, start: f.start, accept: f.accept };
  }

  private gen(node: AstNode): Fragment {
    switch (node.kind) {
      case 'capture': {
        // 整串实验不关心捕获值：捕获组对 NFA 而言就是其内部表达式。
        return this.gen(node.child);
      }
      case 'empty': {
        // 空串：单个状态既是起点也是接受态。
        const s = this.addState(node.span);
        return { start: s, accept: s };
      }
      case 'char': {
        const cp = node.cp;
        const test: CharTest = {
          label: cpLabel(cp),
          test: (c) => c === cp,
          span: node.span,
        };
        return this.consumer(test, node.span);
      }
      case 'dot': {
        // 点号匹配任意 Unicode 标量，包括换行；孤立代理项不是标量，不匹配。
        const test: CharTest = {
          label: '.',
          test: (c) => !isSurrogate(c),
          span: node.span,
        };
        return this.consumer(test, node.span);
      }
      case 'class': {
        const ranges = node.ranges;
        const label = classLabel(node.ranges);
        const test: CharTest = {
          label,
          test: (c) => !isSurrogate(c) && ranges.some((r) => c >= r.lo && c <= r.hi),
          span: node.span,
        };
        return this.consumer(test, node.span);
      }
      case 'concat': {
        let frag = this.gen(node.children[0]);
        for (let i = 1; i < node.children.length; i++) {
          const next = this.gen(node.children[i]);
          this.addEdge(frag.accept, next.start, null);
          frag = { start: frag.start, accept: next.accept };
        }
        return frag;
      }
      case 'alt': {
        const start = this.addState(node.span);
        const accept = this.addState(node.span);
        for (const opt of node.options) {
          const f = this.gen(opt);
          this.addEdge(start, f.start, null);
          this.addEdge(f.accept, accept, null);
        }
        return { start, accept };
      }
      case 'repeat': {
        const inner = this.gen(node.child);
        const start = this.addState(node.span);
        const accept = this.addState(node.span);
        if (node.op === '*') {
          this.addEdge(start, inner.start, null);
          this.addEdge(start, accept, null); // 整轮跳过
          this.addEdge(inner.accept, inner.start, null); // 回环再来一轮
          this.addEdge(inner.accept, accept, null); // 结束重复
        } else if (node.op === '+') {
          this.addEdge(start, inner.start, null); // 至少一轮，无 start->accept
          this.addEdge(inner.accept, inner.start, null);
          this.addEdge(inner.accept, accept, null);
        } else {
          // ?
          this.addEdge(start, inner.start, null);
          this.addEdge(start, accept, null); // 匹配空串
          this.addEdge(inner.accept, accept, null);
        }
        return { start, accept };
      }
    }
  }

  private consumer(test: CharTest, origin: Span): Fragment {
    const start = this.addState(origin);
    const accept = this.addState(origin);
    this.addEdge(start, accept, test);
    return { start, accept };
  }
}

function classLabel(ranges: { lo: number; hi: number }[]): string {
  const parts = ranges.map((r) =>
    r.lo === r.hi ? cpLabel(r.lo) : `${cpLabel(r.lo)}-${cpLabel(r.hi)}`,
  );
  return '[' + parts.join('') + ']';
}

export function buildNfa(ast: AstNode): Nfa {
  return new NfaBuilder().build(ast);
}
