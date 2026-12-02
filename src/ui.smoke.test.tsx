// UI 冒烟测试：用 react-dom/server 渲染整个 App，
// 验证编辑器联动、引擎执行、SVG 结构与基准面板在无浏览器环境下也能无异常产出。
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import App from './App';
import { BenchmarkPanel } from './components/BenchmarkPanel';

describe('App 服务端渲染冒烟', () => {
  it('默认实验 (a|aa)*b / aaaa 完整渲染', () => {
    const html = renderToString(<App />);
    expect(html).toContain('正则构造与匹配实验台');
    expect(html).toContain('Thompson NFA');
    // NFA 图与事件流确实产出
    expect(html).toContain('aria-label="Thompson NFA 图"');
    expect(html).toContain('状态迁移事件流');
    // 默认输入为全 a 串且模式要求结尾 b：结论应为不匹配
    expect(html).toContain('不匹配');
    // 真实候选状态以 #id 形式出现
    expect(html).toMatch(/#\d+/);
  });

  it('基准面板可独立渲染并包含双引擎指标', () => {
    const html = renderToString(createElement(BenchmarkPanel));
    expect(html).toContain('对照基准');
    expect(html).toContain('回溯机展开次数');
    expect(html).toContain('均不匹配');
  });
});
