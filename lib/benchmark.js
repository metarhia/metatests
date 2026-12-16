'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const {
  probeAllNodes,
  collectEnvironment,
} = require('./metrics-environment.js');
const { buildExecutionPlan, pendingEntries } = require('./plan.js');
const { loadSuite, normalizeSuite } = require('./contract.js');
const { loadBenchmarkConfig, ConfigError, deepClone } = require('./config.js');
const {
  createResultStore,
  openExistingStore,
  createManifest,
  saveManifest,
  loadManifest,
  updateRunStatus,
  runFilePath,
  logPaths,
  completedRunIds,
  finalizeStore,
  writeJsonAtomic,
} = require('./storage.js');
const { buildHtml, loadPrevious, renderReport } = require('./report.js');

const WORKER_SCRIPT = path.join(__dirname, '..', 'bin', 'benchmark-worker.js');

class BenchmarkError extends Error {
  constructor(message) {
    super(message);
    this.name = 'BenchmarkError';
  }
}

const readRunResult = (outputPath) => {
  if (!fs.existsSync(outputPath)) return null;
  return JSON.parse(fs.readFileSync(outputPath, 'utf8'));
};

const spawnPlanEntry = (entry, payload, options) =>
  new Promise((resolve) => {
    const { timeoutMs, gracePeriodMs, inputPath, logs, signal } = options;

    writeJsonAtomic(inputPath, payload);
    // A result of previous attempt must not be taken for a new one
    fs.rmSync(payload.outputPath, { force: true });

    const stdout = fs.openSync(logs.stdout, 'w');
    const stderr = fs.openSync(logs.stderr, 'w');
    const child = spawn(
      entry.runtime.executable,
      [...entry.runtime.args, WORKER_SCRIPT, inputPath],
      {
        env: { ...process.env, ...entry.runtime.env },
        stdio: ['ignore', stdout, stderr],
      },
    );
    fs.closeSync(stdout);
    fs.closeSync(stderr);

    let timedOut = false;
    let killTimer = null;
    let timeoutTimer = null;

    const stop = () => {
      if (killTimer) return;
      child.kill('SIGTERM');
      killTimer = setTimeout(() => {
        child.kill('SIGKILL');
      }, gracePeriodMs);
    };

    const finish = (outcome) => {
      clearTimeout(timeoutTimer);
      clearTimeout(killTimer);
      signal.removeEventListener('abort', stop);
      resolve({ pid: child.pid, timedOut, ...outcome });
    };

    if (timeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        timedOut = true;
        stop();
      }, timeoutMs);
    }
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });

    child.on('error', (err) => {
      const error = { code: 'SPAWN_FAILED', message: err.message };
      finish({ status: 'failed', error });
    });

    child.on('close', (exitCode, killSignal) => {
      const exit = { exitCode, signal: killSignal };
      let result = null;
      let error = null;
      try {
        result = readRunResult(payload.outputPath);
      } catch (err) {
        error = { code: 'RESULT_READ_FAILED', message: err.message };
      }
      // Measurement may be finished before the worker was stopped
      if (result && result.status === 'completed') {
        finish({ ...exit, status: 'completed', result });
        return;
      }
      if (timedOut) {
        error = { code: 'TIMEOUT', message: 'Worker exceeded timeout' };
        finish({ ...exit, status: 'timeout', result, error });
        return;
      }
      if (result) {
        finish({ ...exit, status: result.status, result });
        return;
      }
      if (!error) {
        const reason = `code ${exitCode} signal ${killSignal}`;
        const message = `Worker exited without result: ${reason}`;
        error = { code: 'WORKER_EXIT', message };
      }
      const status = signal.aborted ? 'cancelled' : 'failed';
      finish({ ...exit, status, error });
    });
  });

const createPayload = ({ entry, suite, config, detected, outputPath }) => ({
  runId: entry.id,
  suiteName: suite.name,
  caseName: entry.caseName,
  implementationName: entry.implementationName,
  implementationPath: entry.implementationPath,
  repetition: entry.repetition,
  concurrency: entry.concurrency,
  mode: entry.mode,
  runtime: {
    name: entry.runtime.name,
    executable: entry.runtime.executable,
    args: entry.runtime.args,
    env: entry.runtime.env,
    detected,
  },
  config: {
    duration: config.duration,
    sampleInterval: config.sampleInterval,
    mode: config.mode,
    concurrency: config.concurrency,
    warmup: deepClone(config.warmup),
    metrics: deepClone(config.metrics),
  },
  options: suite.cases[entry.caseName].options || {},
  outputPath,
  startedAt: new Date().toISOString(),
});

// Run record for a worker which did not complete, so partial results survive
const createFailureRecord = (payload, outcome) => {
  const { result, status, error, pid } = outcome;
  const errors = result?.errors || [];
  return {
    schemaVersion: '1.0.0',
    id: payload.runId,
    suiteName: payload.suiteName,
    caseName: payload.caseName,
    implementationName: payload.implementationName,
    implementationPath: payload.implementationPath,
    repetition: payload.repetition,
    runtimeName: payload.runtime.name,
    runtime: payload.runtime,
    pid: pid || null,
    warnings: [],
    warmup: null,
    measurement: null,
    metrics: null,
    startedAt: payload.startedAt,
    finishedAt: new Date().toISOString(),
    ...result,
    status,
    errors: [...errors, error],
  };
};

const loadRunConfig = (options) => {
  const config = loadBenchmarkConfig(options);
  if (!config.resume) return { config, store: null, manifest: null };
  const store = openExistingStore(config.resultDir);
  const manifest = loadManifest(store);
  if (!manifest) {
    throw new BenchmarkError(
      `Cannot resume: manifest.json missing in ${store.root}`,
    );
  }
  // Results of one directory are compared with each other, so the rest of
  // runs should be done with the same settings.
  const resumed = loadBenchmarkConfig({
    config: { ...manifest.config, resume: true, resultDir: store.root },
  });
  return { config: resumed, store, manifest };
};

const assertSamePlan = (plan, manifest) => {
  const identify = (entries) =>
    JSON.stringify(entries.map((e) => [e.id, e.mode, e.concurrency]));
  if (identify(plan.entries) === identify(manifest.plan.entries)) return;
  throw new BenchmarkError('Cannot resume: suite differs from saved one');
};

const assertEmptyStore = ({ resultDir }) => {
  if (!resultDir) return;
  if (!fs.existsSync(path.join(resultDir, 'manifest.json'))) return;
  throw new BenchmarkError(
    `Result directory already contains results: ${resultDir}. ` +
      'Resume it or use another directory',
  );
};

const runBenchmark = async (options = {}) => {
  const loaded = loadRunConfig(options);
  const { config } = loaded;
  let { store, manifest } = loaded;

  const suitePath =
    options.suitePath || options.args?.suite || options.args?._?.[0];
  if (!options.suite && !suitePath) {
    throw new ConfigError('Benchmark suite is not specified');
  }
  const suite = options.suite
    ? normalizeSuite(options.suite, {
        baseDir: options.suite.baseDir || options.baseDir,
        suitePath: options.suite.suitePath,
      })
    : loadSuite(path.resolve(options.baseDir || '', suitePath));

  // Validate before any child process starts (nodes already checked in config).
  const plan = buildExecutionPlan(suite, config);
  if (manifest) assertSamePlan(plan, manifest);
  else assertEmptyStore(config);
  const previous = options.previous ? loadPrevious(options.previous) : null;
  const probedNodes = await probeAllNodes(config.nodes);

  if (!manifest) {
    const environment = collectEnvironment().snapshot.value;
    store = createResultStore(config.output, { resultDir: config.resultDir });
    manifest = createManifest({
      suite,
      config,
      plan,
      environment,
      probedNodes,
    });
    saveManifest(store, manifest);
  }

  const queue = pendingEntries(plan, completedRunIds(manifest));
  const pids = new Set();
  let activeWorkers = 0;
  let maxActiveWorkers = 0;
  let failed = false;

  const ac = new AbortController();
  const { signal } = ac;
  const interrupt = () => ac.abort();
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);

  const tmpDir = path.join(store.root, '.tmp');
  fs.mkdirSync(tmpDir, { recursive: true });

  try {
    for (const [index, entry] of queue.entries()) {
      if (index > 0 && config.cooldown > 0) {
        // Rejected only when interrupted
        await delay(config.cooldown, null, { signal }).catch(() => {});
      }
      if (signal.aborted) break;

      const node = probedNodes.find((n) => n.name === entry.runtime.name);
      const outputPath = runFilePath(store, entry.id);
      const inputPath = path.join(tmpDir, `${entry.id}.input.json`);
      const payload = createPayload({
        entry,
        suite,
        config,
        detected: node?.detected,
        outputPath,
      });

      updateRunStatus(manifest, entry.id, 'running', {
        startedAt: payload.startedAt,
      });
      saveManifest(store, manifest);

      activeWorkers += 1;
      maxActiveWorkers = Math.max(maxActiveWorkers, activeWorkers);
      const outcome = await spawnPlanEntry(entry, payload, {
        timeoutMs: config.timeout,
        gracePeriodMs: config.gracePeriod,
        inputPath,
        logs: logPaths(store, entry.id),
        signal,
      });
      activeWorkers -= 1;
      if (outcome.pid) pids.add(outcome.pid);

      if (outcome.error) {
        writeJsonAtomic(outputPath, createFailureRecord(payload, outcome));
      }
      if (outcome.status !== 'completed' && !signal.aborted) failed = true;

      updateRunStatus(manifest, entry.id, outcome.status, {
        pid: outcome.pid,
        exitCode: outcome.exitCode,
        timedOut: outcome.timedOut,
        finishedAt: new Date().toISOString(),
        resultFile: `runs/${entry.id}.json`,
      });
      saveManifest(store, manifest);
      fs.rmSync(inputPath, { force: true });
    }
  } finally {
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  let status = 'completed';
  let exitCode = 0;
  if (signal.aborted) {
    status = 'interrupted';
    exitCode = 130;
  } else if (failed) {
    status = 'failed';
    exitCode = 1;
  }

  const { summary, runs } = finalizeStore(store, manifest, { status });

  let reportPath = null;
  if (options.report !== false) {
    const html = buildHtml({ manifest, summary, runs, previous });
    fs.writeFileSync(store.reportPath, html, 'utf8');
    reportPath = store.reportPath;
  }

  const countRuns = (...statuses) =>
    runs.filter((r) => statuses.includes(r.status)).length;

  return {
    status,
    store,
    manifest,
    summary,
    runs,
    reportPath,
    stats: {
      planned: plan.total,
      completed: countRuns('completed'),
      failed: countRuns('failed', 'timeout'),
      uniquePids: pids.size,
      maxActiveWorkers,
    },
    exitCode,
  };
};

const benchmark = async (options = {}) => {
  if (typeof options === 'string') {
    return runBenchmark({ suitePath: options });
  }
  return runBenchmark(options);
};

module.exports = {
  BenchmarkError,
  benchmark,
  runBenchmark,
  renderReport,
};
