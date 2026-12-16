'use strict';

const { runSyncBatch, runAsyncBatch } = require('./warmup.js');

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
  const startNs = process.hrtime.bigint();
  let lastSampleNs = startNs;
  let operations = 0;
  let windowStartNs = startNs;
  let windowOps = 0;
  const windows = [];
  const latencySamplesNs = [];
  let cancelled = false;
  let lastResult = sink.value;

  const runBatch = async (size) => {
    if (isAsync) {
      return runAsyncBatch(run, state, context, size, sink, concurrency);
    }
    return runSyncBatch(run, state, context, size, sink);
  };

  const pushWindow = (nowNs) => {
    const elapsedNs = Number(nowNs - windowStartNs);
    if (elapsedNs <= 0) return;
    windows.push({
      elapsedNs: Number(nowNs - startNs),
      durationNs: elapsedNs,
      operations: windowOps,
      throughputOpsPerSec: (windowOps / elapsedNs) * 1e9,
    });
    windowStartNs = nowNs;
    windowOps = 0;
  };

  while (true) {
    if (shouldCancel()) {
      cancelled = true;
      break;
    }

    const batchStart = process.hrtime.bigint();
    lastResult = await runBatch(batchSize);
    const batchEnd = process.hrtime.bigint();
    const batchDurationNs = Number(batchEnd - batchStart);

    operations += batchSize;
    windowOps += batchSize;
    sink.value = lastResult;

    if (mode === 'latency') {
      // For extremely fast sync ops, derive per-op latency from batch duration.
      latencySamplesNs.push(batchDurationNs / batchSize);
    }

    const elapsed = batchEnd - startNs;

    if (batchEnd - lastSampleNs >= sampleIntervalNs) {
      pushWindow(batchEnd);
      if (onSample) onSample(Number(elapsed));
      lastSampleNs = batchEnd;
    }

    if (elapsed >= durationNs) break;
  }

  const endNs = process.hrtime.bigint();
  if (windowOps > 0) pushWindow(endNs);
  if (onSample) onSample(Number(endNs - startNs));

  const totalNs = Number(endNs - startNs);
  const throughputOpsPerSec = totalNs > 0 ? (operations / totalNs) * 1e9 : 0;
  const meanLatencyNs = operations > 0 ? totalNs / operations : null;

  return {
    mode,
    operations,
    durationNs: totalNs,
    durationToleranceMs: Math.abs(totalNs / 1e6 - durationMs),
    throughputOpsPerSec,
    meanLatencyNs,
    latencySamplesNs: mode === 'latency' ? latencySamplesNs : [],
    windows,
    batchSize,
    concurrency,
    cancelled,
    lastResult,
  };
};

module.exports = {
  runMeasurement,
};
