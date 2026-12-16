'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { delay } = require('metautil');
const {
  probeAllNodes,
  collectEnvironment,
} = require('./metrics-environment.js');
const { buildExecutionPlan, pendingEntries } = require('./plan.js');
const { loadSuite } = require('./contract.js');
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
const { READY_MESSAGE } = require('./worker.js');
const { buildHtml, renderReport } = require('./report.js');

const WORKER_SCRIPT = path.join(__dirname, '..', 'bin', 'benchmark-worker.js');

class BenchmarkError extends Error {
  constructor(message) {
    super(message);
    this.name = 'BenchmarkError';
  }
}

const spawnPlanEntry = (entry, input, options = {}) =>
  new Promise((resolve) => {
    const {
      timeoutMs,
      gracePeriodMs = 5000,
      stdoutPath,
      stderrPath,
      signal,
    } = options;

    const inputPath = input.inputPath;
    writeJsonAtomic(inputPath, input.payload);

    const stdout = fs.openSync(stdoutPath, 'w');
    const stderr = fs.openSync(stderrPath, 'w');

    const child = spawn(
      entry.runtime.executable,
      [...entry.runtime.args, WORKER_SCRIPT, inputPath],
      {
        env: { ...process.env, ...entry.runtime.env },
        stdio: ['ignore', stdout, stderr],
      },
    );

    let settled = false;
    let timedOut = false;
    let ready = false;
    let killTimer = null;
    let timeoutTimer = null;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timeoutTimer) clearTimeout(timeoutTimer);
      if (killTimer) clearTimeout(killTimer);
      try {
        fs.closeSync(stdout);
      } catch {
        // ignore
      }
      try {
        fs.closeSync(stderr);
      } catch {
        // ignore
      }
      resolve(result);
    };

    // Readiness is signaled on stdout; since we redirected to a file, poll it.
    const readyPoll = setInterval(() => {
      try {
        const content = fs.readFileSync(stdoutPath, 'utf8');
        if (content.includes(READY_MESSAGE)) {
          ready = true;
          clearInterval(readyPoll);
        }
      } catch {
        // ignore
      }
    }, 25);

    if (timeoutMs && timeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
        killTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
        }, gracePeriodMs);
      }, timeoutMs);
    }

    const onAbort = () => {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, gracePeriodMs);
    };

    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }

    child.on('error', (err) => {
      clearInterval(readyPoll);
      finish({
        status: 'failed',
        pid: child.pid,
        error: { code: 'SPAWN_FAILED', message: err.message },
        timedOut,
        ready,
      });
    });

    child.on('close', (code, killSignal) => {
      clearInterval(readyPoll);
      let runResult = null;
      try {
        if (fs.existsSync(input.payload.outputPath)) {
          runResult = JSON.parse(
            fs.readFileSync(input.payload.outputPath, 'utf8'),
          );
        }
      } catch (err) {
        runResult = null;
        finish({
          status: 'failed',
          pid: child.pid,
          exitCode: code,
          signal: killSignal,
          timedOut,
          ready,
          error: {
            code: 'RESULT_READ_FAILED',
            message: err.message,
          },
        });
        return;
      }

      if (runResult) {
        finish({
          status: runResult.status,
          pid: child.pid,
          exitCode: code,
          signal: killSignal,
          timedOut,
          ready,
          result: runResult,
        });
        return;
      }

      let status = 'failed';
      if (timedOut) status = 'timeout';
      else if (code === 0) status = 'completed';

      finish({
        status,
        pid: child.pid,
        exitCode: code,
        signal: killSignal,
        timedOut,
        ready,
        error: timedOut
          ? { code: 'TIMEOUT', message: 'Worker exceeded timeout' }
          : {
              code: 'WORKER_EXIT',
              message: `Worker exited with code ${code} signal ${killSignal}`,
            },
      });
    });
  });

const runBenchmark = async (options = {}) => {
  const config = options.config ? options.config : loadBenchmarkConfig(options);

  const suite =
    options.suite ||
    loadSuite(options.suitePath || options.args?.suite || options.args?._?.[0]);

  if (!suite || !Object.keys(suite.cases).length) {
    throw new ConfigError('Empty benchmark suite');
  }

  // Validate before any child process starts (nodes already checked in config).
  const probedNodes = await probeAllNodes(config.nodes);
  const environment = collectEnvironment().snapshot.value;
  const plan = buildExecutionPlan(suite, config);

  let store;
  let manifest;

  if (config.resume && config.resultDir) {
    store = openExistingStore(config.resultDir);
    manifest = loadManifest(store);
    if (!manifest) {
      throw new BenchmarkError(
        `Cannot resume: manifest.json missing in ${store.root}`,
      );
    }
  } else {
    store = createResultStore(config.output, {
      resultDir: config.resultDir || undefined,
    });
    manifest = createManifest({
      suite,
      config,
      plan,
      environment,
      probedNodes,
    });
    saveManifest(store, manifest);
  }

  const doneIds = completedRunIds(manifest);
  const queue = pendingEntries(plan, doneIds);
  const pids = new Set();
  let activeWorkers = 0;
  let maxActiveWorkers = 0;
  let interrupted = false;
  let failedRequired = false;

  const ac = new AbortController();
  const onSigInt = () => {
    interrupted = true;
    ac.abort();
  };
  process.on('SIGINT', onSigInt);
  process.on('SIGTERM', onSigInt);

  const tmpDir = path.join(store.root, '.tmp');
  fs.mkdirSync(tmpDir, { recursive: true });

  try {
    for (const entry of queue) {
      if (interrupted) break;

      const outputPath = runFilePath(store, entry.id);
      const logs = logPaths(store, entry.id);
      const inputPath = path.join(tmpDir, `${entry.id}.input.json`);

      updateRunStatus(manifest, entry.id, 'running', {
        startedAt: new Date().toISOString(),
      });
      saveManifest(store, manifest);

      const payload = {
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
          detected: probedNodes.find((n) => n.name === entry.runtime.name)
            ?.detected,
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
      };

      activeWorkers += 1;
      maxActiveWorkers = Math.max(maxActiveWorkers, activeWorkers);

      const outcome = await spawnPlanEntry(
        entry,
        { inputPath, payload },
        {
          timeoutMs: config.timeout,
          gracePeriodMs: config.gracePeriod,
          stdoutPath: logs.stdout,
          stderrPath: logs.stderr,
          signal: ac.signal,
        },
      );

      activeWorkers -= 1;
      if (outcome.pid) pids.add(outcome.pid);

      if (!outcome.result && outcome.status !== 'completed') {
        // Persist a failure record so partial results survive.
        writeJsonAtomic(outputPath, {
          schemaVersion: '1.0.0',
          id: entry.id,
          status: outcome.status,
          suiteName: suite.name,
          caseName: entry.caseName,
          implementationName: entry.implementationName,
          implementationPath: entry.implementationPath,
          repetition: entry.repetition,
          runtimeName: entry.runtimeName,
          runtime: payload.runtime,
          pid: outcome.pid || null,
          errors: [outcome.error].filter(Boolean),
          warnings: [],
          warmup: null,
          measurement: null,
          metrics: null,
          finishedAt: new Date().toISOString(),
        });
        failedRequired = true;
      } else if (outcome.result?.status === 'failed') {
        failedRequired = true;
      }

      updateRunStatus(
        manifest,
        entry.id,
        outcome.result?.status || outcome.status,
        {
          pid: outcome.pid,
          exitCode: outcome.exitCode,
          timedOut: outcome.timedOut,
          finishedAt: new Date().toISOString(),
          resultFile: `runs/${entry.id}.json`,
        },
      );
      saveManifest(store, manifest);

      try {
        fs.unlinkSync(inputPath);
      } catch {
        // ignore
      }

      if (
        !interrupted &&
        config.cooldown > 0 &&
        queue.indexOf(entry) < queue.length - 1
      ) {
        await delay(config.cooldown);
      }
    }
  } finally {
    process.removeListener('SIGINT', onSigInt);
    process.removeListener('SIGTERM', onSigInt);
  }

  let finalStatus = 'completed';
  if (interrupted) finalStatus = 'interrupted';
  else if (failedRequired) finalStatus = 'failed';

  const { summary, runs } = finalizeStore(store, manifest, {
    status: finalStatus,
  });

  let reportPath = null;
  if (options.report !== false) {
    const html = buildHtml({
      store,
      manifest,
      summary,
      runs,
      previous: options.previous || null,
    });
    fs.writeFileSync(store.reportPath, html, 'utf8');
    reportPath = store.reportPath;
  }

  let exitCode = 0;
  if (interrupted) exitCode = 130;
  else if (failedRequired) exitCode = 1;

  return {
    status: finalStatus,
    store,
    manifest,
    summary,
    runs,
    reportPath,
    stats: {
      planned: plan.total,
      completed: runs.filter((r) => r.status === 'completed').length,
      failed: runs.filter((r) => r.status === 'failed').length,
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
