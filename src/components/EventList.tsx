import { useEffect, useRef } from 'react';
import type { TraceEvent } from '../engine/types';

interface Props {
  events: TraceEvent[];
  cursor: number;
  onSelect: (index: number) => void;
}

const TYPE_LABEL: Record<string, string> = {
  visit: '进入候选',
  epsilon: 'ε 迁移',
  consume: '消费码点',
  'guard-fail': '字符判定失败',
  'memo-block': '路径防环拦截',
  backtrack: '回溯',
  'dead-accept': '接受态但输入未尽',
  reject: '拒绝',
  match: '匹配成功',
  budget: '预算耗尽',
  'closure-start': '闭包开始',
  'closure-add': '闭包加入',
  'closure-dedup': '闭包去重',
  'char-start': '处理码点',
  'move-dedup': '迁移合并',
  'dead-set': '活跃集清空',
};

export function EventList({ events, cursor, onSelect }: Props) {
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = listRef.current?.querySelector('.selected');
    el?.scrollIntoView({ block: 'nearest' });
  }, [cursor]);

  return (
    <div className="event-list" ref={listRef}>
      {events.length === 0 && <p className="hint-text">尚未执行。</p>}
      {events.map((e, i) => (
        <button
          key={e.seq}
          className={`event-item type-${e.type} ${i === cursor ? 'selected' : ''}`}
          onClick={() => onSelect(i)}
        >
          <span className="event-seq">#{e.seq}</span>
          <span className="event-type">{TYPE_LABEL[e.type] ?? e.type}</span>
          <span className="event-pos">位置 {e.pos}</span>
          <span className="event-detail">{e.detail}</span>
        </button>
      ))}
    </div>
  );
}
