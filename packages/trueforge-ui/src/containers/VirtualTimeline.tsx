'use client';

import { MessageByIndexProvider } from '@assistant-ui/core/react';
import { useAuiState } from '@assistant-ui/react';
import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/react-virtual';
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ComponentType } from 'react';

const VIEWPORT_SELECTOR = '[data-slot="aui_thread-viewport"]';
export const VIRTUAL_TIMELINE_THRESHOLD = 40;

export function VirtualTimeline({
  Message,
  focusedMessageId,
}: {
  Message: ComponentType;
  focusedMessageId?: string | undefined;
}) {
  // The list subscribes to its structure. Each message provider subscribes to
  // its own content, so a token arriving in the tail doesn't update the list.
  const messageKey = useAuiState(s => s.thread.messages.map(message => message.id).join('\u0000'));
  const pendingKeys = useAuiState(s =>
    s.thread.messages
      .filter(
        message =>
          message.role === 'assistant' &&
          message.content.some(
            part => part.type === 'tool-call' && part.approval != null && part.approval.approved == null,
          ),
      )
      .map(message => message.id)
      .join('\u0000'),
  );
  const ids = useMemo(() => (messageKey ? messageKey.split('\u0000') : []), [messageKey]);
  const pendingIndices = useMemo(() => {
    const pending = new Set(pendingKeys ? pendingKeys.split('\u0000') : []);
    return ids.flatMap((id, index) => (pending.has(id) ? [index] : []));
  }, [ids, pendingKeys]);
  const focusedIndex = focusedMessageId === undefined ? -1 : ids.indexOf(focusedMessageId);
  const listRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState<HTMLElement | null>(null);
  const [scrollMargin, setScrollMargin] = useState(0);

  useLayoutEffect(() => {
    const list = listRef.current;
    const scrollRoot = list?.closest<HTMLElement>(VIEWPORT_SELECTOR);
    if (!list || !scrollRoot) return;
    setViewport(scrollRoot);
    const updateMargin = () =>
      setScrollMargin(list.getBoundingClientRect().top - scrollRoot.getBoundingClientRect().top + scrollRoot.scrollTop);
    updateMargin();
    const observer = new ResizeObserver(updateMargin);
    observer.observe(scrollRoot);
    if (list.parentElement) observer.observe(list.parentElement);
    return () => observer.disconnect();
  }, []);

  const getItemKey = useCallback((index: number) => ids[index] ?? index, [ids]);
  const rangeExtractor = useCallback(
    (range: Range) => {
      // Keep pending decisions mounted so the inspector can focus them directly,
      // even when their message is outside the visible window.
      const indices = [...defaultRangeExtractor(range), ...pendingIndices];
      if (focusedIndex >= 0) indices.push(focusedIndex);
      return [...new Set(indices)].sort((a, b) => a - b);
    },
    [focusedIndex, pendingIndices],
  );
  const virtualizer = useVirtualizer({
    count: ids.length,
    estimateSize: () => 148,
    gap: 12,
    getScrollElement: () => viewport,
    getItemKey,
    overscan: 6,
    rangeExtractor,
    scrollMargin,
  });

  return (
    <div
      ref={listRef}
      data-slot="kneel-timeline"
      className="relative w-full min-w-0"
      style={{ height: virtualizer.getTotalSize() }}
    >
      {virtualizer.getVirtualItems().map(item => (
        <div
          key={item.key}
          ref={virtualizer.measureElement}
          data-index={item.index}
          data-timeline-message-id={ids[item.index]}
          tabIndex={-1}
          className="absolute inset-x-0 top-0"
          style={{ transform: `translateY(${item.start - scrollMargin}px)` }}
        >
          <MessageByIndexProvider index={item.index}>
            <Message />
          </MessageByIndexProvider>
        </div>
      ))}
    </div>
  );
}
