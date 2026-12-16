'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { benchmark } = require('../../metatests.js');
const { loadBenchmarkConfig, ConfigError } = require('../../lib/config.js');
const { normalizeSuite } = require('../../lib/contract.js');
const { fixturesDir, createTempDir } = require('./helpers.js');

const outRoot = createTempDir();
const flagFile = path.join(outRoot, 'fail.flag');
const suitePath = path.join(fixturesDir, 'suites', 'cpu.js');

const createConfig = (resultDir, overrides = {}) => ({
  duration: '50ms',
  repetitions: 1,
  sampleInterval: '20ms',
  cooldown: 0,
  warmup: { strategy: 'fixed', minDuration: '10ms', maxDuration: '20ms' },
  metrics: { profile: 'minimal' },
  resultDir: path.join(outRoot, resultDir),
  ...overrides,
});

const createSuite = (implementation, caseOptions = {}) => ({
  name: implementation,
  baseDir: path.join(fixturesDir, 'implementations'),
  cases: {
    main: {
      implementations: { [implementation]: `./${implementation}.js` },
      ...caseOptions,
    },
  },
});

test('runner accepts partial config and suite definition', async () => {
  const result = await benchmark({
    config: createConfig('partial'),
    suite: createSuite('cpu-sync'),
    report: false,
  });
  assert.strictEqual(result.status, 'completed');
  assert.strictEqual(result.stats.completed, 1);
  const csv = fs.readFileSync(result.store.csvPath, 'utf8').split('\n');
  assert.strictEqual(csv[0], '"version","name","configuration","rate","time"');
  assert.match(csv[1], /^"new","main\.cpu-sync",/);
  assert.ok(!fs.existsSync(path.join(result.store.root, '.tmp')));
});

test('runner default timeout is a sum of durations', () => {
  const config = loadBenchmarkConfig({
    config: {
      duration: '2s',
      cooldown: '1s',
      warmup: { minDuration: '1s', maxDuration: '30s' },
    },
  });
  assert.strictEqual(config.timeout, 93000);
});

test('runner normalizes config idempotently', () => {
  const config = loadBenchmarkConfig({ config: createConfig('idempotent') });
  const again = loadBenchmarkConfig({ config });
  assert.deepStrictEqual({ ...again, meta: null }, { ...config, meta: null });
});

test('runner resolves argument paths from current directory', () => {
  const { output, resultDir } = loadBenchmarkConfig({
    config: path.join(fixturesDir, 'examples/queue/benchmark.config.json'),
    args: { output: 'out', resultDir: 'result' },
  });
  assert.strictEqual(output, path.resolve('out'));
  assert.strictEqual(resultDir, path.resolve('result'));
});

test('runner validates case mode and concurrency', () => {
  const invalid = [{ mode: 'fast' }, { concurrency: 0 }];
  for (const options of invalid) {
    const suite = createSuite('cpu-sync', options);
    assert.throws(() => normalizeSuite(suite, suite), ConfigError);
  }
});

test('runner reports timeout of synchronous benchmark', async () => {
  const config = createConfig('timeout', { duration: '60s', timeout: 1500 });
  const result = await benchmark({
    config,
    suite: createSuite('cpu-sync'),
    report: false,
  });
  assert.strictEqual(result.status, 'failed');
  assert.strictEqual(result.exitCode, 1);
  assert.strictEqual(result.stats.failed, 1);
  const [run] = result.runs;
  assert.strictEqual(run.status, 'timeout');
  assert.strictEqual(run.errors[0].code, 'TIMEOUT');
});

test('runner fails when worker exits without result', async () => {
  const result = await benchmark({
    config: createConfig('exit-zero'),
    suite: createSuite('exit-zero'),
    report: false,
  });
  assert.strictEqual(result.status, 'failed');
  assert.strictEqual(result.exitCode, 1);
  assert.strictEqual(result.stats.failed, 1);
  assert.strictEqual(result.runs[0].errors[0].code, 'WORKER_EXIT');
});

test('runner does not mix results in one directory', async () => {
  const config = createConfig('reuse');
  await benchmark({ config, suitePath, report: false });
  await assert.rejects(
    benchmark({ config, suitePath, report: false }),
    /already contains results/,
  );
});

test('runner resumes with saved settings and retries failed', async () => {
  const suite = createSuite('fail-on-flag', { options: { flagFile } });
  const config = createConfig('resume');
  const { resultDir } = config;

  fs.writeFileSync(flagFile, '');
  const first = await benchmark({ config, suite, report: false });
  assert.strictEqual(first.status, 'failed');

  fs.rmSync(flagFile);
  const resume = { config: { resume: true, resultDir }, report: false };
  const second = await benchmark({ ...resume, suite });
  assert.strictEqual(second.status, 'completed');
  assert.strictEqual(second.runs.length, 1);
  assert.strictEqual(second.manifest.config.duration, 50);

  // Completed entry is not executed again
  fs.writeFileSync(flagFile, '');
  const third = await benchmark({ ...resume, suite });
  assert.strictEqual(third.status, 'completed');
  assert.strictEqual(third.stats.uniquePids, 0);

  await assert.rejects(
    benchmark({ ...resume, suitePath }),
    /suite differs from saved one/,
  );
});

test('runner requires result directory to resume', () => {
  assert.throws(
    () => loadBenchmarkConfig({ args: { resume: true } }),
    /resume requires resultDir/,
  );
});
