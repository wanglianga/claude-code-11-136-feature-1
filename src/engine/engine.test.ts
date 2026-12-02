import { describe, expect, it } from 'vitest';
import { compile, parse, runMatch, toCodePoints, cpPosToUtf16, utf16ToCpPos } from './index';
import { DEFAULT_BUDGET } from './types';

// ---------- 解析：合法语法 ----------
describe('解析器：合法语法', () => {
  it('空表达式解析为空串节点', () => {
    const r = parse('');
    expect(r.ok).toBe(true);
    expect(r.ast?.kind).toBe('empty');
  });

  it('空连接与选择中的空分支表示空串', () => {
    expect(parse('a|').ok).toBe(true);
    expect(parse('|a').ok).toBe(true);
    expect(parse('()').ok).toBe(true);
    expect(parse('(a|)b').ok).toBe(true);
  });

  it('支持转义元字符与括号分组', () => {
    expect(parse('\\(a\\)\\.\\*').ok).toBe(true);
    expect(parse('(ab|c)d+').ok).toBe(true);
    expect(parse('[a\\-\\]]+').ok).toBe(true);
  });

  it('非空集合与递增范围（含码点边界）', () => {
    expect(parse('[a-z]').ok).toBe(true);
    expect(parse('[a-a]').ok).toBe(true); // 单码点范围合法
    expect(parse('[😀-😎]').ok).toBe(true); // 辅助平面范围
    expect(parse('[abc-]').ok).toBe(true); // 尾部 - 作字面量
  });
});

// ---------- 解析：定位拒绝 ----------
describe('解析器：错误定位拒绝', () => {
  const cases: { src: string; code: string }[] = [
    { src: 'a**', code: 'consecutive-quantifier' },
    { src: 'a+?', code: 'consecutive-quantifier' },
    { src: '*abc', code: 'quantifier-target' },
    { src: 'ab)', code: 'extra-paren' },
    { src: '(ab', code: 'unclosed-group' },
    { src: '[ab', code: 'unclosed-class' },
    { src: '[]', code: 'empty-class' },
    { src: '[z-a]', code: 'reversed-range' },
    { src: 'a\\', code: 'dangling-escape' },
    { src: '\\d', code: 'bad-escape' }, // 不支持 \d 这类转义
    { src: '[^a]', code: 'bad-escape' }, // 不支持取反集合
  ];
  for (const { src, code } of cases) {
    it(`${src} -> ${code}`, () => {
      const r = parse(src);
      expect(r.ok).toBe(false);
      expect(r.error?.code).toBe(code);
      expect(typeof r.error?.pos).toBe('number');
    });
  }

  it('连续量词定位在第二个量词处', () => {
    const r = parse('ab+*');
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('consecutive-quantifier');
    expect(r.error?.pos).toBe(3); // 第二个量词 * 的下标
  });

  it('倒序范围定位在连字符处', () => {
    const r = parse('[z-a]');
    expect(r.error?.pos).toBe(2);
  });

  it('孤立代理项被拒绝（高/低代理）', () => {
    const loneHigh = 'a' + String.fromCharCode(0xd800) + 'b';
    const loneLow = 'a' + String.fromCharCode(0xdfff) + 'b';
    expect(parse(loneHigh).error?.code).toBe('lone-surrogate');
    expect(parse(loneLow).error?.code).toBe('lone-surrogate');
    // 成对代理是合法的辅助平面字面量
    expect(parse('😀').ok).toBe(true);
  });
});

// ---------- UTF 码点与映射 ----------
describe('Unicode 码点推进与 UTF-16 映射', () => {
  it('一个表情只算一个码点，占两个 UTF-16 码元', () => {
    const pts = toCodePoints('a😀b');
    expect(pts.map((p) => p.cp)).toEqual([0x61, 0x1f600, 0x62]);
    expect(pts[1].utf16Start).toBe(1);
    expect(pts[1].utf16End).toBe(3);
  });

  it('孤立代理项被标记 lone', () => {
    const pts = toCodePoints('a' + String.fromCharCode(0xd800));
    expect(pts[1].lone).toBe(true);
  });

  it('码点位置与 UTF-16 位置双向映射', () => {
    const pts = toCodePoints('a😀b');
    expect(cpPosToUtf16(pts, 0)).toBe(0);
    expect(cpPosToUtf16(pts, 1)).toBe(1);
    expect(cpPosToUtf16(pts, 2)).toBe(3);
    expect(cpPosToUtf16(pts, 3)).toBe(4); // 结束边界
    expect(utf16ToCpPos(pts, 0)).toBe(0);
    expect(utf16ToCpPos(pts, 1)).toBe(1);
    expect(utf16ToCpPos(pts, 2)).toBe(1); // 代理对内部归到该码点
    expect(utf16ToCpPos(pts, 3)).toBe(2);
  });
});

// ---------- 两路引擎共同行为 ----------
const engines = ['backtrack', 'nfa'] as const;

describe.each(engines)('引擎 %s：题目指定用例', (engine) => {
  const run = (pattern: string, input: string, budget = DEFAULT_BUDGET) => {
    const c = compile(pattern);
    expect(c.ok).toBe(true);
    return runMatch(c.compiled!, input, engine, budget);
  };
  const isMatch = (pattern: string, input: string) => run(pattern, input).verdict === 'match';

  it('(a?)* 匹配空串', () => {
    expect(isMatch('(a?)*', '')).toBe(true);
  });

  it('(a?)* 匹配非空 a 串', () => {
    expect(isMatch('(a?)*', 'a')).toBe(true);
    expect(isMatch('(a?)*', 'aaa')).toBe(true);
  });

  it('(a?)* 拒绝含其他字符的输入', () => {
    expect(isMatch('(a?)*', 'b')).toBe(false);
    expect(isMatch('(a?)*', 'ab')).toBe(false);
  });

  it('空闭包回环必须终止且单步可检查', () => {
    const r = run('(a?)*', 'aaa');
    expect(['match', 'reject', 'budget']).toContain(r.verdict);
    expect(r.verdict).toBe('match');
    // 事件序号连续
    r.events.forEach((e, i) => expect(e.seq).toBe(i));
  });

  it('范围边界：[a-c] 接受 a/b/c，拒绝 d', () => {
    expect(isMatch('[a-c]', 'a')).toBe(true);
    expect(isMatch('[a-c]', 'b')).toBe(true);
    expect(isMatch('[a-c]', 'c')).toBe(true);
    expect(isMatch('[a-c]', 'd')).toBe(false);
    expect(isMatch('[a-c]', 'aa')).toBe(false); // 单字符集合 + 整串判断
  });

  it('点号包括换行', () => {
    expect(isMatch('a.b', 'a\nb')).toBe(true);
    expect(isMatch('.*', 'line1\nline2')).toBe(true);
  });

  it('转义括号按字面量匹配', () => {
    expect(isMatch('\\(a\\)', '(a)')).toBe(true);
    expect(isMatch('\\(a\\)', 'a')).toBe(false);
  });

  it('只判断整串归属，不做子串查找', () => {
    expect(isMatch('abc', 'xabc')).toBe(false);
    expect(isMatch('abc', 'abcx')).toBe(false);
    expect(isMatch('abc', 'abc')).toBe(true);
  });

  it('一个表情是一个字符：😀+ 对两个表情匹配、对半个不匹配', () => {
    expect(isMatch('😀+', '😀😀')).toBe(true);
    const half = '😀' + String.fromCharCode(0xd800); // 后跟孤立代理
    expect(isMatch('😀+', half)).toBe(false);
  });

  it('选择、连接、量词优先级正确', () => {
    expect(isMatch('ab|c', 'ab')).toBe(true);
    expect(isMatch('ab|c', 'c')).toBe(true);
    expect(isMatch('ab|c', 'ac')).toBe(false);
    expect(isMatch('a(b|c)d', 'acd')).toBe(true);
    expect(isMatch('a?b+', 'bbb')).toBe(true);
    expect(isMatch('a?b+', 'ab')).toBe(true);
  });

  it('空串表达式只匹配空输入', () => {
    expect(isMatch('', '')).toBe(true);
    expect(isMatch('', 'x')).toBe(false);
  });

  it('错误恢复：语法错误时不产生编译产物', () => {
    const c = compile('a**');
    expect(c.ok).toBe(false);
    expect(c.compiled).toBeUndefined();
  });
});

// ---------- (a|aa)*b 对照实验 ----------
describe('(a|aa)*b：两路均拒绝全 a 串并给出指标', () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8])('n=%d 个 a：两路结论一致为不匹配', (n) => {
    const input = 'a'.repeat(n);
    const c = compile('(a|aa)*b');
    expect(c.ok).toBe(true);
    const bt = runMatch(c.compiled!, input, 'backtrack');
    const nfa = runMatch(c.compiled!, input, 'nfa');
    expect(bt.verdict).toBe('reject');
    expect(nfa.verdict).toBe('reject');
    expect(bt.peakConfigs).toBeGreaterThan(0);
    expect(nfa.peakConfigs).toBeGreaterThan(0);
  });

  it('回溯机为歧义前缀反复展开（指数级），NFA 合并尝试后仅线性增长', () => {
    const c = compile('(a|aa)*b');
    const bt6 = runMatch(c.compiled!, 'aaaaaa', 'backtrack');
    const nfa6 = runMatch(c.compiled!, 'aaaaaa', 'nfa');
    const bt12 = runMatch(c.compiled!, 'a'.repeat(12), 'backtrack');
    const nfa12 = runMatch(c.compiled!, 'a'.repeat(12), 'nfa');

    // 同一输入下，回溯机反复试探 (a|aa) 的不同切分，展开量已明显超过合并后的 NFA。
    expect(bt6.expansions).toBeGreaterThan(nfa6.expansions);

    // n 翻倍时：回溯机展开量成倍（指数）增长；NFA 仅按字符数线性增长。
    expect(bt12.expansions).toBeGreaterThan(bt6.expansions * 4);
    expect(nfa12.expansions).toBeLessThanOrEqual(nfa6.expansions * 2 + 1);

    // 回溯机同一时刻只保留栈上的候选（峰值远小于累计展开量）；
    // NFA 持有的活跃集合大小有界，不随输入增长。
    expect(bt12.peakConfigs).toBeLessThan(bt12.expansions / 20);
    expect(nfa12.peakConfigs).toBe(nfa6.peakConfigs);
  });

  it('预算耗尽时明确报告尚未完成，而不是偷偷给布尔值', () => {
    const c = compile('(a|aa)*b');
    const r = runMatch(c.compiled!, 'aaaaaaaaaa', 'backtrack', {
      maxEvents: 50,
      maxExpansions: 50,
    });
    expect(r.verdict).toBe('budget');
    expect(r.budgetNote).toBeTruthy();
    expect(r.events.length).toBeLessThanOrEqual(50);
  });
});

// ---------- 两路随机等价性 ----------
describe('两路引擎等价性', () => {
  const patterns = ['', 'a', 'ab|a', 'a*', 'a+', 'a?', '(a|aa)*b', '(a?)*', 'a.b', '[a-c]+', '(ab|a)*c?'];
  const inputs = ['', 'a', 'aa', 'aaa', 'aaaa', 'b', 'ab', 'aab', 'aaaab', 'ac', 'a\nb', 'c', 'ababc'];
  for (const p of patterns) {
    for (const input of inputs) {
      it(`/${p}/ vs ${JSON.stringify(input)}`, () => {
        const c = compile(p);
        expect(c.ok).toBe(true);
        const bt = runMatch(c.compiled!, input, 'backtrack').verdict;
        const nfa = runMatch(c.compiled!, input, 'nfa').verdict;
        expect(bt).toBe(nfa);
      });
    }
  }
});
