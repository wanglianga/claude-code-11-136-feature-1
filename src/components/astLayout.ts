// AST 树形布局：叶子按序分配 x，内部节点取子节点中点；深度即层数。

import type { AstNode } from '../engine/types';
import { cpLabel } from '../engine/utf';

export interface AstLayoutNode {
  key: string;
  node: AstNode;
  label: string;
  x: number;
  y: number;
  depth: number;
  parent: string | null;
}

const X_GAP = 34;
const Y_GAP = 78;
const NODE_W = 92;

function nodeLabel(node: AstNode): string {
  switch (node.kind) {
    case 'empty':
      return 'ε 空串';
    case 'char':
      return `字面量 ${cpLabel(node.cp)}`;
    case 'dot':
      return '点号 .';
    case 'class':
      return (
        '集合 [' +
        node.ranges
          .map((r) => (r.lo === r.hi ? cpLabel(r.lo) : `${cpLabel(r.lo)}-${cpLabel(r.hi)}`))
          .join('') +
        ']'
      );
    case 'concat':
      return '连接';
    case 'alt':
      return '选择 |';
    case 'repeat':
      return `重复 ${node.op}`;
    case 'capture':
      return `捕获 #${node.index}`;
  }
}

export function layoutAst(root: AstNode): { nodes: AstLayoutNode[]; width: number; height: number; links: { from: string; to: string }[] } {
  const nodes: AstLayoutNode[] = [];
  const links: { from: string; to: string }[] = [];
  let leafCounter = 0;
  let idCounter = 0;

  const walk = (node: AstNode, depth: number, parent: string | null): { key: string; x: number } => {
    // 进入即分配唯一 id：不能用 nodes.length，因为节点在递归返回后才入列。
    const key = (idCounter++).toString();
    const childKeys: string[] = [];
    let x = 0;
    const kids: AstNode[] =
      node.kind === 'concat'
        ? node.children
        : node.kind === 'alt'
          ? node.options
          : node.kind === 'repeat'
            ? [node.child]
            : node.kind === 'capture'
              ? [node.child]
              : [];
    if (kids.length === 0) {
      x = leafCounter * X_GAP;
      leafCounter += 1;
    } else {
      const xs: number[] = [];
      for (const k of kids) {
        const r = walk(k, depth + 1, key);
        childKeys.push(r.key);
        xs.push(r.x);
      }
      x = (Math.min(...xs) + Math.max(...xs)) / 2;
    }
    nodes.push({ key, node, label: nodeLabel(node), x, y: depth * Y_GAP, depth, parent });
    for (const c of childKeys) links.push({ from: key, to: c });
    return { key, x };
  };

  walk(root, 0, null);

  const minX = Math.min(...nodes.map((n) => n.x));
  for (const n of nodes) n.x -= minX;
  const width = Math.max(...nodes.map((n) => n.x)) + NODE_W;
  const height = Math.max(...nodes.map((n) => n.y)) + 64;
  return { nodes, width, height, links };
}
