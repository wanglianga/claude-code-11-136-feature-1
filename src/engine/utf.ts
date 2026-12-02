// Unicode 码点级输入处理：
// 匹配按码点推进（一个表情符号是一个码点，而不是两个 UTF-16 码元），
// 同时保留码点下标到编辑器 UTF-16 位置的双向映射。

export interface CodePoint {
  /** Unicode 码点。 */
  cp: number;
  /** 该码点在原始 JS 字符串中的起始 UTF-16 下标。 */
  utf16Start: number;
  /** 结束下标（不含）。BMP 字符长度为 1，辅助平面字符为 2。 */
  utf16End: number;
  /** 是否为孤立代理项（不成对的高/低代理）。 */
  lone: boolean;
}

export function isHighSurrogate(u: number): boolean {
  return u >= 0xd800 && u <= 0xdbff;
}

export function isLowSurrogate(u: number): boolean {
  return u >= 0xdc00 && u <= 0xdfff;
}

export function isSurrogate(u: number): boolean {
  return isHighSurrogate(u) || isLowSurrogate(u);
}

/** 把编辑器文本切成码点流；孤立代理项单独成项并标记 lone。 */
export function toCodePoints(text: string): CodePoint[] {
  const out: CodePoint[] = [];
  const n = text.length;
  let i = 0;
  while (i < n) {
    const u = text.charCodeAt(i);
    if (isHighSurrogate(u)) {
      if (i + 1 < n && isLowSurrogate(text.charCodeAt(i + 1))) {
        const cp = 0x10000 + ((u - 0xd800) << 10) + (text.charCodeAt(i + 1) - 0xdc00);
        out.push({ cp, utf16Start: i, utf16End: i + 2, lone: false });
        i += 2;
      } else {
        // 孤立高代理：保留原始码元，引擎在解析阶段对表达式中的它直接拒绝；
        // 输入文本中的孤立代理按“一个无法被任何合法字符匹配的码元”处理。
        out.push({ cp: u, utf16Start: i, utf16End: i + 1, lone: true });
        i += 1;
      }
    } else if (isLowSurrogate(u)) {
      // 孤立低代理。
      out.push({ cp: u, utf16Start: i, utf16End: i + 1, lone: true });
      i += 1;
    } else {
      out.push({ cp: u, utf16Start: i, utf16End: i + 1, lone: false });
      i += 1;
    }
  }
  return out;
}

/** 码点下标 -> UTF-16 起始下标。pos 允许等于长度（边界位置）。 */
export function cpPosToUtf16(points: CodePoint[], pos: number): number {
  if (pos <= 0) return 0;
  if (pos >= points.length) {
    return points.length === 0 ? 0 : points[points.length - 1].utf16End;
  }
  return points[pos].utf16Start;
}

/** UTF-16 下标 -> 码点下标（落在代理对内部时归到该码点）。 */
export function utf16ToCpPos(points: CodePoint[], utf16: number): number {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].utf16Start < utf16) lo = mid + 1;
    else hi = mid;
  }
  if (lo < points.length && points[lo].utf16Start === utf16) return lo;
  // 落到代理对第二个码元上：回退一个码点。
  if (lo > 0 && points[lo - 1].utf16End > utf16) return lo - 1;
  return Math.max(0, lo - 1);
}

/** 把码点格式化为可读标签（控制码与代理给出 U+XXXX）。 */
export function cpLabel(cp: number): string {
  if (cp < 0x20 || isSurrogate(cp) || cp === 0x7f) {
    return 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
  }
  try {
    return String.fromCodePoint(cp);
  } catch {
    return 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
  }
}

/** 供界面展示输入边界：返回每个码点的显示片段与边界线位置。 */
export function boundaryMarkers(points: CodePoint[]): { label: string; cp: number; lone: boolean }[] {
  return points.map((p) => ({ label: cpLabel(p.cp), cp: p.cp, lone: p.lone }));
}
