import type { ChatCompletionMessageParam } from 'openai/resources/chat';
import { turnGuidance } from '../../../src/core/runtime/turnGuidance';

function exchange(id: string, args = '{}', content = 'private result'): ChatCompletionMessageParam[] {
  return [
    {
      role: 'assistant',
      tool_calls: [{ id, type: 'function', function: { name: 'read', arguments: args } }],
    },
    { role: 'tool', tool_call_id: id, content },
  ];
}

describe('turn guidance', () => {
  it('detects repeated observations without echoing tool content', () => {
    const hint = turnGuidance([...exchange('a'), ...exchange('b')], undefined, false);
    expect(hint).toContain('Two identical');
    expect(hint).not.toContain('private result');
  });

  it('detects repeated observations across multi-step or batched calls in the same turn', () => {
    const other: ChatCompletionMessageParam[] = [
      {
        role: 'assistant',
        tool_calls: [{ id: 'other', type: 'function', function: { name: 'list', arguments: '{}' } }],
      },
      { role: 'tool', tool_call_id: 'other', content: 'files' },
    ];
    expect(turnGuidance([...exchange('a'), ...other, ...exchange('b')], false, false)).toContain('Two identical');

    const batch: ChatCompletionMessageParam[] = [
      {
        role: 'assistant',
        tool_calls: [
          { id: 'a1', type: 'function', function: { name: 'read', arguments: '{}' } },
          { id: 'a2', type: 'function', function: { name: 'list', arguments: '{}' } },
        ],
      },
      { role: 'tool', tool_call_id: 'a1', content: 'private result' },
      { role: 'tool', tool_call_id: 'a2', content: 'files' },
    ];
    expect(turnGuidance([...batch, ...exchange('b')], false, false)).toContain('Two identical');
  });

  it('ignores replay, changed inputs, new evidence and intervening user messages', () => {
    for (const second of [exchange('a'), exchange('b', '{"x":1}'), exchange('b', '{}', 'updated')]) {
      expect(turnGuidance([...exchange('a'), ...second], false, false)).toBe('');
    }
    expect(turnGuidance([...exchange('a'), { role: 'user', content: 'again' }, ...exchange('b')], false, false)).toBe(
      '',
    );
  });

  it('only suggests batching when enabled and handles structured output independently', () => {
    expect(turnGuidance([], undefined, false)).toBe('');
    expect(turnGuidance([], true, false)).toContain('independent read-only');
    expect(turnGuidance([], false, true)).toContain('required fields');
    expect(turnGuidance([], false, true)).not.toContain('Batch');
  });
});
