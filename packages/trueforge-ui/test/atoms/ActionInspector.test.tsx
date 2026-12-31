import { ActionInspector } from '@/atoms/agent-details/ActionInspector.js';
import type { SessionEventItem } from '@/server/types.js';
import { actionHistory } from '@/utils/actionHistory.js';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const turnId = 'turn-A';
const createdAt = '2026-12-28T00:00:00Z';
const base = { createdAt, threadId: 'main' };
const history: SessionEventItem[] = [
  { turnId, event: { type: 'turn.created', id: 'start', turnId, createdAt } },
  {
    turnId,
    event: {
      type: 'model.message',
      id: 'model',
      ...base,
      toolCalls: [
        {
          id: 'call',
          type: 'function',
          function: {
            name: 'create_draft',
            arguments: JSON.stringify({ target: 'release-notes.md', content: 'PRIVATE BODY' }),
          },
        },
      ],
    },
  },
  {
    turnId,
    event: { type: 'tool.approval_required', id: 'ask', ...base, toolCalls: [{ id: 'call', sourceEventId: 'model' }] },
  },
  {
    turnId,
    event: { type: 'user.tool_approval', id: 'choice', ...base, toolCallId: 'call', approval: { status: 'allow' } },
  },
  { turnId, event: { type: 'tool.response', id: 'reply', ...base, toolCallId: 'call', content: 'SECRET OUTPUT' } },
];
const props = {
  sessionId: 'session-A',
  events: history,
  failed: false,
  refreshing: false,
  onRefresh: vi.fn(async () => {}),
};
const proto = HTMLDialogElement.prototype;
const original = ['showModal', 'close'].map(name => [name, Object.getOwnPropertyDescriptor(proto, name)] as const);
beforeEach(() => {
  Object.defineProperty(proto, 'showModal', {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.open = true;
    },
  });
  Object.defineProperty(proto, 'close', {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.open = false;
    },
  });
});
afterEach(() => {
  for (const [name, descriptor] of original) {
    if (descriptor) Object.defineProperty(proto, name, descriptor);
    else Reflect.deleteProperty(proto, name);
  }
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
function open() {
  const trigger = screen.getByRole('button', { name: 'Inspect' });
  trigger.focus();
  fireEvent.click(trigger);
  return screen.getByRole('dialog', { name: 'Action history' });
}
describe('Kneel session evidence', () => {
  it('keeps one action across replay, hides raw arguments and never infers success', () => {
    const result = actionHistory([...history, ...history]);
    expect(result.actions).toHaveLength(1);
    expect(result.actions[0]).toMatchObject({ decision: 'Approved', response: true, target: 'release-notes.md' });
    expect(result.actions[0]?.evidence).toHaveLength(4);
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE BODY|SECRET OUTPUT/);
  });
  it('separates thread identifiers, handles missing sources and redacts other targets', () => {
    const events: SessionEventItem[] = [
      ...history,
      {
        turnId,
        event: {
          type: 'tool.response',
          id: 'orphan',
          threadId: 'child',
          toolCallId: 'call',
          createdAt,
          content: 'success',
        },
      },
      {
        turnId,
        event: {
          type: 'model.message',
          id: 'another',
          ...base,
          toolCalls: [
            { id: 'two', type: 'function', function: { name: 'read', arguments: '{"target":"/private/secret.json"}' } },
          ],
        },
      },
    ];
    const result = actionHistory(events);
    expect(result.incomplete).toBe(true);
    expect(result.actions).toHaveLength(3);
    expect(result.actions[1]?.decision).toBe('Not recorded');
    expect(JSON.stringify(result)).not.toContain('/private/');
  });
  it('does not attach an orphan response to a reused call ID from another turn', () => {
    const result = actionHistory([
      ...history.slice(0, 2),
      { turnId: 'turn-B', event: { type: 'turn.created', id: 'start', turnId: 'turn-B', createdAt } },
      { turnId: 'turn-B', event: { type: 'tool.response', id: 'reply', ...base, toolCallId: 'call', content: 'ok' } },
    ]);
    expect(result.actions).toHaveLength(2);
    expect(result.actions[0]?.response).toBe(false);
    expect(result.actions[1]).toMatchObject({ turnId: 'turn-B', response: true, incomplete: true });
  });
  it('clears the open panel when changing session and never shows old data', () => {
    const { rerender } = render(<ActionInspector {...props} />);
    const panel = open();
    expect(panel).toHaveTextContent('Unverified');
    expect(panel).toHaveTextContent('not the durable action record');
    expect(panel).toHaveTextContent('Approval event');
    expect(panel).not.toHaveTextContent('SECRET OUTPUT');
    expect(panel).not.toHaveTextContent('Retry');
    rerender(<ActionInspector {...props} sessionId="session-B" events={[]} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    const next = open();
    expect(next).toHaveTextContent('No evidence');
    expect(next).not.toHaveTextContent('create_draft');
  });
  it('distinguishes loading, failure, retained history and disconnection', () => {
    const { rerender } = render(<ActionInspector {...props} events={undefined} />);
    const panel = open();
    expect(panel).toHaveTextContent('Loading action history');
    rerender(<ActionInspector {...props} failed events={undefined} />);
    expect(panel).toHaveTextContent('Could not load');
    rerender(<ActionInspector {...props} failed />);
    expect(panel).toHaveTextContent('last available history');
    fireEvent(window, new Event('offline'));
    expect(panel).toHaveTextContent('Disconnected');
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeDisabled();
    fireEvent(window, new Event('online'));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(props.onRefresh).toHaveBeenCalledTimes(1);
  });
  it('keeps incomplete evidence visible when disconnected', () => {
    render(<ActionInspector {...props} events={history.slice(1)} />);
    const panel = open();
    fireEvent(window, new Event('offline'));
    expect(panel).toHaveTextContent('Disconnected');
    expect(panel).toHaveTextContent('Incomplete history');
  });
  for (const width of [390, 1440]) {
    it('provides a responsive drawer and returns focus on cancel at ' + width, () => {
      vi.stubGlobal('innerWidth', width);
      render(<ActionInspector {...props} />);
      const panel = open();
      expect(panel.className).toContain('w-full');
      expect(panel.className).toContain('md:ml-auto');
      screen.getByRole('button', { name: 'Close' }).focus();
      fireEvent(panel, new Event('cancel', { cancelable: true }));
      expect(screen.getByRole('button', { name: 'Inspect' })).toHaveFocus();
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  }
});
