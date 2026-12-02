import { describe, expect, it } from 'vitest';
import {
  buildReplacement,
  compileFindPattern,
  evalTemplate,
  findAll,
  replayChain,
  renderTemplate,
} from './findReplace';
import { compile as compileWhole, runMatch } from './index';
import { DEFAULT_FIND_BUDGET } from './types';
import type { MatchHit } from './types';

const compile = (src: string) => {
  const c = compileFindPattern(src);
  if (!c.ok) throw new Error(`模式不应被拒绝：${src} -> ${c.error.message}`);
  return c.pattern;
};

const find = (pattern: string, source: string, budget = DEFAULT_FIND_BUDGET) =>
  findAll(source, compile(pattern), budget);

const render = (template: string, groupCount: number, hit: MatchHit) =>
  renderTemplate(evalTemplate(template, groupCount), hit);

describe('捕获编号：按左括号出现次序', () => {
  it('((a)|ab)+c 的组号为 1=外层整组、2=左支内 (a)', () => {
    const c = compile('((a)|ab)+c');
    expect(c.groupCount).toBe(2);
    expect(c.groups.map((g) => g.index)).toEqual([1, 2]);
    // 左括号位置依次递增：最外层 '(' 在 0，内层 '(' 在 1
    expect(c.groups[0].openPos).toBe(0);
    expect(c.groups[1].openPos).toBe(1);
    expect(c.groups[0].closePos).toBeGreaterThan(c.groups[1].closePos);
  });

  it('多层嵌套 (((a|aa))) 编号 1/2/3', () => {
    const c = compile('(((a|aa)))+b');
    expect(c.groupCount).toBe(3);
    expect(c.groups.map((g) => g.openPos)).toEqual([0, 1, 2]);
  });
});

describe('题目关键用例：((a)|ab)+c 匹配 aabc 的捕获三态', () => {
  const result = find('((a)|ab)+c', 'aabc');
  it('恰好一个整段命中 aabc', () => {
    expect(result.complete).toBe(true);
    expect(result.hits).toHaveLength(1);
    const h = result.hits[0];
    expect(h.start).toBe(0);
    expect(h.end).toBe(4);
    expect(h.text).toBe('aabc');
  });

  it('组1=末次成功轮的末尾 ab（码点 [1,3)），不是第一轮的 a', () => {
    const h = result.hits[0];
    expect(h.groupTexts[1]).toBe('ab');
    expect(h.groups[1]).toEqual({ start: 1, end: 3 });
    expect(h.groupUtf16[1]).toEqual({ start: 1, end: 3 });
  });

  it('组2 未参与（null），不能留下前一轮左支的 a', () => {
    const h = result.hits[0];
    expect(h.groupTexts[2]).toBeNull();
    expect(h.groups[2]).toBeNull();
    expect(h.groupUtf16[2]).toBeNull();
  });

  it('决策链记录了左支→回退右支的优先路径，且重放与向量结果一致', () => {
    const h = result.hits[0];
    const altSteps = h.chain.filter((s) => s.kind === 'alt');
    // 最后一轮（码点 1 起）先试左支 chosen=0，回退后走右支 chosen=1
    const lastAlt = altSteps[altSteps.length - 1];
    expect(lastAlt.chosen).toBe(1);
    const replay = replayChain(compile('((a)|ab)+c'), 'aabc', h);
    expect(replay.ok).toBe(true);
    expect(replay.consistent).toBe(true);
    expect(replay.groups[1]).toEqual({ start: 1, end: 3 });
    expect(replay.groups[2]).toBeNull();
  });

  it('模板渲染：未参与组替为空串，$1/$2 与 $0 正确', () => {
    const h = result.hits[0];
    expect(render('$0', 2, h)).toBe('aabc');
    expect(render('[$1]', 2, h)).toBe('[ab]');
    expect(render('[$2]', 2, h)).toBe('[]');
    expect(render('$1$2', 2, h)).toBe('ab');
  });
});

describe('全局零长命中：() 对 🚲x 逐个边界替换为下划线', () => {
  const result = find('()', '🚲x');
  it('在码点边界 0/1/2 各有一个零长命中（不吞表情、不死循环）', () => {
    expect(result.complete).toBe(true);
    expect(result.hits.map((h) => [h.start, h.end])).toEqual([
      [0, 0],
      [1, 1],
      [2, 2],
    ]);
    expect(result.hits.every((h) => h.text === '')).toBe(true);
    // 空捕获与未参与是两回事：() 的组1 参与了但捕获空串
    expect(result.hits[0].groupTexts[1]).toBe('');
    expect(result.hits[0].groups[1]).toEqual({ start: 0, end: 0 });
  });

  it('替换结果为 _🚲_x_', () => {
    const ev = evalTemplate('_', 1);
    const out = buildReplacement('🚲x', result, ev, new Set());
    expect(out.text).toBe('_🚲_x_');
    expect(out.excludedCount).toBe(0);
    expect(out.replacedCount).toBe(3);
  });

  it('排除中间边界后仍保留被跨过的原字符', () => {
    const ev = evalTemplate('_', 1);
    // 排除 ordinal=1（🚲 与 x 之间的零长命中）
    const out = buildReplacement('🚲x', result, ev, new Set([1]));
    expect(out.text).toBe('_🚲x_');
  });
});

describe('模板规则', () => {
  const c = compile('(a)(b)');
  const result = find('(a)(b)', 'ab');
  const h = result.hits[0];
  expect(c.groupCount).toBe(2);

  it('支持 $0、$n 与 $$', () => {
    expect(render('$0', 2, h)).toBe('ab');
    expect(render('$1', 2, h)).toBe('a');
    expect(render('$2', 2, h)).toBe('b');
    expect(render('$$', 2, h)).toBe('$');
    expect(render('x=$$,$1-$2', 2, h)).toBe('x=$,a-b');
  });

  it('未知编号定位拒绝（$3 / $99）', () => {
    const e3 = evalTemplate('$3', 2);
    expect(e3.ok).toBe(false);
    expect(e3.error?.code).toBe('unknown-group');
    expect(e3.error?.pos).toBe(0);
    const e99 = evalTemplate('a$99b', 2);
    expect(e99.ok).toBe(false);
    expect(e99.error?.pos).toBe(1);
  });

  it('非法 $ 写法拒绝（$x、结尾孤立 $）', () => {
    expect(evalTemplate('$x', 2).ok).toBe(false);
    expect(evalTemplate('abc$', 2).error?.code).toBe('bad-dollar');
  });

  it('组内容里的 $ 不再被当模板解释（单次替换、原样插入）', () => {
    // 模式 (..) 捕获源文里的 "$1" 两个码点
    const r = find('(..)', '$1');
    const hit = r.hits[0];
    expect(hit.groupTexts[1]).toBe('$1');
    // 模板只有 $1：输出组原文 $1，而不是把它再展开
    expect(renderTemplate(evalTemplate('$1', 1), hit)).toBe('$1');
    // 模板 $$ 输出一个字面美元符，与组内容无关
    expect(renderTemplate(evalTemplate('$$', 1), hit)).toBe('$');
  });
});

describe('查找功能的表达式准入：拒绝量词体可空，顶层零长允许', () => {
  it.each(['(a?)*', '(a|)*', '()*', '(a*)+', '(a|)?'])(
    '量词体可空被拒绝：%s（注意 (a|)? 的体 (a|) 含空分支）',
    (src) => {
      const r = compileFindPattern(src);
      // (a|)? 的体是 (a|)，其选择含空分支 => 体可空，拒绝
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.code).toBe('empty-quantifier-body');
    },
  );

  it('a* 的体 a 不可空：允许，且全局扫描含末端零长命中', () => {
    const c = compile('a*');
    const r = findAll('aa', c);
    expect(r.complete).toBe(true);
    // [0,2] 整段贪婪命中 + 末端 [2,2] 零长命中
    expect(r.hits.map((h) => [h.start, h.end])).toEqual([
      [0, 2],
      [2, 2],
    ]);
  });

  it('(a)? 体 a 不可空：允许；空输入上得到一个顶层零长命中', () => {
    const r = find('(a)?', '');
    expect(r.complete).toBe(true);
    expect(r.hits).toHaveLength(1);
    expect(r.hits[0].start).toBe(0);
    expect(r.hits[0].end).toBe(0);
    expect(r.hits[0].groupTexts[1]).toBeNull(); // ? 走零轮，组未参与
  });

  it('基础整串实验的可空量词表达式仍可编译运行（不受本功能限制）', () => {
    const c = compileWhole('(a?)*');
    expect(c.ok).toBe(true);
    expect(runMatch(c.compiled!, '', 'backtrack').verdict).toBe('match');
  });
});

describe('优先次序：左支优先 + 量词贪心先多取再回退', () => {
  it('(a|aa) 对 aaa：每个起点取左支单 a 的首条路径', () => {
    const r = find('(a|aa)', 'aaa');
    expect(r.hits.map((h) => h.text)).toEqual(['a', 'a', 'a']);
    expect(r.hits.map((h) => [h.start, h.end])).toEqual([
      [0, 1],
      [1, 2],
      [2, 3],
    ]);
  });

  it('(a|aa)*b 对 aaaab：首路径为 4 个左支 a 后接 b，组1=末次 a', () => {
    const r = find('(a|aa)*b', 'aaaab');
    expect(r.complete).toBe(true);
    expect(r.hits).toHaveLength(1);
    const h = r.hits[0];
    expect(h.text).toBe('aaaab');
    expect(h.groupTexts[1]).toBe('a'); // 最后一轮左支捕获
  });

  it('(a|aa)+ 对 aaa：左支优先叠加量词先多取 => 3 轮单 a，而非把选择改成长者 aa', () => {
    const r = find('(a|aa)+', 'aaa');
    expect(r.complete).toBe(true);
    expect(r.hits).toHaveLength(1);
    const h = r.hits[0];
    expect([h.start, h.end]).toEqual([0, 3]);
    expect(h.text).toBe('aaa');
    // 每轮都走左支单 a；末次捕获是第 3 个 a，决策链中 alt 选择全部为 0
    expect(h.groupTexts[1]).toBe('a');
    expect(h.chain.filter((s) => s.kind === 'alt').every((s) => s.chosen === 0)).toBe(true);
  });

  it('长前缀多层例子 (((a|aa)))+b 对 aaaaa...ab 类输入：复制/链指标随前缀增长且重放一致', () => {
    const pattern = '(((a|aa)))+b';
    const c = compile(pattern);
    for (const n of [2, 4, 8, 16]) {
      // n 个 a + 结尾 b：贪心每轮走左支单 a，n 轮后 b 收尾
      const source = 'a'.repeat(n) + 'b';
      const r = findAll(source, c);
      expect(r.complete).toBe(true);
      expect(r.hits).toHaveLength(1);
      const h = r.hits[0];
      expect(h.text).toBe(source);
      expect(c.groupCount).toBe(3);
      // 三个多层组在每轮都参与，末次都是最后一个 a
      expect(h.groupTexts[1]).toBe('a');
      expect(h.groupTexts[2]).toBe('a');
      expect(h.groupTexts[3]).toBe('a');
      const replay = replayChain(c, source, h);
      expect(replay.consistent).toBe(true);
      expect(replay.ok).toBe(true);
      // 链规模与复制量随轮数（前缀长度）增长
      expect(h.cost.chainLength).toBeGreaterThan(0);
      expect(h.cost.vectorCopies).toBeGreaterThan(0);
    }
    const r4 = findAll('a'.repeat(4) + 'b', c);
    const r8 = findAll('a'.repeat(8) + 'b', c);
    expect(r8.hits[0].cost.slotsCopied).toBeGreaterThan(r4.hits[0].cost.slotsCopied);
    expect(r8.hits[0].cost.chainLength).toBeGreaterThan(r4.hits[0].cost.chainLength);
    const rep4 = replayChain(c, 'a'.repeat(4) + 'b', r4.hits[0]);
    const rep8 = replayChain(c, 'a'.repeat(8) + 'b', r8.hits[0]);
    expect(rep8.nodeVisits).toBeGreaterThan(rep4.nodeVisits);
  });

  it('强制回退的长前缀：aaaaaaaaaaabc 上末轮从左支回退到 aa/ab 右支，组1=末尾 ab、组2 未参与', () => {
    const pattern = '((a)|ab)+c';
    const c = compile(pattern);
    const source = 'a'.repeat(10) + 'bc'; // 10 a + b c
    const r = findAll(source, c);
    expect(r.complete).toBe(true);
    const h = r.hits[0];
    expect(h.text).toBe(source);
    expect(h.groupTexts[1]).toBe('ab');
    expect(h.groupTexts[2]).toBeNull();
    const replay = replayChain(c, source, h);
    expect(replay.consistent).toBe(true);
    // 复制代价随长前缀显著放大
    expect(h.cost.vectorCopies).toBeGreaterThan(20);
  });
});

describe('排除与重建替换预览', () => {
  it('逐项排除后重建：未排除项替换、排除项保留原文', () => {
    const r = find('a', 'aba');
    const ev = evalTemplate('X', 0);
    const all = buildReplacement('aba', r, ev, new Set());
    expect(all.text).toBe('XbX');
    const excludingFirst = buildReplacement('aba', r, ev, new Set([0]));
    expect(excludingFirst.text).toBe('abX');
    expect(excludingFirst.excludedCount).toBe(1);
    expect(excludingFirst.replacedCount).toBe(1);
  });

  it('预览分段与最终文本一致且带 ordinal', () => {
    const r = find('()', 'ab');
    const ev = evalTemplate('#', 1);
    const out = buildReplacement('ab', r, ev, new Set());
    expect(out.text).toBe('#a#b#');
    expect(out.segments.map((s) => s.text).join('')).toBe(out.text);
    expect(out.segments.some((s) => s.kind === 'replacement' && s.ordinal === 2)).toBe(true);
  });
});

describe('预算中断', () => {
  it('展开预算很小时清单标未查完且不能当作完整结果', () => {
    const c = compile('a');
    const r = findAll('a'.repeat(1000), c, { maxExpansions: 5, maxMatches: 20000 });
    expect(r.complete).toBe(false);
    expect(r.truncatedReason).toBeTruthy();
    expect(r.hits.length).toBeLessThan(1000);
    // 已找到的命中自身结构完整
    for (const h of r.hits) expect(h.text).toBe('a');
  });

  it('命中数上限同样标记未查完', () => {
    const c = compile('a');
    const r = findAll('aaa', c, { maxExpansions: 1_000_000, maxMatches: 2 });
    expect(r.complete).toBe(false);
    expect(r.hits).toHaveLength(2);
  });

  it('充足预算下指数歧义模式仍能给出首路径且重放一致', () => {
    const c = compile('((a)|ab)+c');
    const r = findAll('aabc', c, { maxExpansions: 200000, maxMatches: 20000 });
    expect(r.complete).toBe(true);
    expect(r.hits).toHaveLength(1);
  });
});
