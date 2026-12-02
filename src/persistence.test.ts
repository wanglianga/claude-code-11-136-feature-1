import { describe, expect, it } from 'vitest';
import { buildExport, parseImport, ImportValidationError } from './persistence';
import { compile, runMatch } from './engine/index';

const base = {
  name: '实验A',
  pattern: '(a|aa)*b',
  input: 'aaaab',
  engine: 'nfa' as const,
  budget: { maxEvents: 1234, maxExpansions: 5678 },
};

describe('工程导入导出', () => {
  it('导出文件含原文、输入与执行设置，不含任何执行结果', () => {
    const file = buildExport(base);
    expect(file.format).toBe('regex-lab-experiment');
    expect(file.version).toBe(1);
    expect(file.experiment.pattern).toBe('(a|aa)*b');
    expect(file.experiment.input).toBe('aaaab');
    expect(file.experiment.engine).toBe('nfa');
    expect(file.experiment.budget).toEqual({ maxEvents: 1234, maxExpansions: 5678 });
    expect(JSON.stringify(file)).not.toContain('verdict');
    expect(JSON.stringify(file)).not.toContain('events');
  });

  it('导入后按同一语义重新计算，结论与原始设置一致', () => {
    const file = buildExport(base);
    const exp = parseImport(JSON.stringify(file));
    const c = compile(exp.pattern);
    expect(c.ok).toBe(true);
    const r = runMatch(c.compiled!, exp.input, exp.engine, exp.budget);
    // aaaab 可被 (a|aa)* 消费四个 a 后由 b 收尾 => 匹配
    expect(r.verdict).toBe('match');
    expect(exp.engine).toBe('nfa');
    expect(exp.budget).toEqual({ maxEvents: 1234, maxExpansions: 5678 });
  });

  it('非法 JSON / 错误标识 / 字段类型错误均被拒绝', () => {
    expect(() => parseImport('not-json{')).toThrow(ImportValidationError);
    expect(() => parseImport(JSON.stringify({ format: 'other' }))).toThrow(ImportValidationError);
    expect(() => parseImport(JSON.stringify({ format: 'regex-lab-experiment', version: 9 }))).toThrow(
      ImportValidationError,
    );
    expect(() =>
      parseImport(
        JSON.stringify({ format: 'regex-lab-experiment', version: 1, experiment: { pattern: 1, input: '', engine: 'nfa' } }),
      ),
    ).toThrow(ImportValidationError);
    expect(() =>
      parseImport(
        JSON.stringify({
          format: 'regex-lab-experiment',
          version: 1,
          experiment: { pattern: '', input: '', engine: 'regexp' },
        }),
      ),
    ).toThrow(ImportValidationError);
  });

  it('预算字段缺失或非法时回退默认值而非崩溃', () => {
    const exp = parseImport(
      JSON.stringify({
        format: 'regex-lab-experiment',
        version: 1,
        experiment: { name: 'x', pattern: 'a', input: 'a', engine: 'backtrack' },
      }),
    );
    expect(exp.budget.maxEvents).toBeGreaterThan(0);
    expect(exp.budget.maxExpansions).toBeGreaterThan(0);
  });

  it('空表达式（空串语言）也能完整往返', () => {
    const file = buildExport({ ...base, pattern: '', input: '', engine: 'backtrack' });
    const exp = parseImport(JSON.stringify(file));
    const c = compile(exp.pattern);
    expect(c.ok).toBe(true);
    expect(runMatch(c.compiled!, '', 'backtrack').verdict).toBe('match');
    expect(runMatch(c.compiled!, 'x', 'backtrack').verdict).toBe('reject');
  });

  it('查找替换设置（含 $$ 模板与排除序号）随工程往返并被清洗', () => {
    const file = buildExport({
      ...base,
      pattern: '()',
      input: '🚲x',
      engine: 'backtrack',
      find: { template: '_$$$1', maxExpansions: 12345, excluded: [0, 2] },
    });
    const exp = parseImport(JSON.stringify(file));
    expect(exp.find).toEqual({ template: '_$$$1', maxExpansions: 12345, excluded: [0, 2] });

    // 非法 find 字段回退/清洗，不影响导入
    const bad = parseImport(
      JSON.stringify({
        format: 'regex-lab-experiment',
        version: 1,
        experiment: {
          name: 'x', pattern: 'a', input: 'a', engine: 'backtrack',
          find: { template: 123, maxExpansions: 'big', excluded: [-1, 'x', 3] },
        },
      }),
    );
    expect(bad.find).toBeUndefined();

    const partial = parseImport(
      JSON.stringify({
        format: 'regex-lab-experiment',
        version: 1,
        experiment: {
          name: 'x', pattern: '()', input: 'ab', engine: 'backtrack',
          find: { template: '$1', maxExpansions: 10, excluded: [1] },
        },
      }),
    );
    expect(partial.find?.template).toBe('$1');
    expect(partial.find?.excluded).toEqual([1]);
  });
});
