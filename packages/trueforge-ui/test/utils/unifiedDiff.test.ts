import { describe, expect, it } from 'vitest';

import { findUnifiedDiff, parseUnifiedDiff } from '@/utils/unifiedDiff.js';

const patch = [
  '--- a/src/auth.ts',
  '+++ b/src/auth.ts',
  '@@ -2,3 +2,3 @@',
  ' authorize();',
  '---old',
  '+++new',
  ' finish();',
  'diff --git a/src/config.ts b/src/config.ts',
  '--- /dev/null',
  '+++ b/src/config.ts',
  '@@ -0,0 +1 @@',
  '+export const enabled = true;',
  '\\ No newline at end of file',
].join('\n');

describe('unified diff', () => {
  it.each([
    patch,
    JSON.stringify({ patch }),
    { structuredContent: { unified_diff: patch } },
    { content: [{ text: 'Updated files' }, { text: patch }] },
  ])('finds a patch in tool output', result => {
    expect(findUnifiedDiff(result)).toBe(patch);
  });

  it('keeps CRLF patch text intact for copy and numbers each hunk independently', () => {
    const windowsPatch = patch.replaceAll('\n', '\r\n');
    expect(findUnifiedDiff(windowsPatch)).toBe(windowsPatch);
    const lines = parseUnifiedDiff(windowsPatch);
    expect(lines[3]).toEqual({ text: ' authorize();', kind: 'context', oldNumber: 2, newNumber: 2 });
    expect(lines[4]).toEqual({ text: '---old', kind: 'deletion', oldNumber: 3 });
    expect(lines[5]).toEqual({ text: '+++new', kind: 'addition', newNumber: 3 });
    expect(lines[6]).toEqual({ text: ' finish();', kind: 'context', oldNumber: 4, newNumber: 4 });
    expect(lines[9]).toEqual({ text: '+++ b/src/config.ts', kind: 'metadata' });
    expect(lines[11]).toEqual({ text: '+export const enabled = true;', kind: 'addition', newNumber: 1 });
    expect(lines[12]?.kind).toBe('metadata');
  });

  it.each([
    { additions: 1, deletions: 1 },
    { patch: 'diff --git a/file b/file\nBinary files differ' },
    '---\n+++\nregular output',
    undefined,
  ])('leaves non-patch results in the existing response view', result => {
    expect(findUnifiedDiff(result)).toBeUndefined();
  });
});
