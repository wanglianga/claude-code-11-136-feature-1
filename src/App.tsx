import { useEffect, useMemo, useRef, useState } from 'react';
import { compile, runMatch } from './engine/index';
import { DEFAULT_BUDGET, DEFAULT_FIND_BUDGET, type EngineKind, type MatchBudget, type MatchResult, type Span } from './engine/types';
import { PatternEditor } from './components/PatternEditor';
import { InputStrip } from './components/InputStrip';
import { AstTree } from './components/AstTree';
import { NfaGraph } from './components/NfaGraph';
import { EventList } from './components/EventList';
import { BenchmarkPanel } from './components/BenchmarkPanel';
import { FindReplacePanel, type FindExample } from './components/FindReplacePanel';
import { deleteExperiment, listExperiments, newId, saveExperiment, type SavedExperiment } from './db';
import { buildExport, downloadJson, parseImport, ImportValidationError } from './persistence';

interface Preset {
  name: string;
  pattern: string;
  input: string;
}

const PRESETS: Preset[] = [
  { name: '歧义前缀 (a|aa)*b', pattern: '(a|aa)*b', input: 'aaaa' },
  { name: '(a?)* 空串', pattern: '(a?)*', input: '' },
  { name: '(a?)* 非空串', pattern: '(a?)*', input: 'aaa' },
  { name: '范围边界 [a-c]', pattern: '[a-c]+', input: 'cab' },
  { name: '点号含换行 a.b', pattern: 'a.b', input: 'a\nb' },
  { name: '转义括号 \\(a\\)', pattern: '\\(a\\)', input: '(a)' },
  { name: '表情按码点 😀+', pattern: '😀+', input: '😀😀' },
  { name: '错误恢复：连续量词', pattern: 'a**', input: 'a' },
  { name: '错误恢复：倒序范围', pattern: '[z-a]', input: 'z' },
];

type Tab = 'nfa' | 'ast' | 'benchmark' | 'saved' | 'find';

export default function App() {
  const [pattern, setPattern] = useState('(a|aa)*b');
  const [input, setInput] = useState('aaaa');
  const [engine, setEngine] = useState<EngineKind>('backtrack');
  const [budget, setBudget] = useState<MatchBudget>({ ...DEFAULT_BUDGET });
  const [cursor, setCursor] = useState(0);
  const [tab, setTab] = useState<Tab>('nfa');
  const [hoverSpan, setHoverSpan] = useState<Span | null>(null);
  const [saved, setSaved] = useState<SavedExperiment[]>([]);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [name, setName] = useState('未命名实验');
  const [toast, setToast] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  // 查找与替换设置（随实验持久化；命中结果不保存，重开按同一语义重算）。
  const [findTemplate, setFindTemplate] = useState('$0');
  const [findMaxExpansions, setFindMaxExpansions] = useState(DEFAULT_FIND_BUDGET.maxExpansions);
  const [findExcluded, setFindExcluded] = useState<number[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);

  // 编译只依赖表达式：更换表达式即废掉旧编译产物（useMemo 重新生成）。
  const compiled = useMemo(() => compile(pattern), [pattern]);

  // 匹配依赖编译产物 + 输入 + 引擎 + 预算：单改文本只会重开匹配，不会触碰编译。
  const result = useMemo(() => {
    if (!compiled.ok || !compiled.compiled) return null;
    return runMatch(compiled.compiled, input, engine, budget);
  }, [compiled, input, engine, budget]);

  // 任一执行相关依赖变化，单步回到起点——旧计算不会回填新实验。
  useEffect(() => {
    setCursor(0);
    setPlaying(false);
  }, [pattern, input, engine, budget.maxEvents, budget.maxExpansions]);

  useEffect(() => {
    listExperiments().then(setSaved).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!playing || !result) return;
    if (cursor >= result.events.length - 1) {
      setPlaying(false);
      return;
    }
    const t = setTimeout(() => setCursor((c) => Math.min(c + 1, result.events.length - 1)), 350);
    return () => clearTimeout(t);
  }, [playing, cursor, result]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(t);
  }, [toast]);

  const event = result && result.events.length > 0 ? result.events[Math.min(cursor, result.events.length - 1)] : null;
  const activeSpan = hoverSpan ?? event?.span ?? null;

  const refreshSaved = () => listExperiments().then(setSaved);

  const handleSave = async () => {
    const now = Date.now();
    const exp: SavedExperiment = {
      id: currentId ?? newId(),
      name: name.trim() || '未命名实验',
      pattern,
      input,
      engine,
      budget,
      find: { template: findTemplate, maxExpansions: findMaxExpansions, excluded: findExcluded },
      createdAt: now,
      updatedAt: now,
    };
    await saveExperiment(exp);
    setCurrentId(exp.id);
    setName(exp.name);
    await refreshSaved();
    setToast('实验已保存到 IndexedDB（含查找模板与排除项），重开时将按同一语义重新计算');
  };

  const handleNew = () => {
    setCurrentId(null);
    setName('未命名实验');
    setPattern('');
    setInput('');
    setEngine('backtrack');
    setBudget({ ...DEFAULT_BUDGET });
    setFindTemplate('$0');
    setFindMaxExpansions(DEFAULT_FIND_BUDGET.maxExpansions);
    setFindExcluded([]);
    setTab('nfa');
  };

  const handleOpen = (exp: SavedExperiment) => {
    // 重开：只恢复原文、输入与设置，结果由当前引擎重新编译/匹配得到。
    setCurrentId(exp.id);
    setName(exp.name);
    setPattern(exp.pattern);
    setInput(exp.input);
    setEngine(exp.engine);
    setBudget({ ...exp.budget });
    setFindTemplate(exp.find?.template ?? '$0');
    setFindMaxExpansions(exp.find?.maxExpansions ?? DEFAULT_FIND_BUDGET.maxExpansions);
    setFindExcluded(Array.isArray(exp.find?.excluded) ? [...exp.find!.excluded] : []);
    setTab('find');
    setToast(`已重开实验「${exp.name}」，整串结论与查找替换清单均按同一语义重算`);
  };

  const handleDelete = async (id: string) => {
    await deleteExperiment(id);
    if (currentId === id) handleNew();
    await refreshSaved();
  };

  const handleExport = () => {
    downloadJson(
      buildExport({
        name,
        pattern,
        input,
        engine,
        budget,
        find: { template: findTemplate, maxExpansions: findMaxExpansions, excluded: findExcluded },
      }),
    );
    setToast('工程已导出：含表达式原文、输入、执行与查找替换设置（不含旧结果）');
  };

  const handleLoadFindExample = (ex: FindExample) => {
    setPattern(ex.pattern);
    setInput(ex.source);
    setFindTemplate(ex.template);
    setFindExcluded([]);
    setToast(`已载入查找示例「${ex.name}」，清单与预览已按优先规则重建`);
  };

  const handleApplyFind = (nextSource: string, info: { replaced: number; excluded: number }) => {
    // 唯一修改源文的入口：用户在查找面板确认后才把预览写回左侧输入文本。
    setInput(nextSource);
    setToast(
      `已写回源文：应用 ${info.replaced} 处替换${info.excluded > 0 ? `，保留 ${info.excluded} 个排除命中` : ''}；可在左侧输入框查看并继续整串实验`,
    );
  };

  const handleImportFile = async (file: File) => {
    try {
      const text = await file.text();
      const exp = parseImport(text);
      await saveExperiment(exp);
      await refreshSaved();
      handleOpen(exp);
    } catch (e) {
      setToast(e instanceof ImportValidationError ? e.message : '导入失败：' + String(e));
    }
  };

  const verdictCls = result ? `verdict-badge ${result.verdict}` : 'verdict-badge idle';
  const verdictText =
    result?.verdict === 'match'
      ? '匹配：整个输入属于该语言'
      : result?.verdict === 'reject'
        ? '不匹配：整个输入不属于该语言'
        : result?.verdict === 'budget'
          ? '预算耗尽：尚未完成，无最终结论'
          : '表达式有语法错误，未产生编译产物';

  return (
    <div className="app">
      <header className="app-header">
        <h1>正则构造与匹配实验台</h1>
        <p className="subtitle">
          自实现解析 · Thompson NFA · 回溯 / 集合模拟双引擎 · 全程单步可检查 · 本地 IndexedDB 持久化
        </p>
      </header>

      <div className="main-grid">
        {/* 左列：编辑与控制 */}
        <div className="col-left">
          <section className="panel">
            <h2>1. 表达式（受限语法）</h2>
            <PatternEditor value={pattern} onChange={setPattern} error={compiled.ok ? null : compiled.error ?? null} activeSpan={activeSpan} />
            <div className="preset-row">
              {PRESETS.map((p) => (
                <button key={p.name} className="chip" onClick={() => { setPattern(p.pattern); setInput(p.input); }}>
                  {p.name}
                </button>
              ))}
            </div>
            <p className="hint-text">
              语法：Unicode 标量字面量、转义元字符、<code>.</code>（含换行）、非空集合与递增范围、连接、括号、选择、后缀
              <code>* + ?</code>；无取反集合、锚点或反向引用。所有括号在「查找与替换（编号捕获）」页按左括号次序编号为
              <code>$1…$n</code> 并支持 <code>$0</code>/<code>$$</code> 模板；本页整串实验仍只判断整串归属，捕获不影响其结论。
            </p>
          </section>

          <section className="panel">
            <h2>2. 输入文本</h2>
            <textarea
              className="input-editor"
              value={input}
              spellCheck={false}
              onChange={(e) => setInput(e.target.value)}
              aria-label="待匹配输入文本"
              rows={3}
            />
            {result && event && <InputStrip input={input} pos={event.pos} />}
          </section>

          <section className="panel">
            <h2>3. 执行设置</h2>
            <div className="settings-row">
              <label>
                引擎
                <select value={engine} onChange={(e) => setEngine(e.target.value as EngineKind)}>
                  <option value="backtrack">回溯机（深度优先 + 路径防环）</option>
                  <option value="nfa">Thompson 模拟机（去重活跃集合）</option>
                </select>
              </label>
              <label>
                事件预算
                <input
                  type="number"
                  min={1}
                  value={budget.maxEvents}
                  onChange={(e) => setBudget((b) => ({ ...b, maxEvents: Math.max(1, Number(e.target.value) || 1) }))}
                />
              </label>
              <label>
                展开预算
                <input
                  type="number"
                  min={1}
                  value={budget.maxExpansions}
                  onChange={(e) => setBudget((b) => ({ ...b, maxExpansions: Math.max(1, Number(e.target.value) || 1) }))}
                />
              </label>
            </div>
            <div className={verdictCls}>{verdictText}</div>
            {result?.verdict === 'budget' && <p className="error-text">⚠ {result.budgetNote}</p>}
            {result?.verdict === 'reject' && (
              <p className="hint-text">拒绝原因：{result.rejectReason}（停在码点位置 {result.rejectAt}）</p>
            )}
          </section>

          <section className="panel">
            <h2>4. 单步控制</h2>
            <div className="step-controls">
              <button disabled={!result || cursor === 0} onClick={() => setCursor(0)}>⏮ 起点</button>
              <button disabled={!result || cursor === 0} onClick={() => setCursor((c) => Math.max(0, c - 1))}>◀ 上一步</button>
              <button disabled={!result || cursor >= (result?.events.length ?? 1) - 1} onClick={() => setPlaying((p) => !p)}>
                {playing ? '⏸ 暂停' : '▶ 播放'}
              </button>
              <button disabled={!result || cursor >= (result?.events.length ?? 1) - 1} onClick={() => setCursor((c) => Math.min(c + 1, (result?.events.length ?? 1) - 1))}>
                下一步 ▶
              </button>
              <button disabled={!result} onClick={() => result && setCursor(result.events.length - 1)}>终点 ⏭</button>
            </div>
            {result && result.events.length > 0 && (
              <input
                className="step-slider"
                type="range"
                min={0}
                max={result.events.length - 1}
                value={Math.min(cursor, result.events.length - 1)}
                onChange={(e) => setCursor(Number(e.target.value))}
                aria-label="事件游标"
              />
            )}
            {event && (
              <div className="current-event">
                <div className="event-headline">
                  <b>事件 #{event.seq}</b>
                  <span className={`event-pill type-${event.type}`}>{event.type}</span>
                  <span>输入位置 {event.pos}/{result?.inputLength ?? 0}</span>
                  <span>存活配置 {event.liveConfigs}</span>
                </div>
                <p>{event.detail}</p>
                <p className="hint-text">
                  真实候选程序状态：
                  {event.candidates.length === 0 ? '（空）' : event.candidates.map((s) => `#${s}`).join('、')}
                </p>
              </div>
            )}
          </section>

          <section className="panel">
            <h2>5. 实验保存 / 导入导出</h2>
            <div className="settings-row">
              <input className="name-input" value={name} onChange={(e) => setName(e.target.value)} aria-label="实验名称" placeholder="实验名称" />
            </div>
            <div className="step-controls wrap">
              <button onClick={handleNew}>新建</button>
              <button className="primary" onClick={handleSave}>保存到 IndexedDB</button>
              <button onClick={handleExport}>导出工程 JSON</button>
              <button onClick={() => fileRef.current?.click()}>导入工程 JSON</button>
              <input
                ref={fileRef}
                type="file"
                accept="application/json,.json"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleImportFile(f);
                  e.target.value = '';
                }}
              />
            </div>
          </section>
        </div>

        {/* 右列：结构与追踪 */}
        <div className="col-right">
          <section className="panel">
            <div className="tab-row">
              <button className={tab === 'nfa' ? 'tab active' : 'tab'} onClick={() => setTab('nfa')}>Thompson 自动机</button>
              <button className={tab === 'ast' ? 'tab active' : 'tab'} onClick={() => setTab('ast')}>解析结构 AST</button>
              <button className={tab === 'benchmark' ? 'tab active' : 'tab'} onClick={() => setTab('benchmark')}>(a|aa)*b 对照基准</button>
              <button className={tab === 'find' ? 'tab active' : 'tab'} onClick={() => setTab('find')}>查找与替换（编号捕获）</button>
              <button className={tab === 'saved' ? 'tab active' : 'tab'} onClick={() => setTab('saved')}>已存实验 ({saved.length})</button>
            </div>

            {compiled.ok && compiled.compiled && tab === 'nfa' && result && event && (
              <>
                <NfaGraph
                  nfa={compiled.compiled.nfa}
                  activeStates={event.candidates}
                  focusStates={event.states}
                  activeSpan={activeSpan}
                  onHoverSpan={setHoverSpan}
                />
                <MetricsBar result={result} cursor={cursor} />
              </>
            )}
            {compiled.ok && compiled.compiled && tab === 'ast' && (
              <AstTree ast={compiled.compiled.ast} activeSpan={activeSpan} onHoverSpan={setHoverSpan} />
            )}
            {tab === 'benchmark' && <BenchmarkPanel />}
            {tab === 'find' && (
              <FindReplacePanel
                pattern={pattern}
                source={input}
                template={findTemplate}
                onTemplateChange={setFindTemplate}
                maxExpansions={findMaxExpansions}
                onMaxExpansionsChange={setFindMaxExpansions}
                excluded={findExcluded}
                onExcludedChange={setFindExcluded}
                onApply={handleApplyFind}
                onLoadExample={handleLoadFindExample}
              />
            )}
            {tab === 'saved' && (
              <SavedList saved={saved} onOpen={handleOpen} onDelete={handleDelete} currentId={currentId} />
            )}
            {!compiled.ok && tab !== 'benchmark' && tab !== 'saved' && tab !== 'find' && (
              <div className="placeholder">
                <p className="error-text">表达式未通过解析，没有可展示的编译结构。</p>
                <p className="hint-text">修正上面的语法错误后，NFA 与 AST 会重新生成；错误恢复不会复用任何旧编译产物。</p>
              </div>
            )}
          </section>

          <section className="panel">
            <h2>状态迁移事件流（每个步骤均可检查）</h2>
            {result ? (
              <EventList events={result.events} cursor={Math.min(cursor, result.events.length - 1)} onSelect={setCursor} />
            ) : (
              <p className="hint-text">表达式合法后才会产生事件流。</p>
            )}
          </section>
        </div>
      </div>

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

function MetricsBar({ result, cursor }: { result: MatchResult; cursor: number }) {
  const r = result;
  const ev = r.events[Math.min(cursor, r.events.length - 1)];
  return (
    <div className="metrics">
      <div><span>引擎</span><b>{r.engine === 'backtrack' ? '回溯机' : 'NFA 模拟机'}</b></div>
      <div><span>累计展开</span><b>{r.expansions}</b></div>
      <div><span>峰值配置量</span><b>{r.peakConfigs}</b></div>
      <div><span>当前存活</span><b>{ev?.liveConfigs ?? 0}</b></div>
      <div><span>事件总数</span><b>{r.events.length}</b></div>
      <div><span>输入码点</span><b>{r.inputLength}</b></div>
    </div>
  );
}

function SavedList({
  saved,
  onOpen,
  onDelete,
  currentId,
}: {
  saved: SavedExperiment[];
  onOpen: (e: SavedExperiment) => void;
  onDelete: (id: string) => void;
  currentId: string | null;
}) {
  if (saved.length === 0) {
    return <p className="hint-text">还没有保存的实验。点击左侧“保存到 IndexedDB”即可在此重开。</p>;
  }
  return (
    <table className="saved-table">
      <thead>
        <tr><th>名称</th><th>表达式</th><th>输入</th><th>引擎</th><th>更新时间</th><th></th></tr>
      </thead>
      <tbody>
        {saved.map((e) => (
          <tr key={e.id} className={e.id === currentId ? 'current-row' : ''}>
            <td>{e.name}</td>
            <td className="mono">{e.pattern || <i>ε（空串）</i>}</td>
            <td className="mono">{e.input || <i>ε</i>}</td>
            <td>{e.engine === 'backtrack' ? '回溯' : 'NFA'}</td>
            <td>{new Date(e.updatedAt).toLocaleString()}</td>
            <td className="actions">
              <button onClick={() => onOpen(e)}>重开</button>
              <button className="danger" onClick={() => onDelete(e.id)}>删除</button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
