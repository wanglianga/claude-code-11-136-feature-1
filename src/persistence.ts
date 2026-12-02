// 工程导入导出：导出 JSON 含原文（表达式）、输入与执行设置；
// 导入只做结构校验，加载后由匹配引擎按同一语义重新计算，不携带任何旧结果。

import type { EngineKind, MatchBudget } from './engine/types';
import { DEFAULT_BUDGET } from './engine/types';
import { newId, type SavedExperiment, type SavedFindState } from './db';

export interface ExportFile {
  format: 'regex-lab-experiment';
  version: 1;
  exportedAt: string;
  experiment: {
    name: string;
    pattern: string;
    input: string;
    engine: EngineKind;
    budget: MatchBudget;
    find?: SavedFindState;
  };
}

export function buildExport(exp: Omit<SavedExperiment, 'id' | 'createdAt' | 'updatedAt'>): ExportFile {
  return {
    format: 'regex-lab-experiment',
    version: 1,
    exportedAt: new Date().toISOString(),
    experiment: {
      name: exp.name,
      pattern: exp.pattern,
      input: exp.input,
      engine: exp.engine,
      budget: exp.budget,
      ...(exp.find ? { find: exp.find } : {}),
    },
  };
}

export class ImportValidationError extends Error {}

export function parseImport(text: string): SavedExperiment {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ImportValidationError('文件不是合法 JSON，无法导入');
  }
  const obj = data as Partial<ExportFile>;
  if (!obj || obj.format !== 'regex-lab-experiment' || obj.version !== 1) {
    throw new ImportValidationError('缺少 format/version 标识，不是本实验台导出的工程文件');
  }
  const e = obj.experiment as ExportFile['experiment'] | undefined;
  if (!e || typeof e !== 'object') throw new ImportValidationError('缺少 experiment 字段');
  if (typeof e.pattern !== 'string' || typeof e.input !== 'string') {
    throw new ImportValidationError('pattern 与 input 必须是字符串');
  }
  if (e.engine !== 'backtrack' && e.engine !== 'nfa') {
    throw new ImportValidationError('engine 只能是 backtrack 或 nfa');
  }
  const budget: MatchBudget =
    e.budget && Number.isFinite(e.budget.maxEvents) && Number.isFinite(e.budget.maxExpansions)
      ? { maxEvents: Math.max(1, e.budget.maxEvents), maxExpansions: Math.max(1, e.budget.maxExpansions) }
      : { ...DEFAULT_BUDGET };
  // 查找替换设置为可选；结构非法时回退默认，不影响工程其余部分导入。
  let find: SavedFindState | undefined;
  const rawFind = e.find as unknown;
  if (rawFind && typeof rawFind === 'object') {
    const f = rawFind as Partial<SavedFindState>;
    if (typeof f.template === 'string') {
      const maxExpansions =
        typeof f.maxExpansions === 'number' && Number.isFinite(f.maxExpansions)
          ? Math.max(1, Math.floor(f.maxExpansions))
          : 300000;
      const excluded = Array.isArray(f.excluded)
        ? f.excluded.filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0)
        : [];
      find = { template: f.template, maxExpansions, excluded };
    }
  }
  const now = Date.now();
  return {
    id: newId(),
    name: typeof e.name === 'string' && e.name.trim() ? e.name : '导入的实验',
    pattern: e.pattern,
    input: e.input,
    engine: e.engine,
    budget,
    ...(find ? { find } : {}),
    createdAt: now,
    updatedAt: now,
  };
}

export function downloadJson(file: ExportFile): void {
  const blob = new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${file.experiment.name || 'regex-experiment'}.regex-lab.json`;
  a.click();
  URL.revokeObjectURL(url);
}
