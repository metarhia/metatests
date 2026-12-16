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
        Number.isFinite(run.measurement.meanLatencyNs)
          ? [run.measurement.meanLatencyNs]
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

const BOOTSTRAP_ITERATIONS = 1000;
const MIN_CONFIDENCE_SAMPLES = 3;

const completedThroughputs = (runAggregates) =>
  runAggregates
    .filter((r) => r.status === 'completed')
    .map((r) => r.throughputOpsPerSec)
    .filter((v) => Number.isFinite(v));

const resampledMean = (values, random) => {
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[Math.floor(random() * values.length)];
  }
  return sum / values.length;
};

// Percentile bootstrap for the relative difference of means: every iteration
// resamples both sides with replacement and compares the resampled means.
const bootstrapInterval = (base, cand, options) => {
  const { seed = 1, iterations = BOOTSTRAP_ITERATIONS } = options;
  const sampleCount = Math.min(base.length, cand.length);
  const interval = { sampleCount, low: null, high: null, confidence: 0.95 };
  if (sampleCount < MIN_CONFIDENCE_SAMPLES) {
    return { status: 'insufficient', ...interval };
  }
  const random = createPrng(seed);
  const differences = [];
  for (let i = 0; i < iterations; i++) {
    const baseMean = resampledMean(base, random);
    const candMean = resampledMean(cand, random);
    if (baseMean !== 0) differences.push(candMean / baseMean - 1);
  }
  differences.sort((x, y) => x - y);
  interval.low = percentile(differences, 0.025);
  interval.high = percentile(differences, 0.975);
  return { status: 'ok', ...interval };
};

const compareImplementations = (baselineRuns, candidateRuns, options = {}) => {
  const base = completedThroughputs(baselineRuns);
  const cand = completedThroughputs(candidateRuns);
  const baseMean = describe(base).mean;
  const candMean = describe(cand).mean;
  const comparable = baseMean !== null && candMean !== null;
  const absoluteDifference = comparable ? candMean - baseMean : null;
  const hasRatio = comparable && baseMean !== 0;
  const confidenceInterval95 = bootstrapInterval(base, cand, options);

  return {
    absoluteDifference,
    relativeDifference: hasRatio ? absoluteDifference / baseMean : null,
    ratio: hasRatio ? candMean / baseMean : null,
    confidenceInterval95,
    sampleCount: { baseline: base.length, candidate: cand.length },
    confidenceStatus: confidenceInterval95.status,
  };
};

const groupBy = (items, getKey) => {
  const groups = new Map();
  for (const item of items) {
    const key = getKey(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return groups;
};

const groupKey = (...names) => names.join('::');

const groupRuns = (runs) => {
  const byKey = groupBy(runs.map(aggregateRun), (run) =>
    groupKey(run.runtimeName, run.caseName, run.implementationName),
  );
  return [...byKey].map(([key, items]) => ({
    key,
    runtimeName: items[0].runtimeName,
    caseName: items[0].caseName,
    implementationName: items[0].implementationName,
    aggregate: aggregateRepetitions(items),
  }));
};

const compareWithBaseline = (baselineGroup, candidates, seed) =>
  candidates
    .filter((group) => group !== baselineGroup)
    .map((group) => ({
      runtimeName: group.runtimeName,
      caseName: group.caseName,
      baseline: baselineGroup.implementationName,
      candidate: group.implementationName,
      comparison: compareImplementations(
        baselineGroup.aggregate.runs,
        group.aggregate.runs,
        { seed },
      ),
    }));

const groupsByCase = (groups) =>
  groupBy(groups, (g) => groupKey(g.runtimeName, g.caseName)).values();

const buildSummary = (runs, options = {}) => {
  const groups = groupRuns(runs);
  const comparisons = [];
  const baselines = options.baseline || {};
  for (const caseGroups of groupsByCase(groups)) {
    const { caseName, implementationName } = caseGroups[0];
    const baselineName = baselines[caseName] || implementationName;
    const baselineGroup = caseGroups.find(
      (g) => g.implementationName === baselineName,
    );
    if (!baselineGroup) continue;
    comparisons.push(
      ...compareWithBaseline(baselineGroup, caseGroups, options.seed),
    );
  }

  return {
    schemaVersion: '1.0.0',
    groups,
    comparisons,
    generatedAt: new Date().toISOString(),
  };
};

const csvCell = (value) => {
  if (typeof value === 'number') return String(value);
  return `"${String(value).replace(/"/g, '""')}"`;
};

const csvRow = (cells) => cells.map(csvCell).join(',');

const summaryToCsv = (runs, options = {}) => {
  const versionLabel = options.versionLabel || 'new';
  const rows = [csvRow(['version', 'name', 'configuration', 'rate', 'time'])];
  for (const run of runs) {
    if (run.status !== 'completed') continue;
    const durationSec = run.measurement.durationNs / 1e9;
    const rate = durationSec > 0 ? run.measurement.operations / durationSec : 0;
    const name = `${run.caseName}.${run.implementationName}`;
    const configuration = run.runtimeName || '';
    rows.push(csvRow([versionLabel, name, configuration, rate, durationSec]));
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
  compareWithBaseline,
  groupRuns,
  groupsByCase,
  buildSummary,
  summaryToCsv,
};
