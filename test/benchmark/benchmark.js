'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const metatests = require('../../metatests.js');
const {
  loadBenchmarkConfig,
  ConfigError,
  parseDuration,
  deepClone,
} = require('../../lib/config.js');
const { loadSuite, loadImplementation } = require('../../lib/contract.js');
const { buildExecutionPlan } = require('../../lib/plan.js');
const { runBenchmark, renderReport } = require('../../lib/benchmark.js');
const { runWarmup } = require('../../lib/warmup.js');
const { runMeasurement } = require('../../lib/measurement.js');
const { createMetricsSession } = require('../../lib/metrics.js');
const { probeNodeExecutable } = require('../../lib/metrics-environment.js');
const {
  describe,
  seriesSlope,
  coefficientOfVariation,
} = require('../../lib/statistics.js');
const {
  openExistingStore,
  loadManifest,
  completedRunIds,
} = require('../../lib/storage.js');

const fixturesDir = path.join(__dirname, 'fixtures');
const outRoot = path.join(os.tmpdir(), `metatests-bench-tests-${process.pid}`);

const shortConfig = (overrides = {}) =>
  loadBenchmarkConfig({
    overrides: {
      duration: 80,
      repetitions: 2,
      sampleInterval: 30,
      cooldown: 0,
      order: 'round-robin',
      seed: 1,
      warmup: {
        strategy: 'fixed',
        minDuration: 20,
        maxDuration: 40,
        windowDuration: 20,
        stableWindows: 2,
        maxVariation: 0.5,
        maxSlope: 0.5,
      },
      nodes: [{ name: 'current', executable: process.execPath }],
      metrics: { profile: 'runtime' },
      output: outRoot,
      ...overrides,
    },
  });

test('benchmark config parses durations and rejects unknowns', () => {
  assert.deepStrictEqual(parseDuration('500ms'), 500);
  assert.deepStrictEqual(parseDuration('10s'), 10000);
  assert.deepStrictEqual(parseDuration('2m'), 120000);

  let invalidDuration = null;
  try {
    parseDuration('nope');
  } catch (err) {
    invalidDuration = err;
  }
  assert.ok(invalidDuration instanceof ConfigError);
  assert.match(invalidDuration.message, /Invalid/);

  let unknown = null;
  try {
    loadBenchmarkConfig({
      overrides: {
        duration: 100,
        nodes: [{ name: 'n', executable: process.execPath }],
        unknownField: true,
      },
    });
  } catch (err) {
    unknown = err;
  }
  assert.ok(unknown instanceof ConfigError);
  assert.match(unknown.message, /Unknown configuration field/);

  const cfg = shortConfig();
  const copy = deepClone(cfg);
  copy.duration = 1;
  assert.deepStrictEqual(cfg.duration, 80);
});

test('benchmark config loads from JSON file', () => {
  const config = loadBenchmarkConfig({
    config: path.join(
      fixturesDir,
      'examples',
      'queue',
      'benchmark.config.json',
    ),
  });
  assert.deepStrictEqual(config.duration, 500);
  assert.deepStrictEqual(config.repetitions, 1);
  assert.deepStrictEqual(config.warmup.strategy, 'fixed');
  assert.deepStrictEqual(config.nodes.length, 1);
});

test('benchmark plan is deterministic and round-robin ordered', () => {
  const suite = loadSuite(path.join(fixturesDir, 'suites', 'cpu.js'));
  const config = shortConfig({
    repetitions: 3,
    order: 'round-robin',
    seed: 7,
  });
  const plan1 = buildExecutionPlan(suite, config);
  const plan2 = buildExecutionPlan(suite, config);
  assert.deepStrictEqual(
    plan1.entries.map((e) => e.id),
    plan2.entries.map((e) => e.id),
  );
  const ids = new Set(plan1.entries.map((e) => e.id));
  assert.deepStrictEqual(ids.size, plan1.total);
  const work = plan1.entries.filter((e) => e.caseName === 'work');
  const rep1 = work
    .filter((e) => e.repetition === 1)
    .map((e) => e.implementationName);
  const rep2 = work
    .filter((e) => e.repetition === 2)
    .map((e) => e.implementationName);
  assert.deepStrictEqual(rep1[0], 'alloc-heavy');
  assert.deepStrictEqual(rep1[1], 'cpu-sync');
  assert.deepStrictEqual(rep2[0], 'cpu-sync');
  assert.deepStrictEqual(rep2[1], 'alloc-heavy');
});

test('benchmark suite loads paths without importing implementations', () => {
  const suite = loadSuite(path.join(fixturesDir, 'suites', 'load-one.js'));
  assert.deepStrictEqual(suite.name, 'load-one');
  assert.ok(
    suite.cases.markers.implementations.a.endsWith('loaded-marker-a.js'),
  );
  assert.deepStrictEqual(global.__BENCH_LOADED__, undefined);
});

test('benchmark contract defaults optional hooks', () => {
  const impl = loadImplementation(
    path.join(fixturesDir, 'implementations', 'cpu-sync.js'),
  );
  assert.deepStrictEqual(typeof impl.run, 'function');
  assert.deepStrictEqual(typeof impl.setup, 'function');
  assert.deepStrictEqual(typeof impl.validate, 'function');
  assert.deepStrictEqual(typeof impl.teardown, 'function');
});

test('benchmark statistics helpers are deterministic', () => {
  const values = [10, 12, 11, 13, 10];
  const stats = describe(values);
  assert.deepStrictEqual(stats.count, 5);
  assert.deepStrictEqual(stats.minimum, 10);
  assert.deepStrictEqual(stats.maximum, 13);
  assert.deepStrictEqual(seriesSlope([1, 2, 3, 4]), 1);
  const cv = coefficientOfVariation([10, 10, 10]);
  assert.deepStrictEqual(cv, 0);
});

test('benchmark warmup stability and timeout', async () => {
  const sink = { value: null };
  let n = 0;
  const run = () => {
    n += 1;
    return n;
  };
  const stable = await runWarmup({
    strategy: 'stable',
    config: {
      minDuration: 30,
      maxDuration: 200,
      windowDuration: 20,
      stableWindows: 2,
      maxVariation: 1,
      maxSlope: 1,
    },
    run,
    state: {},
    context: {},
    sink,
    isAsync: false,
  });
  assert.ok(['stable', 'maximum-duration'].includes(stable.reason));
  assert.ok(stable.batchSize >= 1);

  const fixed = await runWarmup({
    strategy: 'fixed',
    config: {
      minDuration: 10,
      maxDuration: 40,
      windowDuration: 20,
      stableWindows: 5,
      maxVariation: 0.0001,
      maxSlope: 0.0001,
    },
    run,
    state: {},
    context: {},
    sink,
    isAsync: false,
  });
  assert.deepStrictEqual(fixed.reason, 'fixed-duration');
});

test('benchmark measurement duration tolerance', async () => {
  const sink = { value: null };
  const start = Date.now();
  const measurement = await runMeasurement({
    durationMs: 60,
    sampleIntervalMs: 20,
    mode: 'throughput',
    run: (state) => {
      state.n = (state.n || 0) + 1;
      return state.n;
    },
    state: {},
    context: {},
    sink,
    batchSize: 100,
    isAsync: false,
  });
  const elapsed = Date.now() - start;
  assert.ok(measurement.operations > 0);
  assert.ok(Math.abs(measurement.durationNs / 1e6 - 60) < 40);
  assert.ok(elapsed < 500);
  assert.ok(sink.value !== null);
});

test('benchmark metrics feature detection', () => {
  const session = createMetricsSession('runtime');
  session.start();
  session.sample(0);
  const metrics = session.end(1e6);
  session.disconnect();
  assert.deepStrictEqual(metrics.profile, 'runtime');
  assert.ok(metrics.collectors.cpu);
  assert.ok(metrics.collectors.memory);
  assert.ok(
    Object.prototype.hasOwnProperty.call(metrics.collectors.cpu, 'available'),
  );
});

test('benchmark cross-version probe for current executable', async () => {
  const info = await probeNodeExecutable(process.execPath);
  assert.deepStrictEqual(info.version, process.version);
  assert.deepStrictEqual(info.arch, process.arch);
  assert.deepStrictEqual(info.platform, process.platform);
  assert.ok(info.versions.v8);
});

test(
  'benchmark isolated run',
  async () => {
    const resultDir = path.join(outRoot, `run-${Date.now()}`);
    const config = shortConfig({
      repetitions: 2,
      resultDir,
      output: outRoot,
      metrics: { profile: 'minimal' },
    });
    const suite = loadSuite(path.join(fixturesDir, 'suites', 'cpu.js'));
    const result = await runBenchmark({
      config,
      suite,
      report: true,
    });

    assert.deepStrictEqual(result.stats.maxActiveWorkers, 1);
    assert.deepStrictEqual(result.stats.uniquePids, result.stats.planned);
    assert.ok(result.stats.completed >= 1);
    assert.ok(fs.existsSync(result.store.manifestPath));
    assert.ok(fs.existsSync(result.store.summaryPath));
    assert.ok(fs.existsSync(result.store.reportPath));

    const pids = result.runs.map((r) => r.pid).filter(Boolean);
    assert.deepStrictEqual(new Set(pids).size, pids.length);

    const html = fs.readFileSync(result.store.reportPath, 'utf8');
    assert.ok(html.includes('Benchmark report'));
    assert.ok(html.includes('ops/s'));
  },
  { timeout: 60000 },
);

test(
  'benchmark isolation lock proves no overlapping workers',
  async () => {
    const lockFile = path.join(outRoot, `shared-${Date.now()}.lock`);
    const resultDir = path.join(outRoot, `iso-${Date.now()}`);
    const config = shortConfig({
      repetitions: 2,
      resultDir,
      metrics: { profile: 'minimal' },
    });
    const suite = loadSuite(path.join(fixturesDir, 'suites', 'isolation.js'));
    const mutableSuite = {
      name: suite.name,
      description: suite.description,
      suitePath: suite.suitePath,
      baseDir: suite.baseDir,
      cases: {
        lock: {
          name: 'lock',
          implementations: { ...suite.cases.lock.implementations },
          options: { lockFile },
        },
      },
    };
    const result = await runBenchmark({
      config,
      suite: mutableSuite,
      report: false,
    });
    assert.deepStrictEqual(result.stats.maxActiveWorkers, 1);
    assert.ok(!fs.existsSync(`${lockFile}.overlap`));
  },
  { timeout: 60000 },
);

test(
  'benchmark loads only selected implementation',
  async () => {
    const resultDir = path.join(outRoot, `load-${Date.now()}`);
    const config = shortConfig({
      repetitions: 1,
      resultDir,
      metrics: { profile: 'minimal' },
    });
    const suite = loadSuite(path.join(fixturesDir, 'suites', 'load-one.js'));
    const result = await runBenchmark({ config, suite, report: false });
    for (const run of result.runs) {
      assert.deepStrictEqual(run.status, 'completed');
      assert.deepStrictEqual(run.resultSink, run.implementationName);
    }
  },
  { timeout: 60000 },
);

test(
  'benchmark worker crash and validation failure are recorded',
  async () => {
    const resultDir = path.join(outRoot, `fail-${Date.now()}`);
    const config = shortConfig({
      repetitions: 1,
      resultDir,
      metrics: { profile: 'minimal' },
    });
    const suite = loadSuite(path.join(fixturesDir, 'suites', 'failure.js'));
    const result = await runBenchmark({ config, suite, report: false });
    assert.ok(result.exitCode !== 0);
    assert.ok(result.runs.every((r) => r.status === 'failed'));
    const codes = result.runs.flatMap((r) =>
      (r.errors || []).map((e) => e.code),
    );
    assert.ok(codes.length > 0);
  },
  { timeout: 60000 },
);

test(
  'benchmark async implementation with bounded concurrency',
  async () => {
    const resultDir = path.join(outRoot, `async-${Date.now()}`);
    const config = shortConfig({
      repetitions: 1,
      concurrency: 2,
      resultDir,
      metrics: { profile: 'minimal' },
    });
    const suite = loadSuite(path.join(fixturesDir, 'suites', 'async.js'));
    const result = await runBenchmark({ config, suite, report: false });
    assert.deepStrictEqual(result.runs[0].status, 'completed');
    assert.deepStrictEqual(result.runs[0].measurement.concurrency, 4);
  },
  { timeout: 60000 },
);

test(
  'benchmark custom metrics appear in results',
  async () => {
    const resultDir = path.join(outRoot, `custom-${Date.now()}`);
    const config = shortConfig({
      repetitions: 1,
      resultDir,
      metrics: { profile: 'minimal' },
    });
    const suite = loadSuite(path.join(fixturesDir, 'suites', 'custom.js'));
    const result = await runBenchmark({ config, suite, report: false });
    assert.deepStrictEqual(result.runs[0].status, 'completed');
    const custom = result.runs[0].customMetrics;
    assert.ok(custom);
    assert.ok(
      Object.keys(custom.counters || {}).length +
        Object.keys(custom.histograms || {}).length >
        0,
    );
  },
  { timeout: 60000 },
);

test(
  'benchmark resume skips completed entries',
  async () => {
    const resultDir = path.join(outRoot, `resume-${Date.now()}`);
    const config = shortConfig({
      repetitions: 2,
      resultDir,
      metrics: { profile: 'minimal' },
    });
    const suite = loadSuite(path.join(fixturesDir, 'suites', 'cpu.js'));
    const first = await runBenchmark({ config, suite, report: false });
    assert.ok(first.stats.completed >= 1);

    const store = openExistingStore(resultDir);
    const manifest = loadManifest(store);
    const done = completedRunIds(manifest);
    assert.ok(done.size >= 1);

    const resumeConfig = shortConfig({
      repetitions: 2,
      resultDir,
      resume: true,
      metrics: { profile: 'minimal' },
    });
    const second = await runBenchmark({
      config: resumeConfig,
      suite,
      report: false,
    });
    assert.ok(second.runs.length >= first.runs.length);
  },
  { timeout: 90000 },
);

test(
  'benchmark report API regenerates HTML',
  async () => {
    const resultDir = path.join(outRoot, `report-${Date.now()}`);
    const config = shortConfig({
      repetitions: 1,
      resultDir,
      metrics: { profile: 'minimal' },
    });
    const suite = loadSuite(path.join(fixturesDir, 'suites', 'cpu.js'));
    await runBenchmark({ config, suite, report: false });
    const rendered = await renderReport(resultDir);
    assert.ok(fs.existsSync(rendered.reportPath));
  },
  { timeout: 60000 },
);

test('benchmark public API exports', () => {
  assert.deepStrictEqual(Object.keys(metatests).sort(), [
    'benchmark',
    'case',
    'renderReport',
  ]);
  assert.deepStrictEqual(typeof metatests.case, 'function');
  assert.deepStrictEqual(typeof metatests.benchmark, 'function');
  assert.deepStrictEqual(typeof metatests.renderReport, 'function');
});

const exampleSuites = [
  'buffer',
  'fs-read',
  'object-vs-map',
  'promise-vs-callback',
  'queue',
];

for (const name of exampleSuites) {
  test(
    `example suite ${name} completes`,
    async () => {
      const resultDir = path.join(outRoot, `example-${name}-${Date.now()}`);
      const config = shortConfig({
        repetitions: 1,
        resultDir,
        output: outRoot,
        metrics: { profile: 'minimal' },
      });
      const suite = loadSuite(
        path.join(fixturesDir, 'examples', name, 'benchmark.js'),
      );
      const result = await runBenchmark({
        config,
        suite,
        report: false,
      });
      assert.deepStrictEqual(result.exitCode, 0);
      assert.ok(result.stats.completed >= 1);
      assert.deepStrictEqual(result.stats.failed, 0);
      assert.ok(result.runs.every((run) => run.status === 'completed'));
    },
    { timeout: 60000 },
  );
}

test('benchmark missing executable fails before workers', async () => {
  let err = null;
  try {
    loadBenchmarkConfig({
      overrides: {
        duration: 10,
        nodes: [{ name: 'missing', executable: '/no/such/node-binary' }],
        metrics: { profile: 'minimal' },
        output: outRoot,
        warmup: {
          minDuration: 1,
          maxDuration: 2,
          windowDuration: 1,
          stableWindows: 1,
          maxVariation: 1,
          maxSlope: 1,
        },
      },
    });
  } catch (e) {
    err = e;
  }
  assert.ok(err instanceof ConfigError);
  assert.match(err.message, /executable|missing/i);
});
