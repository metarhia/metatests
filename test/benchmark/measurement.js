'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: sleep } = require('node:timers/promises');
const {
  runMeasurement,
  MAX_LATENCY_SAMPLES,
} = require('../../lib/measurement.js');
const { runWarmup } = require('../../lib/warmup.js');
const { createMetricsSession } = require('../../lib/metrics.js');

const measure = (options) =>
  runMeasurement({
    durationMs: 200,
    sampleIntervalMs: 50,
    state: {},
    context: {},
    sink: { value: null },
    batchSize: 1,
    ...options,
  });

const allocate = () => {
  const items = [];
  for (let i = 0; i < 1000; i++) items.push({ i, text: `item ${i}` });
  return items.length;
};

test('measurement of sync operations does not block event loop', async () => {
  let cancelled = false;
  const timer = setTimeout(() => {
    cancelled = true;
  }, 50);
  const result = await measure({
    durationMs: 10000,
    run: allocate,
    shouldCancel: () => cancelled,
  });
  clearTimeout(timer);
  assert.strictEqual(result.cancelled, true);
  assert.ok(result.durationNs < 5e9);
});

test('measurement collects GC of sync operations', async () => {
  const session = createMetricsSession('runtime');
  session.start({ isAsync: false });
  const result = await measure({
    durationMs: 500,
    batchSize: 10,
    run: allocate,
    onSample: (elapsedNs) => session.sample(elapsedNs),
  });
  await sleep(10);
  const { gc, eventLoop } = session.end(result.durationNs).collectors;
  assert.ok(gc.totalGcCount > 0);
  assert.deepStrictEqual(gc.entries, []);
  assert.ok(eventLoop.eventLoopUtilization.utilizationRatio > 0);
  assert.strictEqual(eventLoop.eventLoopDelay.available, false);
  assert.strictEqual(eventLoop.eventLoopDelay.p99Ns, null);
});

test('measurement reports event loop delay of async operations', async () => {
  const session = createMetricsSession('runtime');
  session.start({ isAsync: true });
  const result = await measure({
    durationMs: 300,
    isAsync: true,
    run: () => sleep(5),
    onSample: (elapsedNs) => session.sample(elapsedNs),
  });
  const { eventLoopDelay } = session.end(result.durationNs).collectors
    .eventLoop;
  assert.strictEqual(eventLoopDelay.available, true);
  assert.ok(eventLoopDelay.meanNs > 0);
  assert.ok(eventLoopDelay.p99Ns > 1000);
});

test('measurement latency mode times every operation', async () => {
  let n = 0;
  const result = await measure({
    mode: 'latency',
    durationMs: 300,
    batchSize: 10,
    concurrency: 10,
    isAsync: true,
    run: () => sleep(n++ % 10 === 0 ? 40 : 5),
  });
  const samples = result.latencySamplesNs;
  assert.strictEqual(samples.length, result.operations);
  assert.ok(Math.max(...samples) > 35e6);
  assert.ok(Math.min(...samples) < 35e6);
});

test('measurement latency samples are bounded', async () => {
  const result = await measure({
    mode: 'latency',
    batchSize: 1000,
    run: () => 1,
  });
  assert.ok(result.operations > MAX_LATENCY_SAMPLES);
  assert.strictEqual(result.latencySamplesNs.length, MAX_LATENCY_SAMPLES);
});

test('warmup batch reaches requested concurrency', async () => {
  let active = 0;
  let maxActive = 0;
  const result = await runWarmup({
    strategy: 'fixed',
    config: { minDuration: 10, maxDuration: 100, windowDuration: 50 },
    run: async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await sleep(60);
      active -= 1;
    },
    state: {},
    context: {},
    sink: { value: null },
    concurrency: 4,
    isAsync: true,
  });
  assert.strictEqual(maxActive, 4);
  assert.ok(result.batchSize >= 4);
});
