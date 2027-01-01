import { spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { buildTrialScore, summarizeResults } from './scorer.mjs';
import { getTasks } from './tasks.mjs';
import { diffWorkspaceSnapshots, prepareTaskWorkspace, snapshotWorkspace } from './workspace.mjs';

function shellQuote(value) {
  if (process.platform === 'win32') {
    return `"${String(value).replace(/"/g, '\\"')}"`;
  }
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function expandCommandTemplate(template, vars) {
  return template.replace(/\{(workspace|prompt_file|memory_file|allowed_paths|task_id|user_data_dir)\}/g, (_, key) =>
    shellQuote(vars[key] ?? ''),
  );
}

function extractCliTelemetry(stdout) {
  const lines = String(stdout || '').split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (line.startsWith('KNEEL_EVAL_METRICS:')) {
      try {
        return JSON.parse(line.slice('KNEEL_EVAL_METRICS:'.length).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

function runCliCommand(command, cwd, env, timeoutMs) {
  return new Promise(resolve => {
    const shell = process.platform === 'win32' ? 'cmd.exe' : '/bin/sh';
    const shellArgs = process.platform === 'win32' ? ['/d', '/s', '/c', command] : ['-lc', command];
    const child = spawn(shell, shellArgs, {
      cwd,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, timeoutMs);

    child.stdout.on('data', chunk => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', chunk => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', error => {
      clearTimeout(timer);
      resolve({
        exitCode: 1,
        stdout,
        stderr: `${stderr}\n${error.message}`.trim(),
        timedOut,
        error: error.message,
      });
    });

    child.on('close', code => {
      clearTimeout(timer);
      resolve({
        exitCode: typeof code === 'number' ? code : 1,
        stdout,
        stderr,
        timedOut,
        error: timedOut ? `Timed out after ${timeoutMs}ms` : code !== 0 ? `CLI exited with code ${code}` : null,
      });
    });
  });
}

async function writePromptArtifacts(ctx, task) {
  const memoryFile = path.join(ctx.metaDir, 'memory.txt');
  const promptFile = path.join(ctx.metaDir, 'prompt.md');

  await fsp.writeFile(memoryFile, ctx.memoryContext, 'utf8');

  const sections = [
    `# Task: ${task.id}`,
    '',
    task.prompt,
    '',
    `Allowed files: ${task.allowedPaths.join(', ')}`,
  ];
  if (ctx.memoryEnabled && ctx.memoryContext) {
    sections.push('', '## Project Memory', ctx.memoryContext);
  }
  await fsp.writeFile(promptFile, `${sections.join('\n')}\n`, 'utf8');

  return { promptFile, memoryFile };
}

export async function runTaskTrial(task, options) {
  const {
    runner = 'reference',
    trial = 1,
    memoryEnabled = true,
    cmd = null,
    timeoutMs = 120_000,
    keepWorkspaces = false,
  } = options;

  if (runner === 'cli' && (typeof cmd !== 'string' || cmd.trim().length === 0)) {
    throw new Error('CLI runner requires a non-empty --cmd template.');
  }

  const ctx = await prepareTaskWorkspace(task, { memoryEnabled });
  const startedAt = performance.now();
  let exitCode = 0;
  let runnerError = null;
  let telemetry = null;

  try {
    if (runner === 'reference') {
      await task.applyReference(ctx.workspace);
    } else if (runner === 'naive') {
      await task.applyNaive(ctx.workspace);
    } else if (runner === 'cli') {
      const { promptFile, memoryFile } = await writePromptArtifacts(ctx, task);
      const vars = {
        workspace: ctx.workspace,
        prompt_file: promptFile,
        memory_file: memoryFile,
        allowed_paths: task.allowedPaths.join(','),
        task_id: task.id,
        user_data_dir: ctx.userDataDir,
      };
      const expanded = expandCommandTemplate(cmd, vars);
      const env = {
        KNEEL_EVAL_WORKSPACE: ctx.workspace,
        KNEEL_EVAL_PROMPT_FILE: promptFile,
        KNEEL_EVAL_MEMORY_FILE: memoryFile,
        KNEEL_EVAL_ALLOWED_PATHS: vars.allowed_paths,
        KNEEL_EVAL_TASK_ID: task.id,
        KNEEL_EVAL_USER_DATA_DIR: ctx.userDataDir,
        KNEEL_EVAL_MEMORY_ENABLED: memoryEnabled ? '1' : '0',
      };
      const cliResult = await runCliCommand(expanded, ctx.workspace, env, timeoutMs);
      exitCode = cliResult.exitCode;
      runnerError = cliResult.error;
      telemetry = extractCliTelemetry(cliResult.stdout);
    } else {
      throw new Error(`Unknown runner "${runner}". Expected reference, naive, or cli.`);
    }

    const durationMs = performance.now() - startedAt;
    const afterSnapshot = await snapshotWorkspace(ctx.workspace);
    const scopeResult = diffWorkspaceSnapshots(ctx.baselineSnapshot, afterSnapshot, task.allowedPaths);
    const taskResult = await task.score(ctx.workspace, ctx);

    return buildTrialScore({
      task,
      runner,
      trial,
      memoryEnabled,
      durationMs,
      exitCode,
      runnerError,
      taskResult,
      scopeResult,
      memoryResult: {
        isolated: ctx.memoryIsolated,
        checks: taskResult.memoryChecks,
      },
      telemetry,
    });
  } finally {
    if (!keepWorkspaces) {
      await ctx.cleanup();
    }
  }
}

export async function runEvaluationSuite(options = {}) {
  const {
    runner = 'reference',
    trials = 1,
    taskIds = null,
    memoryEnabled = true,
    cmd = null,
    timeoutMs = 120_000,
    keepWorkspaces = false,
  } = options;

  const tasks = getTasks(taskIds);
  const rows = [];
  for (let trial = 1; trial <= trials; trial += 1) {
    for (const task of tasks) {
      const row = await runTaskTrial(task, {
        runner,
        trial,
        memoryEnabled,
        cmd,
        timeoutMs,
        keepWorkspaces,
      });
      rows.push(row);
    }
  }
  return {
    rows,
    summary: summarizeResults(rows),
  };
}
