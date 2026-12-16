'use strict';

const { computeStats } = require('./stats.js');
const { createPrng } = require('./plan.js');
const { percentile } = require('./metrics-helpers.js');

const sortNumbers = (values) =>
  values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);

const describe = (values) => {
  const sorted = sortNumbers(values);
  if (sorted.length === 0) {
    return {
      count: 0,
      minimum: null,
      maximum: null,
      mean: null,
      median: null,
      p75: null,
      p90: null,
      p95: null,
      p99: null,
      standardDeviation: null,
      coefficientOfVariation: null,
      relativeMarginOfError: null,
      variance: null,
    };
  }
  const stats =
    sorted.length > 1
      ? computeStats(sorted)
      : {
          mean: sorted[0],
          variance: 0,
          standardDeviation: 0,
          relativeMarginOfError: 0,
        };
  const mean = stats.mean;
  return {
    count: sorted.length,
    minimum: sorted[0],
    maximum: sorted[sorted.length - 1],
    mean,
    median: percentile(sorted, 0.5),
    p75: percentile(sorted, 0.75),
    p90: percentile(sorted, 0.9),
    p95: percentile(sorted, 0.95),
    p99: percentile(sorted, 0.99),
    standardDeviation: stats.standardDeviation,
    coefficientOfVariation:
      mean === 0 || mean === null || mean === undefined
        ? null
        : stats.standardDeviation / Math.abs(mean),
    relativeMarginOfError: stats.relativeMarginOfError,
    variance: stats.variance,
  };
};

const seriesSlope = (values) => {
  const n = values.length;
  if (n < 2) return 0;
  let sumX = 0;
  let sumY = 0;
  let sumXY = 0;
  let sumXX = 0;
  for (let i = 0; i < n; i++) {
    const x = i;
    const y = values[i];
    sumX += x;
    sumY += y;
    sumXY += x * y;
    sumXX += x * x;
  }
  const denom = n * sumXX - sumX * sumX;
  if (denom === 0) return 0;
  return (n * sumXY - sumX * sumY) / denom;
};

const coefficientOfVariation = (values) => {
  const stats = describe(values);
  return stats.coefficientOfVariation;
};

const flagOutliers = (values) => {
  const sorted = sortNumbers(values);
  if (sorted.length < 4) {
    return values.map((value) => ({ value, outlier: false, method: 'iqr' }));
  }
  const q1 = percentile(sorted, 0.25);
  const q3 = percentile(sorted, 0.75);
  const iqr = q3 - q1;
  const low = q1 - 1.5 * iqr;
  const high = q3 + 1.5 * iqr;
  return values.map((value) => ({
    value,
    outlier: value < low || value > high,
    method: 'iqr',
    fences: { low, high },
  }));
};

const aggregateRun = (run) => {
  if (!run.measurement) {
    return {
      runId: run.id,
      status: run.status,
      runtimeName: run.runtimeName,
      caseName: run.caseName,
      implementationName: run.implementationName,
      repetition: run.repetition,
      operations: 0,
      durationNs: null,
      durationSec: null,
      throughputOpsPerSec: null,
      latencyNs: describe([]),
      windowThroughput: describe([]),
      windowSlope: 0,
      warmup: {
        reason: run.warmup?.reason || null,
        stable: run.warmup?.reason === 'stable',
        durationNs: run.warmup?.durationNs || null,
      },
      warnings: run.warnings || [],
      errors: run.errors || [],
      metrics: run.metrics || {},
      customMetrics: run.customMetrics || {},
    };
  }

  const durationSec = run.measurement.durationNs / 1e9;
  const operations = run.measurement.operations;
  const throughput = durationSec > 0 ? operations / durationSec : 0;
  const latenciesNs = run.measurement.latencySamplesNs || [];
  const latencyStats = latenciesNs.length
    ? describe(latenciesNs)
    : describe(
        durationSec > 0 && operations > 0
          ? [run.measurement.durationNs / operations]
          : [],
      );

  const windowThroughputs = (run.measurement.windows || []).map(
    (w) => w.throughputOpsPerSec,
  );

  return {
    runId: run.id,
    status: run.status,
    runtimeName: run.runtimeName,
    caseName: run.caseName,
    implementationName: run.implementationName,
    repetition: run.repetition,
    operations,
    durationNs: run.measurement.durationNs,
    durationSec,
    throughputOpsPerSec: throughput,
    latencyNs: latencyStats,
    windowThroughput: describe(windowThroughputs),
    windowSlope: seriesSlope(windowThroughputs),
    warmup: {
      reason: run.warmup?.reason || null,
      stable: run.warmup?.reason === 'stable',
      durationNs: run.warmup?.durationNs || null,
    },
    warnings: run.warnings || [],
    errors: run.errors || [],
    metrics: run.metrics || {},
    customMetrics: run.customMetrics || {},
  };
};

const aggregateRepetitions = (runAggregates) => {
  const successful = runAggregates.filter(
    (r) =>
      r.status === 'completed' &&
      r.throughputOpsPerSec !== null &&
      r.throughputOpsPerSec !== undefined,
  );
  const throughputs = successful.map((r) => r.throughputOpsPerSec);
  const flagged = flagOutliers(throughputs);
  return {
    sampleCount: successful.length,
    failedCount: runAggregates.length - successful.length,
    exclusionReason:
      successful.length === runAggregates.length
        ? null
        : 'failed-or-unstable-runs-excluded',
    throughput: describe(throughputs),
    outliers: flagged,
    runs: runAggregates,
  };
};

const compareImplementations = (baselineRuns, candidateRuns, options = {}) => {
  const base = baselineRuns
    .filter((r) => r.status === 'completed')
    .map((r) => r.throughputOpsPerSec);
  const cand = candidateRuns
    .filter((r) => r.status === 'completed')
    .map((r) => r.throughputOpsPerSec);

  const baseMean = describe(base).mean;
  const candMean = describe(cand).mean;
  const absoluteDifference =
    baseMean === null ||
    baseMean === undefined ||
    candMean === null ||
    candMean === undefined
      ? null
      : candMean - baseMean;
  const relativeDifference =
    baseMean && Number.isFinite(baseMean)
      ? absoluteDifference / baseMean
      : null;
  const ratio =
    baseMean && Number.isFinite(baseMean) && baseMean !== 0
      ? candMean / baseMean
      : null;

  const diffs = [];
  const n = Math.min(base.length, cand.length);
  // Pairwise ratios when equal length; otherwise bootstrap mean
  // ratio via samples
  if (base.length && cand.length) {
    const random = createPrng(options.seed || 1);
    const iterations = options.iterations || 1000;
    for (let i = 0; i < iterations; i++) {
      const b = base[Math.floor(random() * base.length)];
      const c = cand[Math.floor(random() * cand.length)];
      if (b !== 0) diffs.push(c / b - 1);
    }
  }

  const ci =
    base.length < 3 || cand.length < 3
      ? {
          status: 'insufficient',
          sampleCount: Math.min(base.length, cand.length),
          low: null,
          high: null,
          confidence: 0.95,
        }
      : (() => {
          const sorted = diffs.sort((a, b) => a - b);
          return {
            status: 'ok',
            sampleCount: Math.min(base.length, cand.length),
            low: percentile(sorted, 0.025),
            high: percentile(sorted, 0.975),
            confidence: 0.95,
          };
        })();

  return {
    absoluteDifference,
    relativeDifference,
    ratio,
    confidenceInterval95: ci,
    sampleCount: { baseline: base.length, candidate: cand.length, paired: n },
    confidenceStatus: ci.status,
  };
};

const buildSummary = (runs, options = {}) => {
  const byKey = new Map();
  for (const run of runs) {
    const agg = aggregateRun(run);
    const key = [agg.runtimeName, agg.caseName, agg.implementationName].join(
      '::',
    );
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(agg);
  }

  const groups = [];
  for (const [key, groupRuns] of byKey) {
    const [runtimeName, caseName, implementationName] = key.split('::');
    groups.push({
      key,
      runtimeName,
      caseName,
      implementationName,
      aggregate: aggregateRepetitions(groupRuns),
    });
  }

  const comparisons = [];
  const baselines = options.baseline || {};
  const byCaseRuntime = new Map();
  for (const group of groups) {
    const ck = `${group.runtimeName}::${group.caseName}`;
    if (!byCaseRuntime.has(ck)) byCaseRuntime.set(ck, []);
    byCaseRuntime.get(ck).push(group);
  }

  for (const [ck, caseGroups] of byCaseRuntime) {
    const [runtimeName, caseName] = ck.split('::');
    const baselineName =
      baselines[caseName] || caseGroups[0]?.implementationName;
    const baselineGroup = caseGroups.find(
      (g) => g.implementationName === baselineName,
    );
    if (!baselineGroup) continue;
    for (const group of caseGroups) {
      if (group.implementationName === baselineName) continue;
      comparisons.push({
        runtimeName,
        caseName,
        baseline: baselineName,
        candidate: group.implementationName,
        comparison: compareImplementations(
          baselineGroup.aggregate.runs,
          group.aggregate.runs,
          { seed: options.seed || 1 },
        ),
      });
    }
  }

  return {
    schemaVersion: '1.0.0',
    groups,
    comparisons,
    generatedAt: new Date().toISOString(),
  };
};

const summaryToCsv = (runs, options = {}) => {
  const versionLabel = options.versionLabel || 'new';
  const header = ['version', 'name', 'configuration', 'rate', 'time']
    .map((h) => JSON.stringify(h))
    .join(', ');
  const rows = [header];
  for (const run of runs) {
    if (run.status !== 'completed') continue;
    const durationSec = run.measurement.durationNs / 1e9;
    const rate = durationSec > 0 ? run.measurement.operations / durationSec : 0;
    const name = `${run.caseName}.${run.implementationName}`;
    const configuration = run.runtimeName || '';
    rows.push(
      [versionLabel, name, configuration, rate, durationSec]
        .map((v) => JSON.stringify(v))
        .join(', '),
    );
  }
  return `${rows.join('\n')}\n`;
};

module.exports = {
  percentile,
  describe,
  seriesSlope,
  coefficientOfVariation,
  flagOutliers,
  aggregateRun,
  aggregateRepetitions,
  compareImplementations,
  buildSummary,
  summaryToCsv,
};
