// NFA 分层布局：以起点做有向 BFS 取最短距离作为层（回边自然指向更早的层），
// 同层节点纵向排开；epsilon 回环画成弧形曲线。

import type { Nfa } from '../engine/types';

export interface NfaLayout {
  positions: Map<number, { x: number; y: number }>;
  width: number;
  height: number;
  layers: number[][];
}

const LAYER_GAP = 150;
const ROW_GAP = 84;
const MARGIN_X = 70;
const MARGIN_Y = 48;

export function layoutNfa(nfa: Nfa): NfaLayout {
  // 有向 BFS 求最短层号。
  const layer = new Map<number, number>();
  layer.set(nfa.start, 0);
  const queue = [nfa.start];
  while (queue.length > 0) {
    const s = queue.shift()!;
    for (const e of nfa.states[s].transitions) {
      if (!layer.has(e.to)) {
        layer.set(e.to, (layer.get(s) ?? 0) + 1);
        queue.push(e.to);
      }
    }
  }
  const maxLayer = Math.max(...layer.values());
  const layers: number[][] = Array.from({ length: maxLayer + 1 }, () => []);
  for (const [s, l] of layer) layers[l].push(s);
  for (const arr of layers) arr.sort((a, b) => a - b);

  const positions = new Map<number, { x: number; y: number }>();
  layers.forEach((arr, l) => {
    arr.forEach((s, i) => {
      positions.set(s, {
        x: MARGIN_X + l * LAYER_GAP,
        y: MARGIN_Y + i * ROW_GAP,
      });
    });
  });

  const width = MARGIN_X * 2 + maxLayer * LAYER_GAP;
  const maxRows = Math.max(...layers.map((a) => a.length));
  const height = MARGIN_Y * 2 + Math.max(0, maxRows - 1) * ROW_GAP;
  return { positions, width, height, layers };
}
