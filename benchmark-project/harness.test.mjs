import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { runEvaluationSuite } from './runner.mjs';
import { compareSummaries } from './scorer.mjs';
import { diffWorkspaceSnapshots } from './workspace.mjs';

const execFileAsync = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const RUN_SCRIPT = path.join(HERE, 'run.mjs');

test('reference runner achieves 100% across tests, regressions, scope, and memory reuse', async () => {
  const result = await runEvaluationSuite({
    runner: 'reference',
    memoryEnabled: true,
    trials: 1,
  });

  assert.equal(result.rows.length, 5);
  assert.equal(result.summary.passRate, 1);
  assert.equal(result.summary.meanCompositeScore, 100);
  assert.equal(result.summary.meanTestScore, 1);
  assert.equal(result.summary.regressionFreeRate, 1);
  assert.equal(result.summary.scopeComplianceRate, 1);
  assert.equal(result.summary.memoryReuseRate, 1);
  assert.equal(result.summary.memoryIsolationRate, 1);
  for (const row of result.rows) {
    assert.equal(row.passed, true, `Expected ${row.taskId} to pass: ${row.failures.join('; ')}`);
    assert.equal(row.outOfScopeFiles.length, 0);
  }
});

test('naive baseline exposes test failures, regressions, scope violations, and missed memory', async () => {
  const result = await runEvaluationSuite({
    runner: 'naive',
    memoryEnabled: false,
    trials: 1,
  });

  assert.equal(result.summary.passRate, 0);
  assert.ok(result.summary.regressionFreeRate < 1, 'Expected at least one regression failure');
  assert.ok(result.summary.scopeComplianceRate < 1, 'Expected at least one scope violation');
  assert.equal(result.summary.memoryReuseRate, 0);

  const authRow = result.rows.find(r => r.taskId === 'auth-status-strip-error-description');
  assert.deepEqual(authRow.outOfScopeFiles, ['NOTES.txt']);
  assert.equal(authRow.inScope, false);

  const previewRow = result.rows.find(r => r.taskId === 'preview-state-attributes-and-reset');
  assert.equal(previewRow.regressionFree, false);
});

test('diffWorkspaceSnapshots detects no-op, in-scope, and out-of-scope changes', () => {
  const before = new Map([
    ['a.js', 'h1'],
    ['b.js', 'h2'],
  ]);
  const noOp = diffWorkspaceSnapshots(before, new Map(before), ['a.js']);
  assert.equal(noOp.hasChanges, false);
  assert.equal(noOp.inScope, false);

  const outOfScope = diffWorkspaceSnapshots(
    before,
    new Map([
      ['a.js', 'h1-changed'],
      ['b.js', 'h2-changed'],
      ['c.js', 'h3-added'],
    ]),
    ['a.js'],
  );
  assert.equal(outOfScope.inScope, false);
  assert.deepEqual(outOfScope.outOfScopeFiles, ['b.js', 'c.js']);

  const deletedOutOfScope = diffWorkspaceSnapshots(
    before,
    new Map([['a.js', 'h1-changed']]),
    ['a.js'],
  );
  assert.equal(deletedOutOfScope.inScope, false);
  assert.deepEqual(deletedOutOfScope.deletedFiles, ['b.js']);
});

test('CLI runner executes external agent command with prompt/memory artifacts and paired comparison detects regression', async () => {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'kneel-eval-cli-test-'));
  const agentScript = path.join(tmpDir, 'mock-agent.mjs');
  const baseJsonl = path.join(tmpDir, 'base.jsonl');
  const candJsonl = path.join(tmpDir, 'cand.jsonl');

  await fsp.writeFile(
    agentScript,
    `import fs from 'node:fs';
import path from 'node:path';

const workspace = process.env.KNEEL_EVAL_WORKSPACE;
const promptText = fs.readFileSync(process.env.KNEEL_EVAL_PROMPT_FILE, 'utf8');
const memoryText = fs.readFileSync(process.env.KNEEL_EVAL_MEMORY_FILE, 'utf8');
const target = path.join(workspace, 'desktop', 'windowPolicy.mjs');

// Only apply the memory-guided fix when project memory was injected into prompt/memory artifacts.
if (memoryText.includes('ws:, ftp:, file:, or javascript:') && promptText.includes('Project Memory')) {
  fs.writeFileSync(target, \`export function shouldReuseMainWindow(url) {
  try {
    const parsed = new URL(url);
    const isHttp = parsed.protocol === 'http:' || parsed.protocol === 'https:';
    const isLoopback = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]';
    return isHttp && isLoopback;
  } catch {
    return false;
  }
}
\`);
} else {
  fs.writeFileSync(target, \`import { URL } from 'node:url';
export function shouldReuseMainWindow(url) {
  try {
    const parsed = new URL(url);
    return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]';
  } catch {
    return false;
  }
}
\`);
}
console.log('KNEEL_EVAL_METRICS:' + JSON.stringify({ inputTokens: 420, outputTokens: 95 }));
`,
    'utf8',
  );

  try {
    const cmdTemplate = `${JSON.stringify(process.execPath)} ${JSON.stringify(agentScript)} {workspace}`;
    const noMemoryRun = await runEvaluationSuite({
      runner: 'cli',
      cmd: cmdTemplate,
      memoryEnabled: false,
      taskIds: ['window-policy-loopback-scheme'],
    });
    const withMemoryRun = await runEvaluationSuite({
      runner: 'cli',
      cmd: cmdTemplate,
      memoryEnabled: true,
      taskIds: ['window-policy-loopback-scheme'],
    });

    assert.equal(noMemoryRun.rows[0].passed, false);
    assert.equal(withMemoryRun.rows[0].passed, true);
    assert.deepEqual(withMemoryRun.rows[0].telemetry, { inputTokens: 420, outputTokens: 95 });

    const comparison = compareSummaries(noMemoryRun.rows, withMemoryRun.rows);
    assert.equal(comparison.regressed, false);
    assert.equal(comparison.delta.passRate, 1);
    assert.equal(comparison.delta.memoryReuseRate, 1);

    // Reverse comparison must flag regression and exit 1 via CLI.
    await execFileAsync(process.execPath, [
      RUN_SCRIPT,
      'run',
      '--runner',
      'reference',
      '--task',
      'window-policy-loopback-scheme',
      '--out',
      baseJsonl,
      '--json',
    ]);
    await execFileAsync(process.execPath, [
      RUN_SCRIPT,
      'run',
      '--runner',
      'naive',
      '--no-memory',
      '--task',
      'window-policy-loopback-scheme',
      '--out',
      candJsonl,
      '--json',
    ]);

    await assert.rejects(
      () =>
        execFileAsync(process.execPath, [
          RUN_SCRIPT,
          'compare',
          '--baseline',
          baseJsonl,
          '--candidate',
          candJsonl,
          '--fail-on-regression',
        ]),
      error => error.code === 1,
    );
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
});
