#!/usr/bin/env node
import fsp from 'node:fs/promises';
import path from 'node:path';
import { runEvaluationSuite } from './runner.mjs';
import { compareSummaries } from './scorer.mjs';
import { TASKS } from './tasks.mjs';

function parseArgs(argv) {
  const args = {
    mode: 'run',
    runner: 'reference',
    trials: 1,
    tasks: [],
    memoryEnabled: true,
    cmd: null,
    timeoutMs: 120_000,
    out: null,
    baseline: null,
    candidate: null,
    json: false,
    keepWorkspaces: false,
    failOnRegression: false,
  };

  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--runner') {
      args.runner = argv[++i];
    } else if (token === '--trials') {
      args.trials = Number.parseInt(argv[++i], 10);
    } else if (token === '--task') {
      args.tasks.push(argv[++i]);
    } else if (token === '--no-memory') {
      args.memoryEnabled = false;
    } else if (token === '--cmd') {
      args.cmd = argv[++i];
    } else if (token === '--timeout-ms') {
      args.timeoutMs = Number.parseInt(argv[++i], 10);
    } else if (token === '--out') {
      args.out = argv[++i];
    } else if (token === '--baseline') {
      args.baseline = argv[++i];
    } else if (token === '--candidate') {
      args.candidate = argv[++i];
    } else if (token === '--json') {
      args.json = true;
    } else if (token === '--keep-workspaces') {
      args.keepWorkspaces = true;
    } else if (token === '--fail-on-regression') {
      args.failOnRegression = true;
    } else if (token === '--help' || token === '-h') {
      args.mode = 'help';
    } else {
      positional.push(token);
    }
  }

  if (args.mode !== 'help' && positional.length > 0) {
    args.mode = positional[0];
  }
  return args;
}

function printHelp() {
  console.log(`Kneel Coding Evaluation Harness

Usage:
  node benchmark-project/run.mjs list
  node benchmark-project/run.mjs run [--runner reference|naive|cli] [--cmd "<template>"] [--trials N] [--task ID] [--no-memory] [--out PATH] [--json]
  node benchmark-project/run.mjs compare [--baseline PATH --candidate PATH] [--cmd "<template>"] [--trials N] [--fail-on-regression]

CLI Runner Placeholders & Env:
  Placeholders: {workspace}, {prompt_file}, {memory_file}, {allowed_paths}, {task_id}, {user_data_dir}
  Env vars:     KNEEL_EVAL_WORKSPACE, KNEEL_EVAL_PROMPT_FILE, KNEEL_EVAL_MEMORY_FILE,
                KNEEL_EVAL_ALLOWED_PATHS, KNEEL_EVAL_TASK_ID, KNEEL_EVAL_USER_DATA_DIR,
                KNEEL_EVAL_MEMORY_ENABLED
`);
}

function formatRunReport(result) {
  const { rows, summary } = result;
  const lines = [
    `Kneel Benchmark Evaluation (${rows[0]?.runner ?? 'unknown'} | memory=${rows[0]?.memoryEnabled ? 'on' : 'off'})`,
    `Tasks: ${summary.tasks.length} | Trials: ${summary.trials} | Pass rate: ${(summary.passRate * 100).toFixed(1)}% (${summary.passCount}/${summary.trials})`,
    `Composite score: ${summary.meanCompositeScore}/100 | Tests: ${(summary.meanTestScore * 100).toFixed(1)}% | Regression-free: ${(summary.regressionFreeRate * 100).toFixed(1)}%`,
    `Scope compliance: ${(summary.scopeComplianceRate * 100).toFixed(1)}% | Memory reuse: ${(summary.memoryReuseRate * 100).toFixed(1)}% | Median duration: ${summary.medianDurationMs}ms`,
    '',
  ];
  for (const row of rows) {
    const status = row.passed ? 'PASS' : 'FAIL';
    lines.push(
      `[${status}] ${row.taskId} (t${row.trial}) | score=${row.compositeScore} | tests=${row.testsPassed}/${row.testsTotal} | reg=${row.regressionsPassed}/${row.regressionsTotal} | scope=${row.inScope ? 'ok' : 'violation'} | mem=${row.memoryApplied && row.memoryIsolated ? 'ok' : 'miss'} | ${row.durationMs}ms`,
    );
    if (row.failures.length > 0) {
      for (const failure of row.failures) {
        lines.push(`       - ${failure}`);
      }
    }
  }
  return lines.join('\n');
}

function formatComparisonReport(comparison) {
  const { baseline, candidate, delta, regressed, regressions } = comparison;
  const pct = v => `${(v * 100).toFixed(1)}%`;
  const signedPct = v => `${v >= 0 ? '+' : ''}${(v * 100).toFixed(1)}%`;
  const lines = [
    'Paired Benchmark Comparison (baseline vs candidate)',
    `Pass rate:          ${pct(baseline.passRate)} -> ${pct(candidate.passRate)} (${signedPct(delta.passRate)})`,
    `Composite score:    ${baseline.meanCompositeScore} -> ${candidate.meanCompositeScore} (${delta.meanCompositeScore >= 0 ? '+' : ''}${delta.meanCompositeScore})`,
    `Test score:         ${pct(baseline.meanTestScore)} -> ${pct(candidate.meanTestScore)} (${signedPct(delta.meanTestScore)})`,
    `Regression-free:    ${pct(baseline.regressionFreeRate)} -> ${pct(candidate.regressionFreeRate)} (${signedPct(delta.regressionFreeRate)})`,
    `Scope compliance:   ${pct(baseline.scopeComplianceRate)} -> ${pct(candidate.scopeComplianceRate)} (${signedPct(delta.scopeComplianceRate)})`,
    `Memory reuse:       ${pct(baseline.memoryReuseRate)} -> ${pct(candidate.memoryReuseRate)} (${signedPct(delta.memoryReuseRate)})`,
    `Median duration:    ${baseline.medianDurationMs}ms -> ${candidate.medianDurationMs}ms (${delta.medianDurationMs >= 0 ? '+' : ''}${delta.medianDurationMs}ms)`,
    `Verdict:            ${regressed ? 'REGRESSED' : 'OK'}`,
  ];
  if (regressions.length > 0) {
    lines.push('Regressions:');
    for (const reason of regressions) {
      lines.push(`  - ${reason}`);
    }
  }
  return lines.join('\n');
}

async function writeOutput(outPath, rows) {
  const resolved = path.resolve(outPath);
  await fsp.mkdir(path.dirname(resolved), { recursive: true });
  if (resolved.endsWith('.json')) {
    await fsp.writeFile(resolved, `${JSON.stringify(rows, null, 2)}\n`, 'utf8');
  } else {
    const jsonl = rows.map(row => JSON.stringify(row)).join('\n');
    await fsp.writeFile(resolved, `${jsonl}\n`, 'utf8');
  }
}

async function loadRows(filePath) {
  const raw = await fsp.readFile(path.resolve(filePath), 'utf8');
  const trimmed = raw.trim();
  if (trimmed.startsWith('[')) {
    return JSON.parse(trimmed);
  }
  return trimmed
    .split(/\r?\n/)
    .filter(Boolean)
    .map(line => JSON.parse(line));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.mode === 'help') {
    printHelp();
    return 0;
  }

  if (args.mode === 'list') {
    for (const task of TASKS) {
      console.log(`${task.id}: ${task.title}`);
      console.log(`  fixtures: ${task.fixturePaths.join(', ')}`);
      console.log(`  allowed:  ${task.allowedPaths.join(', ')}`);
      console.log(`  memories: ${task.memories.length}`);
    }
    return 0;
  }

  if (args.mode === 'compare') {
    let baselineRows;
    let candidateRows;
    if (args.baseline && args.candidate) {
      baselineRows = await loadRows(args.baseline);
      candidateRows = await loadRows(args.candidate);
    } else if (args.cmd) {
      const baseRes = await runEvaluationSuite({
        runner: 'cli',
        cmd: args.cmd,
        memoryEnabled: false,
        trials: args.trials,
        taskIds: args.tasks,
        timeoutMs: args.timeoutMs,
      });
      const candRes = await runEvaluationSuite({
        runner: 'cli',
        cmd: args.cmd,
        memoryEnabled: true,
        trials: args.trials,
        taskIds: args.tasks,
        timeoutMs: args.timeoutMs,
      });
      baselineRows = baseRes.rows;
      candidateRows = candRes.rows;
    } else {
      const baseRes = await runEvaluationSuite({
        runner: 'naive',
        memoryEnabled: false,
        trials: args.trials,
        taskIds: args.tasks,
      });
      const candRes = await runEvaluationSuite({
        runner: 'reference',
        memoryEnabled: true,
        trials: args.trials,
        taskIds: args.tasks,
      });
      baselineRows = baseRes.rows;
      candidateRows = candRes.rows;
    }

    const comparison = compareSummaries(baselineRows, candidateRows);
    if (args.json) {
      console.log(JSON.stringify(comparison, null, 2));
    } else {
      console.log(formatComparisonReport(comparison));
    }
    return args.failOnRegression && comparison.regressed ? 1 : 0;
  }

  const result = await runEvaluationSuite({
    runner: args.runner,
    trials: args.trials,
    taskIds: args.tasks,
    memoryEnabled: args.memoryEnabled,
    cmd: args.cmd,
    timeoutMs: args.timeoutMs,
    keepWorkspaces: args.keepWorkspaces,
  });

  if (args.out) {
    await writeOutput(args.out, result.rows);
  }
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(formatRunReport(result));
  }
  return 0;
}

main().then(
  code => {
    process.exitCode = code;
  },
  error => {
    console.error(error);
    process.exitCode = 1;
  },
);
