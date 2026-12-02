// @vitest-environment jsdom
// 查找与替换面板的真实 DOM 集成测试：
// 题目关键用例的清单/组三态/预览、零长表情推进、逐项排除重建、模板校验、
// 预算中断禁提交、确认写回源文，以及保存后重开恢复模板与排除项并重算。
import 'fake-indexeddb/auto';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import App from './App';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  Element.prototype.scrollIntoView = function () {};
});

afterEach(() => {
  act(() => container.remove());
});

const flush = () => new Promise((r) => setTimeout(r, 0));

async function waitFor(predicate: () => boolean, timeout = 4000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('waitFor 超时');
}

/**
 * 等待并周期性用 act 排空 React 调度：
 * 经过 IndexedDB 等真实异步回调后的 setState，需要在 act 作用域内推进定时器才会刷新 DOM。
 */
async function waitForAct(predicate: () => boolean, timeout = 5000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    if (predicate()) return;
  }
  throw new Error('waitForAct 超时');
}

async function mount() {
  await act(async () => {
    createRoot(container).render(<App />);
    await flush();
    await flush();
  });
}

const clickButton = (text: string, scope: ParentNode = container) => {
  const btn = [...scope.querySelectorAll('button')].find((b) => b.textContent?.includes(text)) as
    | HTMLButtonElement
    | undefined;
  if (!btn) throw new Error(`找不到按钮：${text}`);
  return btn;
};

const setTextareaValue = (ta: HTMLTextAreaElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
  setter.call(ta, value);
  ta.dispatchEvent(new window.Event('input', { bubbles: true }));
};

const setInputValue = (input: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
  setter.call(input, value);
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
};

const openFindTab = async () => {
  await act(async () => {
    clickButton('查找与替换（编号捕获）').click();
    await flush();
  });
  expect(container.querySelector('[aria-label="查找与替换实验台"]')).toBeTruthy();
};

const loadExample = async (namePart: string) => {
  await act(async () => {
    clickButton(namePart, container.querySelector('[aria-label="查找与替换实验台"]')!).click();
    await flush();
    await flush();
  });
};

const previewText = () => container.querySelector('[aria-label="替换预览"]')?.textContent ?? '';

describe('查找与替换面板', () => {
  it('题目用例 ((a)|ab)+c / aabc：清单与组三态正确，预览为 【ab】【】', async () => {
    await mount();
    await openFindTab();
    await loadExample('题目用例');

    // 一个命中卡片，整段原文 aabc
    const cards = container.querySelectorAll('.hit-item');
    expect(cards).toHaveLength(1);
    expect(cards[0].querySelector('.hit-text')?.textContent).toContain('aabc');

    // 组1 = ab（已参与、有值）；组2 = 未参与 null
    const groupRows = container.querySelectorAll('.group-row');
    expect(groupRows).toHaveLength(2);
    expect(groupRows[0].getAttribute('data-group')).toBe('1');
    expect(groupRows[0].textContent).toContain('ab');
    expect(groupRows[0].className).toContain('g-filled');
    expect(groupRows[1].getAttribute('data-group')).toBe('2');
    expect(groupRows[1].textContent).toContain('未参与（null）');
    expect(groupRows[1].className).toContain('g-not-participated');

    // 模板 【$1】【$2】：未参与组替为空串
    await waitFor(() => previewText() === '【ab】【】');
    expect(previewText()).toBe('【ab】【】');

    // 策略度量表给出两策略一致性
    expect(container.textContent).toContain('一致 ✓');
    expect(container.querySelector('.growth-table')).toBeTruthy();
  });

  it('零长命中 () 对 🚲x：预览 _🚲_x_，确认后写回左侧源文且不吞表情', async () => {
    await mount();
    await openFindTab();
    await loadExample('零长边界');

    await waitFor(() => previewText() === '_🚲_x_');
    // 三个零长命中标记
    expect(container.querySelectorAll('.sv-zero')).toHaveLength(3);
    expect(container.querySelectorAll('.hit-item')).toHaveLength(3);

    // 确认前左侧源文保持不变（预览只是派生结果）
    const sourceEditorBefore = container.querySelector('textarea.input-editor') as HTMLTextAreaElement;
    expect(sourceEditorBefore.value).toBe('🚲x');

    const applyBtn = clickButton('确认替换并写回源文', container.querySelector('[aria-label="查找与替换实验台"]')!);
    expect((applyBtn as HTMLButtonElement).disabled).toBe(false);
    await act(async () => {
      applyBtn.click();
      await flush();
    });

    const sourceEditor = container.querySelector('textarea.input-editor') as HTMLTextAreaElement;
    expect(sourceEditor.value).toBe('_🚲_x_');
  });

  it('逐项排除命中后重建预览：(a|aa)/aaaa 排除第 2 项 => [a]a[a][a]，确认写回', async () => {
    await mount();
    await openFindTab();
    await loadExample('逐项排除');
    await waitFor(() => previewText() === '[a][a][a][a]');

    const card1 = container.querySelector('.hit-item[data-ordinal="1"]')!;
    const excludeBtn = card1.querySelector('.exclude-btn') as HTMLButtonElement;
    await act(async () => {
      excludeBtn.click();
      await flush();
    });
    await waitFor(() => previewText() === '[a]a[a][a]');
    expect(card1.className).toContain('excluded');

    await act(async () => {
      clickButton('确认替换并写回源文', container.querySelector('[aria-label="查找与替换实验台"]')!).click();
      await flush();
    });
    const sourceEditor = container.querySelector('textarea.input-editor') as HTMLTextAreaElement;
    expect(sourceEditor.value).toBe('[a]a[a][a]');
  });

  it('模板未知编号定位拒绝并禁用确认；$$ 与组内美元原样渲染', async () => {
    await mount();
    await openFindTab();
    await loadExample('题目用例');
    await waitFor(() => previewText() === '【ab】【】');

    const tpl = container.querySelector('input[aria-label="替换模板"]') as HTMLInputElement;
    await act(async () => {
      setInputValue(tpl, '$3');
      await flush();
    });
    expect(container.textContent).toContain('未知编号');
    const applyBtn = clickButton('确认替换并写回源文', container.querySelector('[aria-label="查找与替换实验台"]')!) as HTMLButtonElement;
    expect(applyBtn.disabled).toBe(true);

    // 转义美元示例：模板 $$=$1，组1 原文为 $1，输出 $=$1（组内容不二次解释）
    await loadExample('转义美元');
    await waitFor(() => previewText() === '$=$1');
    expect(tpl.value).toBe('$$=$1');
  });

  it('查找预算中断：清单标未查完且确认按钮禁用', async () => {
    await mount();
    await openFindTab();
    const budget = container.querySelector('input[aria-label="查找展开预算"]') as HTMLInputElement;
    await act(async () => {
      setInputValue(budget, '3');
      await flush();
    });
    await loadExample('零长边界');

    await waitFor(() => container.textContent?.includes('未查完') === true);
    expect(container.querySelector('.find-status.is-truncated')).toBeTruthy();
    const applyBtn = clickButton('确认替换并写回源文', container.querySelector('[aria-label="查找与替换实验台"]')!) as HTMLButtonElement;
    expect(applyBtn.disabled).toBe(true);
    // 预算很小，只保留部分命中
    expect(container.querySelectorAll('.hit-item').length).toBeLessThan(3);
  });

  it('表达式触发空体量词拒绝时面板报错且不可确认（基础整串实验不受影响）', async () => {
    await mount();
    await openFindTab();
    const patternEditor = container.querySelector('textarea.editor-textarea') as HTMLTextAreaElement;
    await act(async () => {
      setTextareaValue(patternEditor, '(a?)*');
      await flush();
    });
    expect(container.querySelector('.find-pattern-error')?.textContent).toContain('量词');
    const applyBtn = clickButton('确认替换并写回源文', container.querySelector('[aria-label="查找与替换实验台"]')!) as HTMLButtonElement;
    expect(applyBtn.disabled).toBe(true);
    // 左侧整串实验仍给出匹配结论（(a?)* 对默认 aaaa? 不匹配；切空输入预设验证）
    await act(async () => {
      clickButton('(a?)* 空串').click();
      await flush();
    });
    expect(container.textContent).toContain('匹配：整个输入属于该语言');
  });

  it('保存后重开：恢复模板与排除项，命中/组/预览按同一语义重算', async () => {
    await mount();
    await openFindTab();
    await loadExample('零长边界');
    await waitFor(() => previewText() === '_🚲_x_');

    // 排除 ordinal=1（表情与 x 之间的边界）
    const card1 = container.querySelector('.hit-item[data-ordinal="1"]')!;
    await act(async () => {
      (card1.querySelector('.exclude-btn') as HTMLButtonElement).click();
      await flush();
    });
    await waitFor(() => previewText() === '_🚲x_');

    // 保存到 IndexedDB（保存链含真实 IDB 异步，用 act 泵等待 toast 与列表刷新）
    await act(async () => {
      clickButton('保存到 IndexedDB').click();
      await flush();
    });
    await waitForAct(() => container.textContent?.includes('实验已保存') === true);
    await waitForAct(() =>
      [...container.querySelectorAll('button')].some((b) => b.textContent?.includes('已存实验 (1)')),
    );

    // 打开已存实验列表并重开
    await act(async () => {
      clickButton('已存实验 (1)').click();
      await flush();
    });
    await waitForAct(() => !!container.querySelector('.saved-table tbody tr'));
    await act(async () => {
      clickButton('重开', container.querySelector('.saved-table')!).click();
      await flush();
      await flush();
    });

    // 重开后自动回到查找页，模板恢复为 _，排除项 [1] 恢复，预览为重算结果
    const tpl = container.querySelector('input[aria-label="替换模板"]') as HTMLInputElement;
    await waitForAct(() => tpl.value === '_');
    expect(container.querySelectorAll('.hit-item')).toHaveLength(3);
    await waitForAct(() => previewText() === '_🚲x_');
    expect(container.querySelector('.hit-item[data-ordinal="1"]')?.className).toContain('excluded');
  });
});
