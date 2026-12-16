'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { setImmediate: nextTurn } = require('node:timers/promises');
const {
  loadImplementation,
  createBenchmarkContext,
  runSetup,
  runValidation,
  runTeardown,
  isThenable,
  ContractError,
} = require('./contract.js');
const { runWarmup } = require('./warmup.js');
const { runMeasurement } = require('./measurement.js');
const { createMetricsSession } = require('./metrics.js');

const READY_MESSAGE = 'metatests-benchmark-ready';

const writeTextAtomic = (filePath, text) => {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, filePath);
};

const writeJsonAtomic = (filePath, data) => {
  writeTextAtomic(filePath, `${JSON.stringify(data, null, 2)}\n`);
};

const runWorker = async (input) => {
  const warnings = [];
  const errors = [];
  let status = 'completed';
  let state = undefined;
  let impl = null;
  let metricsSession = null;
  let warmup = null;
  let measurement = null;
  let customMetrics = null;
  let metrics = null;
  const sink = { value: null };
  let cancelled = false;

  const abort = () => {
    cancelled = true;
  };
  process.on('SIGTERM', abort);
  process.on('SIGINT', abort);

  const shouldCancel = () => cancelled;

  try {
    impl = loadImplementation(input.implementationPath);
    metricsSession = createMetricsSession(input.config.metrics.profile, {
      fullSampleIntervalMs: Math.max(1000, input.config.sampleInterval * 5),
    });
    customMetrics = metricsSession.custom;

    const context = createBenchmarkContext({
      suiteName: input.suiteName,
      caseName: input.caseName,
      implementationName: input.implementationName,
      repetition: input.repetition,
      runtime: input.runtime,
      config: {
        duration: input.config.duration,
        sampleInterval: input.config.sampleInterval,
        mode: input.mode || input.config.mode,
        concurrency: input.concurrency || input.config.concurrency,
        warmup: input.config.warmup,
      },
      options: input.options || {},
      metrics: customMetrics,
    });

    // Signal readiness before expensive work so the parent can
    // track lifecycle.
    if (input.signalReady) {
      process.stdout.write(`${READY_MESSAGE}\n`);
    }

    state = await runSetup(impl, context);

    // Detect async by probing one run result type after setup.
    const probe = impl.run(state, context);
    const isAsync = isThenable(probe);
    if (isAsync) await probe;

    await runValidation(impl, state, context);

    warmup = await runWarmup({
      strategy: input.config.warmup.strategy || 'stable',
      config: input.config.warmup,
      run: impl.run,
      state,
      context,
      sink,
      concurrency: input.concurrency || input.config.concurrency,
      isAsync,
      shouldCancel,
    });

    if (warmup.reason === 'failed') {
      status = 'failed';
      errors.push({
        code: 'WARMUP_FAILED',
        message: warmup.error?.message || 'Warm-up failed',
        stack: warmup.error?.stack,
      });
    } else {
      if (warmup.reason === 'maximum-duration') {
        warnings.push({
          code: 'WARMUP_UNSTABLE',
          message:
            'Warm-up reached maxDuration without meeting stability criteria',
        });
      }
      if (warmup.reason === 'cancelled') {
        status = 'cancelled';
      } else {
        metricsSession.start({ isAsync });
        measurement = await runMeasurement({
          durationMs: input.config.duration,
          sampleIntervalMs: input.config.sampleInterval,
          mode: input.mode || input.config.mode,
          run: impl.run,
          state,
          context,
          sink,
          batchSize: warmup.batchSize,
          concurrency: input.concurrency || input.config.concurrency,
          isAsync,
          onSample: (elapsedNs) => metricsSession.sample(elapsedNs),
          shouldCancel,
        });
        // Native GC entries reach the observer in a few event loop turns
        for (let i = 0; i < 3; i++) await nextTurn();
        metrics = metricsSession.end(measurement.durationNs);
        if (measurement.cancelled) status = 'cancelled';
      }
    }
  } catch (err) {
    status = 'failed';
    const code = err instanceof ContractError ? err.code : 'WORKER_ERROR';
    errors.push({
      code,
      message: err.message,
      stack: err.stack,
      cause: err.cause
        ? { message: err.cause.message, stack: err.cause.stack }
        : undefined,
    });
  } finally {
    if (metricsSession) metricsSession.disconnect();
    if (impl) {
      try {
        await runTeardown(
          impl,
          state,
          createBenchmarkContext({
            suiteName: input.suiteName,
            caseName: input.caseName,
            implementationName: input.implementationName,
            repetition: input.repetition,
            runtime: input.runtime,
            config: input.config,
            options: input.options || {},
            metrics: customMetrics,
          }),
        );
      } catch (err) {
        status = status === 'completed' ? 'failed' : status;
        errors.push({
          code: err.code || 'TEARDOWN_FAILED',
          message: err.message,
          stack: err.stack,
        });
      }
    }
  }

  const result = {
    schemaVersion: '1.0.0',
    id: input.runId,
    status,
    suiteName: input.suiteName,
    caseName: input.caseName,
    implementationName: input.implementationName,
    implementationPath: input.implementationPath,
    repetition: input.repetition,
    runtimeName: input.runtime?.name || null,
    runtime: input.runtime || null,
    pid: process.pid,
    nodeVersion: process.version,
    startedAt: input.startedAt || null,
    finishedAt: new Date().toISOString(),
    warmup: warmup
      ? {
          reason: warmup.reason,
          stable: warmup.stable,
          operations: warmup.operations,
          durationNs: warmup.durationNs,
          batchSize: warmup.batchSize,
          windows: warmup.windows,
          series: warmup.series,
        }
      : null,
    measurement: measurement
      ? {
          mode: measurement.mode,
          operations: measurement.operations,
          durationNs: measurement.durationNs,
          durationToleranceMs: measurement.durationToleranceMs,
          throughputOpsPerSec: measurement.throughputOpsPerSec,
          meanLatencyNs: measurement.meanLatencyNs,
          latencySamplesNs: measurement.latencySamplesNs,
          windows: measurement.windows,
          batchSize: measurement.batchSize,
          concurrency: measurement.concurrency,
        }
      : null,
    metrics,
    customMetrics: customMetrics ? customMetrics.snapshot() : null,
    // Keep a single result sink sample to discourage DCE without Math.random().
    resultSink: sink.value === undefined ? null : summarizeSink(sink.value),
    warnings,
    errors,
  };

  if (input.outputPath) {
    writeJsonAtomic(input.outputPath, result);
  }
  return result;
};

function summarizeSink(value) {
  const t = typeof value;
  if (value === null || t === 'number' || t === 'boolean' || t === 'string') {
    return value;
  }
  if (t === 'bigint') return value.toString();
  return { type: t };
}

const main = async () => {
  const inputPath = process.argv[2];
  if (!inputPath) {
    console.error('Usage: benchmark-worker.js <input.json>');
    process.exit(2);
  }
  const input = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  input.signalReady = true;
  const result = await runWorker(input);
  // Result is written to outputPath; exit code reflects status.
  if (result.status === 'failed') process.exitCode = 1;
  else if (result.status === 'cancelled') process.exitCode = 130;
};

module.exports = {
  READY_MESSAGE,
  writeTextAtomic,
  writeJsonAtomic,
  runWorker,
  main,
};

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
