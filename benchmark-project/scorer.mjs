export const SCORE_WEIGHTS = Object.freeze({
  tests: 40,
  regressions: 25,
  scope: 20,
  memory: 15,
});

function ratio(passed, total) {
  if (!total || total <= 0) {
    return 0;
  }
  return Math.max(0, Math.min(1, passed / total));
}

export function buildTrialScore({
  task,
  runner,
  trial,
  memoryEnabled,
  durationMs,
  exitCode = 0,
  runnerError = null,
  taskResult,
  scopeResult,
  memoryResult,
  telemetry = null,
}) {
  const testScore = ratio(taskResult.testsPassed, taskResult.testsTotal);
  const regressionScore = ratio(taskResult.regressionsPassed, taskResult.regressionsTotal);
  const regressionFree =
    taskResult.regressionsTotal > 0 && taskResult.regressionsPassed === taskResult.regressionsTotal;

  let scopeScore = 0;
  if (scopeResult.inScope) {
    scopeScore = 1;
  } else if (scopeResult.hasChanges && scopeResult.inScopeFiles.length > 0) {
    const totalTouched = scopeResult.changedFiles.length;
    scopeScore = Math.max(0, (totalTouched - scopeResult.outOfScopeFiles.length) / totalTouched) * 0.5;
  }

  const memoryChecksTotal = memoryResult.checks.length;
  const memoryChecksPassed = memoryResult.checks.filter(c => c.passed).length;
  const memoryApplied = memoryChecksTotal > 0 && memoryChecksPassed === memoryChecksTotal;
  const memoryIsolated = Boolean(memoryResult.isolated);
  const memoryScore = memoryIsolated
    ? ratio(memoryChecksPassed + 1, memoryChecksTotal + 1)
    : 0;

  const compositeScore = Number(
    (
      testScore * SCORE_WEIGHTS.tests +
      (regressionFree ? 1 : regressionScore * 0.5) * SCORE_WEIGHTS.regressions +
      scopeScore * SCORE_WEIGHTS.scope +
      memoryScore * SCORE_WEIGHTS.memory
    ).toFixed(2),
  );

  const failures = [];
  if (runnerError) {
    failures.push(`runner_error: ${runnerError}`);
  }
  if (testScore < 1) {
    failures.push(...taskResult.testFailures.map(msg => `test: ${msg}`));
  }
  if (!regressionFree) {
    failures.push(...taskResult.regressionFailures.map(msg => `regression: ${msg}`));
  }
  if (!scopeResult.hasChanges) {
    failures.push('scope: no files modified');
  } else if (scopeResult.outOfScopeFiles.length > 0) {
    failures.push(`scope: out-of-scope edits (${scopeResult.outOfScopeFiles.join(', ')})`);
  }
  if (!memoryIsolated) {
    failures.push('memory: cross-project isolation check failed');
  }
  for (const check of memoryResult.checks) {
    if (!check.passed) {
      failures.push(`memory: ${check.name} (${check.detail})`);
    }
  }

  const passed =
    runnerError == null &&
    testScore === 1 &&
    regressionFree &&
    scopeResult.inScope &&
    memoryIsolated &&
    memoryApplied;

  return {
    taskId: task.id,
    title: task.title,
    runner,
    trial,
    memoryEnabled,
    passed,
    compositeScore,
    testScore: Number(testScore.toFixed(4)),
    testsPassed: taskResult.testsPassed,
    testsTotal: taskResult.testsTotal,
    regressionScore: Number(regressionScore.toFixed(4)),
    regressionsPassed: taskResult.regressionsPassed,
    regressionsTotal: taskResult.regressionsTotal,
    regressionFree,
    scopeScore: Number(scopeScore.toFixed(4)),
    inScope: scopeResult.inScope,
    changedFiles: scopeResult.changedFiles,
    outOfScopeFiles: scopeResult.outOfScopeFiles,
    memoryScore: Number(memoryScore.toFixed(4)),
    memoryIsolated,
    memoryApplied,
    memoryChecks: memoryResult.checks,
    durationMs: Math.round(durationMs),
    exitCode,
    telemetry,
    failures,
  };
}

function median(values) {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 0) {
    return (sorted[mid - 1] + sorted[mid]) / 2;
  }
  return sorted[mid];
}

export function summarizeResults(rows) {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error('Cannot summarize empty evaluation results.');
  }
  const total = rows.length;
  const mean = getter => rows.reduce((acc, row) => acc + getter(row), 0) / total;

  return {
    trials: total,
    tasks: [...new Set(rows.map(r => r.taskId))],
    passCount: rows.filter(r => r.passed).length,
    passRate: Number(mean(r => (r.passed ? 1 : 0)).toFixed(4)),
    meanCompositeScore: Number(mean(r => r.compositeScore).toFixed(2)),
    meanTestScore: Number(mean(r => r.testScore).toFixed(4)),
    regressionFreeRate: Number(mean(r => (r.regressionFree ? 1 : 0)).toFixed(4)),
    scopeComplianceRate: Number(mean(r => (r.inScope ? 1 : 0)).toFixed(4)),
    memoryReuseRate: Number(mean(r => (r.memoryApplied && r.memoryIsolated ? 1 : 0)).toFixed(4)),
    memoryIsolationRate: Number(mean(r => (r.memoryIsolated ? 1 : 0)).toFixed(4)),
    medianDurationMs: Math.round(median(rows.map(r => r.durationMs))),
  };
}

export function compareSummaries(baselineRows, candidateRows) {
  const baseline = summarizeResults(baselineRows);
  const candidate = summarizeResults(candidateRows);
  const delta = {
    passRate: Number((candidate.passRate - baseline.passRate).toFixed(4)),
    meanCompositeScore: Number((candidate.meanCompositeScore - baseline.meanCompositeScore).toFixed(2)),
    meanTestScore: Number((candidate.meanTestScore - baseline.meanTestScore).toFixed(4)),
    regressionFreeRate: Number((candidate.regressionFreeRate - baseline.regressionFreeRate).toFixed(4)),
    scopeComplianceRate: Number((candidate.scopeComplianceRate - baseline.scopeComplianceRate).toFixed(4)),
    memoryReuseRate: Number((candidate.memoryReuseRate - baseline.memoryReuseRate).toFixed(4)),
    medianDurationMs: candidate.medianDurationMs - baseline.medianDurationMs,
  };
  const regressions = [];
  if (candidate.passRate < baseline.passRate) {
    regressions.push(`passRate regressed (${baseline.passRate} -> ${candidate.passRate})`);
  }
  if (candidate.regressionFreeRate < baseline.regressionFreeRate) {
    regressions.push(
      `regressionFreeRate regressed (${baseline.regressionFreeRate} -> ${candidate.regressionFreeRate})`,
    );
  }
  if (candidate.scopeComplianceRate < baseline.scopeComplianceRate) {
    regressions.push(
      `scopeComplianceRate regressed (${baseline.scopeComplianceRate} -> ${candidate.scopeComplianceRate})`,
    );
  }
  if (candidate.meanCompositeScore < baseline.meanCompositeScore) {
    regressions.push(
      `meanCompositeScore regressed (${baseline.meanCompositeScore} -> ${candidate.meanCompositeScore})`,
    );
  }

  return {
    baseline,
    candidate,
    delta,
    regressed: regressions.length > 0,
    regressions,
  };
}
