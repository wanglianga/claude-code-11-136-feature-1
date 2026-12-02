// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { deleteExperiment, listExperiments, newId, saveExperiment } from './db';
import type { SavedExperiment } from './db';

function makeExp(over: Partial<SavedExperiment> = {}): SavedExperiment {
  const now = Date.now();
  return {
    id: newId(),
    name: '实验',
    pattern: 'a*',
    input: 'aaa',
    engine: 'backtrack',
    budget: { maxEvents: 100, maxExpansions: 100 },
    createdAt: now,
    updatedAt: now,
    ...over,
  };
}

describe('IndexedDB 实验持久化', () => {
  beforeEach(async () => {
    // 每个用例从空库开始。
    const all = await listExperiments();
    await Promise.all(all.map((e) => deleteExperiment(e.id)));
  });

  it('保存后可列出，按 updatedAt 倒序', async () => {
    const a = makeExp({ name: 'A', updatedAt: 1000 });
    const b = makeExp({ name: 'B', updatedAt: 2000 });
    await saveExperiment(a);
    await saveExperiment(b);
    const list = await listExperiments();
    expect(list.map((e) => e.name)).toEqual(['B', 'A']);
  });

  it('同 id 再保存为更新而非重复', async () => {
    const e = makeExp({ name: '旧名' });
    await saveExperiment(e);
    await saveExperiment({ ...e, name: '新名', updatedAt: e.updatedAt + 1 });
    const list = await listExperiments();
    expect(list).toHaveLength(1);
    expect(list[0].name).toBe('新名');
  });

  it('删除后不再出现', async () => {
    const e = makeExp();
    await saveExperiment(e);
    await deleteExperiment(e.id);
    expect(await listExperiments()).toEqual([]);
  });

  it('重开语义：只持久化原文/输入/设置，结果由引擎重算', async () => {
    // 库里不保存 verdict/events，重开时拿持久化字段重新编译匹配。
    const e = makeExp({ pattern: '(a?)*', input: '' });
    await saveExperiment(e);
    const [reopened] = await listExperiments();
    expect(reopened).toEqual(e);
    expect(Object.keys(reopened)).not.toContain('verdict');
    expect(Object.keys(reopened)).not.toContain('events');
  });
});
