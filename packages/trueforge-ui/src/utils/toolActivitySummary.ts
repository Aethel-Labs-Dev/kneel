import { parseMcpToolArgs, parseSandboxArgs, parseSandboxResult, SANDBOX_TOOL_NAMES } from './toolCallParsing.js';

type ToolActivity = {
  toolName: string;
  argsText?: string | undefined;
  result?: unknown;
};

type Summary = { kind: 'read' | 'edit' | 'command'; label: string; files: number };

function record(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try {
      return record(JSON.parse(value) as unknown);
    } catch {
      return {};
    }
  }
  return value != null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function basename(path: string) {
  return path.replaceAll('\\', '/').split('/').filter(Boolean).at(-1)?.slice(0, 80);
}

function pathsFrom(input: Record<string, unknown>): string[] {
  const paths = input.paths ?? input.files ?? input.file_path ?? input.filePath ?? input.path;
  return (Array.isArray(paths) ? paths : [paths]).flatMap(value => {
    const path = typeof value === 'string' ? value : record(value).path;
    return typeof path === 'string' && path.trim() ? [path] : [];
  });
}

function readSummary(paths: string[]): Summary {
  const name = paths.length === 1 ? basename(paths[0]!) : undefined;
  const label = name ? `Read ${name}` : paths.length ? `Read ${paths.length} files` : 'Read file';
  return { kind: 'read', label, files: paths.length || 1 };
}

function changedLines(output: Record<string, unknown>): string {
  const added = output.linesAdded ?? output.additions ?? output.lines_added;
  const removed = output.linesRemoved ?? output.deletions ?? output.lines_removed;
  const plus = typeof added === 'number' && Number.isInteger(added) && added >= 0 ? `+${added}` : '';
  const minus = typeof removed === 'number' && Number.isInteger(removed) && removed >= 0 ? `-${removed}` : '';
  return [plus, minus].filter(Boolean).join(' ');
}

export function summarizeToolActivity({ toolName, argsText, result }: ToolActivity): Summary | undefined {
  const { innerToolName, input } = parseMcpToolArgs(argsText);
  const name = (toolName === 'call_tool' && innerToolName ? innerToolName : toolName).toLowerCase();
  const paths = pathsFrom(record(toolName === 'call_tool' ? input : argsText));
  if (/^(?:read_file|read_files|read_text_file|read_multiple_files)$/.test(name)) return readSummary(paths);
  if (/^(?:edit_file|write_file|replace_in_file|apply_patch)$/.test(name)) {
    const target = paths.length > 1 ? `${paths.length} files` : (basename(paths[0] ?? '') ?? 'file');
    const lines = changedLines(record(result));
    const verb = result == null ? 'Edit' : 'Edited';
    return { kind: 'edit', label: `${verb} ${target}${lines ? ` ${lines}` : ''}`, files: paths.length || 1 };
  }
  if (!SANDBOX_TOOL_NAMES.has(name)) return undefined;

  const { command } = parseSandboxArgs(argsText);
  const read = command?.trim().match(/^(?:cat|Get-Content)\s+([\w./\\-]+)$/i);
  if (read?.[1] && !read[1].startsWith('-')) return readSummary([read[1]]);

  const test = command?.trim().match(/^(?:(?:npm|pnpm|yarn|bun|cargo|go)\s+test|pytest)(?=\s|$)/i)?.[0];
  if (!test) return { kind: 'command', label: 'Run command', files: 0 };
  const output = typeof result === 'string' ? result : result == null ? undefined : JSON.stringify(result);
  const { exitCode, resultText } = parseSandboxResult(output);
  const failed = resultText?.match(/\b(\d+) failed\b/i)?.[1];
  const label = exitCode == null ? `Run ${test}` : `Ran ${test}${failed ? `: ${failed} failed` : ''}`;
  return { kind: 'command', label, files: 0 };
}

type ReadPart = ToolActivity & { type: 'tool-call'; toolCallId: string; approval?: unknown };

/** A tool, message, or approval boundary ends a read group. */
export function consecutiveReadGroups(parts: readonly ({ type: string } | undefined)[]) {
  const groups = new Map<string, { key: `group-reads-${string}`; files: number }>();
  let reads: { id: string; files: number }[] = [];
  const flush = () => {
    if (reads.length > 1) {
      const group = {
        key: `group-reads-${reads[0]!.id}` as const,
        files: reads.reduce((count, read) => count + read.files, 0),
      };
      for (const read of reads) groups.set(read.id, group);
    }
    reads = [];
  };
  for (const part of parts) {
    const tool = part?.type === 'tool-call' ? (part as ReadPart) : undefined;
    const summary = tool?.approval == null && tool ? summarizeToolActivity(tool) : undefined;
    if (tool && summary?.kind === 'read') reads.push({ id: tool.toolCallId, files: summary.files });
    else flush();
  }
  flush();
  return groups;
}
