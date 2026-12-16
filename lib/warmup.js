'use strict';

const { setImmediate: nextTurn } = require('node:timers/promises');
const { seriesSlope, coefficientOfVariation } = require('./statistics.js');
const { isThenable } = require('./contract.js');

const TARGET_BATCH_MS_MIN = 10;
const TARGET_BATCH_MS_MAX = 50;
const TARGET_BATCH_MS = 25;

const calibrateBatchSize = async (runOnce, options = {}) => {
  const minMs = options.minMs || TARGET_BATCH_MS_MIN;
  const maxMs = options.maxMs || TARGET_BATCH_MS_MAX;
  const targetMs = options.targetMs || TARGET_BATCH_MS;
  const minBatchSize = options.minBatchSize || 1;
  let batchSize = minBatchSize;
  let last = null;

  for (let attempt = 0; attempt < 12; attempt++) {
    const start = process.hrtime.bigint();
    last = await runOnce(batchSize);
    const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
    if (elapsedMs <= 0) {
      batchSize *= 10;
      continue;
    }
    if (elapsedMs < minMs) {
      const factor = Math.max(
        2,
        Math.ceil(targetMs / Math.max(elapsedMs, 0.001)),
      );
      batchSize = Math.min(batchSize * factor, batchSize * 100);
      continue;
    }
    if (elapsedMs > maxMs && batchSize > minBatchSize) {
      batchSize = Math.max(
        minBatchSize,
        Math.floor(batchSize * (targetMs / elapsedMs)),
      );
      continue;
    }
    return { batchSize, lastResult: last, elapsedMs };
  }
  return {
    batchSize,
    lastResult: last,
    elapsedMs: null,
  };
};

const runSyncBatch = (run, state, context, batchSize, sink) => {
  let result = sink.value;
  for (let i = 0; i < batchSize; i++) {
    result = run(state, context);
  }
  sink.value = result;
  return result;
};

const runAsyncBatch = async (
  run,
  state,
  context,
  batchSize,
  sink,
  concurrency,
) => {
  let next = 0;
  let result = sink.value;
  const workers = Math.min(concurrency, batchSize);
  const worker = async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= batchSize) return;
      const current = run(state, context);
      result = isThenable(current) ? await current : current;
      sink.value = result;
    }
  };
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return result;
};

const runWarmup = async (options) => {
  const {
    strategy,
    config,
    run,
    state,
    context,
    sink,
    concurrency = 1,
    isAsync = false,
    shouldCancel = () => false,
  } = options;

  const windows = [];
  const series = [];
  let operations = 0;
  let reason = null;
  let batchSize = 1;
  const startNs = process.hrtime.bigint();
  let windowStartNs = startNs;
  let windowOps = 0;
  let lastResult = null;

  const runBatch = async (size) => {
    if (isAsync) {
      return runAsyncBatch(run, state, context, size, sink, concurrency);
    }
    return runSyncBatch(run, state, context, size, sink);
  };

  // Initial calibration
  try {
    const calibrated = await calibrateBatchSize(runBatch, {
      // A smaller batch would never reach requested concurrency
      minBatchSize: isAsync ? concurrency : 1,
    });
    batchSize = calibrated.batchSize;
    lastResult = calibrated.lastResult;
    sink.value = lastResult;
  } catch (err) {
    return {
      reason: 'failed',
      error: { message: err.message, stack: err.stack },
      operations: 0,
      durationNs: Number(process.hrtime.bigint() - startNs),
      batchSize: 1,
      windows: [],
      series: [],
      stable: false,
    };
  }

  const maxDurationNs = BigInt(config.maxDuration) * 1000000n;
  const minDurationNs = BigInt(config.minDuration) * 1000000n;
  const windowDurationNs = BigInt(config.windowDuration) * 1000000n;

  const pushWindow = (nowNs) => {
    const elapsedNs = Number(nowNs - windowStartNs);
    if (elapsedNs <= 0) return;
    const throughput = (windowOps / elapsedNs) * 1e9;
    const sample = {
      elapsedNs: Number(nowNs - startNs),
      durationNs: elapsedNs,
      operations: windowOps,
      throughputOpsPerSec: throughput,
      batchSize,
    };
    windows.push(sample);
    series.push(throughput);
    windowStartNs = nowNs;
    windowOps = 0;
  };

  const checkStable = () => {
    if (windows.length < config.stableWindows) return false;
    const recent = series.slice(-config.stableWindows);
    const cv = coefficientOfVariation(recent);
    const slope = seriesSlope(recent);
    const mean = recent.reduce((a, b) => a + b, 0) / recent.length;
    const normSlope = mean === 0 ? 0 : Math.abs(slope) / Math.abs(mean);
    return (
      cv !== null && cv <= config.maxVariation && normSlope <= config.maxSlope
    );
  };

  while (true) {
    if (shouldCancel()) {
      reason = 'cancelled';
      break;
    }
    try {
      lastResult = await runBatch(batchSize);
    } catch (err) {
      return {
        reason: 'failed',
        error: { message: err.message, stack: err.stack },
        operations,
        durationNs: Number(process.hrtime.bigint() - startNs),
        batchSize,
        windows,
        series,
        stable: false,
      };
    }
    operations += batchSize;
    windowOps += batchSize;
    const nowNs = process.hrtime.bigint();
    const elapsed = nowNs - startNs;

    if (nowNs - windowStartNs >= windowDurationNs) {
      pushWindow(nowNs);
    }

    if (strategy === 'fixed') {
      if (elapsed >= maxDurationNs) {
        reason = 'fixed-duration';
        break;
      }
    } else {
      // stable strategy
      if (elapsed >= minDurationNs && checkStable()) {
        reason = 'stable';
        break;
      }
      if (elapsed >= maxDurationNs) {
        reason = 'maximum-duration';
        break;
      }
    }

    // Let cancellation signals be delivered during synchronous operations
    await nextTurn();
  }

  const endNs = process.hrtime.bigint();
  if (windowOps > 0) pushWindow(endNs);

  return {
    reason,
    operations,
    durationNs: Number(endNs - startNs),
    batchSize,
    windows,
    series,
    stable: reason === 'stable',
    lastResult,
  };
};

module.exports = {
  TARGET_BATCH_MS_MIN,
  TARGET_BATCH_MS_MAX,
  TARGET_BATCH_MS,
  calibrateBatchSize,
  runSyncBatch,
  runAsyncBatch,
  runWarmup,
};
