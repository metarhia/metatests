'use strict';

const { setImmediate: nextTurn } = require('node:timers/promises');
const { createPrng } = require('./plan.js');
const { runSyncBatch, runAsyncBatch } = require('./warmup.js');

const MAX_LATENCY_SAMPLES = 10000;
const YIELD_INTERVAL_NS = 50000000n;

// Uniform reservoir: keeps memory bounded for any number of operations
// while percentiles stay unbiased.
const createLatencyRecorder = (limit = MAX_LATENCY_SAMPLES) => {
  const random = createPrng(1);
  const samples = [];
  let count = 0;
  let sum = 0;
  return {
    samples,
    record(ns) {
      count += 1;
      sum += ns;
      if (samples.length < limit) {
        samples.push(ns);
        return;
      }
      const index = Math.floor(random() * count);
      if (index < limit) samples[index] = ns;
    },
    mean: () => (count > 0 ? sum / count : null),
  };
};

const timedRun = (run, isAsync, record) => {
  if (isAsync) {
    return async (state, context) => {
      const start = process.hrtime.bigint();
      const result = await run(state, context);
      record(Number(process.hrtime.bigint() - start));
      return result;
    };
  }
  return (state, context) => {
    const start = process.hrtime.bigint();
    const result = run(state, context);
    record(Number(process.hrtime.bigint() - start));
    return result;
  };
};

const runMeasurement = async (options) => {
  const {
    durationMs,
    sampleIntervalMs,
    mode = 'throughput',
    run,
    state,
    context,
    sink,
    batchSize,
    concurrency = 1,
    isAsync = false,
    onSample = null,
    shouldCancel = () => false,
  } = options;

  const durationNs = BigInt(durationMs) * 1000000n;
  const sampleIntervalNs = BigInt(sampleIntervalMs) * 1000000n;
  const latency = mode === 'latency' ? createLatencyRecorder() : null;
  const operation = latency ? timedRun(run, isAsync, latency.record) : run;
  const windows = [];
  let operations = 0;
  let windowOps = 0;
  let cancelled = false;
  let lastResult = sink.value;

  // Time spent on sampling and event loop turns is not measured
  let pausedNs = 0n;
  const startNs = process.hrtime.bigint();
  const measuredNs = () => process.hrtime.bigint() - startNs - pausedNs;

  let elapsedNs = 0n;
  let windowStartNs = 0n;
  let lastYieldNs = 0n;

  const pushWindow = () => {
    const windowNs = Number(elapsedNs - windowStartNs);
    if (windowNs <= 0) return;
    windows.push({
      elapsedNs: Number(elapsedNs),
      durationNs: windowNs,
      operations: windowOps,
      throughputOpsPerSec: (windowOps / windowNs) * 1e9,
    });
    windowStartNs = elapsedNs;
    windowOps = 0;
  };

  while (true) {
    if (shouldCancel()) {
      cancelled = true;
      break;
    }

    lastResult = isAsync
      ? await runAsyncBatch(
          operation,
          state,
          context,
          batchSize,
          sink,
          concurrency,
        )
      : runSyncBatch(operation, state, context, batchSize, sink);
    elapsedNs = measuredNs();
    operations += batchSize;
    windowOps += batchSize;

    const finished = elapsedNs >= durationNs;
    const sampleDue = elapsedNs - windowStartNs >= sampleIntervalNs;
    if (sampleDue && !finished) {
      pushWindow();
      if (onSample) onSample(Number(elapsedNs));
    }
    if (finished) break;

    // Let signals, timers and performance observers work, otherwise
    // synchronous operations block them until the end of measurement.
    if (sampleDue || elapsedNs - lastYieldNs >= YIELD_INTERVAL_NS) {
      await nextTurn();
      lastYieldNs = elapsedNs;
    }
    pausedNs += measuredNs() - elapsedNs;
  }

  if (windowOps > 0) pushWindow();
  if (onSample) onSample(Number(elapsedNs));

  const totalNs = Number(elapsedNs);
  const throughputOpsPerSec = totalNs > 0 ? (operations / totalNs) * 1e9 : 0;
  let meanLatencyNs = null;
  if (latency) {
    meanLatencyNs = latency.mean();
  } else if (operations > 0) {
    const inFlight = isAsync ? Math.min(concurrency, batchSize) : 1;
    meanLatencyNs = (totalNs * inFlight) / operations;
  }

  return {
    mode,
    operations,
    durationNs: totalNs,
    durationToleranceMs: Math.abs(totalNs / 1e6 - durationMs),
    throughputOpsPerSec,
    meanLatencyNs,
    latencySamplesNs: latency ? latency.samples : [],
    windows,
    batchSize,
    concurrency,
    cancelled,
    lastResult,
  };
};

module.exports = {
  MAX_LATENCY_SAMPLES,
  runMeasurement,
};
