import { isUnknownRecord } from './toolCallParsing.js';

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const PATCH_HEADER = /^--- [^\r\n]+\r?\n\+\+\+ [^\r\n]+\r?\n@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/m;

export function findUnifiedDiff(value: unknown): string | undefined {
  let result = value;
  if (typeof value === 'string') {
    if (PATCH_HEADER.test(value)) return value;
    if (!value.trimStart().startsWith('{')) return undefined;
    try {
      result = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  if (!isUnknownRecord(result)) return undefined;
  for (const fields of [result.structuredContent, result]) {
    if (!isUnknownRecord(fields)) continue;
    for (const name of ['diff', 'patch', 'unifiedDiff', 'unified_diff']) {
      const patch = fields[name];
      if (typeof patch === 'string' && PATCH_HEADER.test(patch)) return patch;
    }
  }
  if (Array.isArray(result.content)) {
    for (const part of result.content) {
      if (isUnknownRecord(part) && typeof part.text === 'string' && PATCH_HEADER.test(part.text)) return part.text;
    }
  }
  return undefined;
}

type DiffLine = {
  text: string;
  kind: 'metadata' | 'hunk' | 'context' | 'addition' | 'deletion';
  oldNumber?: number;
  newNumber?: number;
};

export function parseUnifiedDiff(content: string): DiffLine[] {
  const lines = content.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();

  let oldNumber = 0;
  let newNumber = 0;
  let oldRemaining = 0;
  let newRemaining = 0;

  return lines.map(text => {
    const header = HUNK_HEADER.exec(text);
    if (header) {
      oldNumber = Number(header[1]);
      newNumber = Number(header[3]);
      oldRemaining = Number(header[2] ?? 1);
      newRemaining = Number(header[4] ?? 1);
      return { text, kind: 'hunk' };
    }

    if (oldRemaining > 0 && text.startsWith('-')) {
      oldRemaining--;
      return { text, kind: 'deletion', oldNumber: oldNumber++ };
    }
    if (newRemaining > 0 && text.startsWith('+')) {
      newRemaining--;
      return { text, kind: 'addition', newNumber: newNumber++ };
    }
    if (oldRemaining > 0 && newRemaining > 0 && text.startsWith(' ')) {
      oldRemaining--;
      newRemaining--;
      return { text, kind: 'context', oldNumber: oldNumber++, newNumber: newNumber++ };
    }
    return { text, kind: 'metadata' };
  });
}
