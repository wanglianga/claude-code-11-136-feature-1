// @vitest-environment jsdom
// 真实 DOM 集成测试：挂载整个 App，模拟编辑、单步、切换引擎/标签、错误恢复与改文本重算。
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import App from './App';

// 告知 React 当前处于 act 测试环境，消除 act(...) 警告。
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  // jsdom 未实现 scrollIntoView。
  Element.prototype.scrollIntoView = function () {};
});

afterEach(() => {
  act(() => container.remove());
});

const flush = () => new Promise((r) => setTimeout(r, 0));

const buttonByText = (text: string): HTMLButtonElement => {
  const btn = [...container.querySelectorAll('button')].find((b) =>
    b.textContent?.includes(text),
  ) as HTMLButtonElement | undefined;
  if (!btn) throw new Error(`找不到按钮：${text}`);
  return btn;
};

async function mount() {
  await act(async () => {
    createRoot(container).render(<App />);
    await flush();
  });
}

describe('App 真实 DOM 交互', () => {
  it('默认实验渲染并给出不匹配结论与 NFA 图', async () => {
    await mount();
    expect(container.textContent).toContain('正则构造与匹配实验台');
    expect(container.querySelector('svg[aria-label="Thompson NFA 图"]')).toBeTruthy();
    expect(container.textContent).toContain('不匹配');
    expect(container.textContent).toContain('真实候选程序状态');
  });

  it('单步推进：事件序号增长，输入边界随位置移动', async () => {
    await mount();
    const before = container.querySelector('.event-headline b')?.textContent;
    await act(async () => {
      buttonByText('下一步').click();
      await flush();
    });
    const after = container.querySelector('.event-headline b')?.textContent;
    expect(after).not.toBe(before);
    expect(after).toBe('事件 #1');
    // 事件流中对应项被选中
    expect(container.querySelector('.event-item.selected')).toBeTruthy();
    // 边界条存在且当前位置高亮
    expect(container.querySelector('.input-strip')).toBeTruthy();
  });

  it('切换到 NFA 模拟机：出现闭包事件且结论仍为不匹配', async () => {
    await mount();
    const select = container.querySelector('select') as HTMLSelectElement;
    await act(async () => {
      select.value = 'nfa';
      select.dispatchEvent(new window.Event('change', { bubbles: true }));
      await flush();
    });
    expect(container.textContent).toContain('NFA 模拟机');
    expect(container.textContent).toContain('不匹配');
    // NFA 引擎事件流含闭包类事件
    expect(container.textContent).toMatch(/闭包/);
  });

  it('错误恢复：连续量词报错且不展示编译结构，改回后恢复', async () => {
    await mount();
    const textarea = container.querySelector('textarea.editor-textarea') as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(textarea, 'a**');
      textarea.dispatchEvent(new window.Event('input', { bubbles: true }));
      await flush();
    });
    expect(container.textContent).toContain('连续量词不允许');
    expect(container.querySelector('svg[aria-label="Thompson NFA 图"]')).toBeFalsy();
    await act(async () => {
      setter.call(textarea, 'a*');
      textarea.dispatchEvent(new window.Event('input', { bubbles: true }));
      await flush();
    });
    expect(container.querySelector('svg[aria-label="Thompson NFA 图"]')).toBeTruthy();
  });

  it('只改输入即重开匹配：aaab 对 (a|aa)*b 变为匹配', async () => {
    await mount();
    const inputs = container.querySelectorAll('textarea');
    const inputEditor = [...inputs].find((t) => t.classList.contains('input-editor')) as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(inputEditor, 'aaab');
      inputEditor.dispatchEvent(new window.Event('input', { bubbles: true }));
      await flush();
    });
    expect(container.textContent).toContain('匹配：整个输入属于该语言');
  });

  it('标签页切换：AST、基准面板、已存实验均可打开', async () => {
    await mount();
    await act(async () => {
      buttonByText('解析结构 AST').click();
    });
    expect(container.querySelector('svg[aria-label="抽象语法树"]')).toBeTruthy();

    await act(async () => {
      buttonByText('对照基准').click();
    });
    expect(container.textContent).toContain('等待');
    expect(container.querySelector('.bench-table')).toBeTruthy();

    await act(async () => {
      buttonByText('已存实验').click();
    });
    expect(container.textContent).toContain('还没有保存的实验');
  });

  it('预设按钮一键载入 (a?)* 空串实验并判定匹配', async () => {
    await mount();
    await act(async () => {
      buttonByText('(a?)* 空串').click();
    });
    expect(container.textContent).toContain('匹配：整个输入属于该语言');
  });

  it('预算耗尽时明确显示尚未完成', async () => {
    await mount();
    const numInputs = container.querySelectorAll('input[type="number"]');
    const eventBudget = numInputs[0] as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    await act(async () => {
      setter.call(eventBudget, '5');
      eventBudget.dispatchEvent(new window.Event('input', { bubbles: true }));
      await flush();
    });
    expect(container.textContent).toContain('预算耗尽');
    expect(container.textContent).toContain('尚未完成');
  });
});
