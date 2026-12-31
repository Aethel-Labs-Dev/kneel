import { consecutiveReadGroups, summarizeToolActivity } from '@/utils/toolActivitySummary.js';
import { describe, expect, it } from 'vitest';

describe('tool activity summaries', () => {
  it('summarizes file reads and edits from structured data', () => {
    expect(
      summarizeToolActivity({ toolName: 'read_multiple_files', argsText: '{"paths":["a","b","c","d"]}' })?.label,
    ).toBe('Read 4 files');
    expect(
      summarizeToolActivity({
        toolName: 'edit_file',
        argsText: '{"path":"src/auth.ts"}',
        result: { additions: 12, deletions: 3 },
      })?.label,
    ).toBe('Edited auth.ts +12 -3');
  });

  it('summarizes a completed test without exposing command arguments', () => {
    const result = { response: { exitCode: 1, result: '2 failed, 12 passed' } };
    expect(
      summarizeToolActivity({
        toolName: 'sandbox_exec',
        argsText: '{"command":"npm test --private-arg value"}',
        result,
      })?.label,
    ).toBe('Ran npm test: 2 failed');
    expect(
      summarizeToolActivity({ toolName: 'sandbox_exec', argsText: '{"command":"cat a.txt | grep key"}' })?.kind,
    ).toBe('command');
  });

  it('groups consecutive reads and splits on approvals and other activity', () => {
    const read = (toolCallId: string, approval?: object) => ({
      type: 'tool-call',
      toolCallId,
      toolName: 'read_file',
      approval,
    });
    const groups = consecutiveReadGroups([
      read('a'),
      read('b'),
      { type: 'text' },
      read('c'),
      read('d', { id: 'approval' }),
      read('e'),
      read('f'),
    ]);
    expect([...groups]).toEqual([
      ['a', { key: 'group-reads-a', files: 2 }],
      ['b', { key: 'group-reads-a', files: 2 }],
      ['e', { key: 'group-reads-e', files: 2 }],
      ['f', { key: 'group-reads-e', files: 2 }],
    ]);
  });
});
