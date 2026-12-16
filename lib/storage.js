'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { writeJsonAtomic } = require('./worker.js');
const { buildSummary, summaryToCsv } = require('./statistics.js');

const RESULT_SCHEMA_VERSION = '1.0.0';

const formatRunDirName = (date = new Date()) => {
  const iso = date.toISOString(); // 2026-08-02T13:00:00.000Z
  return iso.replace(/:/g, '-');
};

const ensureDir = (dir) => {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

const createResultStore = (outputRoot, options = {}) => {
  const root = options.resultDir
    ? path.resolve(options.resultDir)
    : path.join(path.resolve(outputRoot), formatRunDirName());

  const runsDir = path.join(root, 'runs');
  const logsDir = path.join(root, 'logs');
  ensureDir(runsDir);
  ensureDir(logsDir);

  return {
    root,
    runsDir,
    logsDir,
    manifestPath: path.join(root, 'manifest.json'),
    summaryPath: path.join(root, 'summary.json'),
    reportPath: path.join(root, 'report.html'),
    csvPath: path.join(root, 'results.csv'),
  };
};

const loadManifest = (store) => {
  if (!fs.existsSync(store.manifestPath)) return null;
  return JSON.parse(fs.readFileSync(store.manifestPath, 'utf8'));
};

const saveManifest = (store, manifest) => {
  writeJsonAtomic(store.manifestPath, manifest);
};

const createManifest = ({ suite, config, plan, environment, probedNodes }) => ({
  schemaVersion: RESULT_SCHEMA_VERSION,
  suite: {
    name: suite.name,
    description: suite.description,
    suitePath: suite.suitePath,
    cases: Object.fromEntries(
      Object.entries(suite.cases).map(([name, c]) => [
        name,
        {
          implementations: c.implementations,
          concurrency: c.concurrency,
          mode: c.mode,
        },
      ]),
    ),
  },
  config,
  plan: {
    createdAt: plan.createdAt,
    order: plan.order,
    seed: plan.seed,
    total: plan.total,
    entries: plan.entries.map((e) => ({
      id: e.id,
      index: e.index,
      runtimeName: e.runtimeName,
      caseName: e.caseName,
      implementationName: e.implementationName,
      implementationPath: e.implementationPath,
      repetition: e.repetition,
      concurrency: e.concurrency,
      mode: e.mode,
    })),
  },
  environment,
  probedNodes,
  startedAt: new Date().toISOString(),
  completedAt: null,
  status: 'running',
  runs: {},
});

const updateRunStatus = (manifest, runId, status, extra = {}) => {
  const previous = manifest.runs[runId] || {};
  manifest.runs[runId] = {
    ...previous,
    status,
    updatedAt: new Date().toISOString(),
    ...extra,
  };
};

const runFilePath = (store, runId) => path.join(store.runsDir, `${runId}.json`);

const logPaths = (store, runId) => ({
  stdout: path.join(store.logsDir, `${runId}.stdout.log`),
  stderr: path.join(store.logsDir, `${runId}.stderr.log`),
});

const loadRun = (store, runId) => {
  const file = runFilePath(store, runId);
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
};

const iterateRuns = function* (store) {
  const files = fs
    .readdirSync(store.runsDir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  for (const file of files) {
    const full = path.join(store.runsDir, file);
    yield JSON.parse(fs.readFileSync(full, 'utf8'));
  }
};

const loadAllRuns = (store) => [...iterateRuns(store)];

const completedRunIds = (manifest) => {
  const ids = new Set();
  for (const [id, meta] of Object.entries(manifest.runs || {})) {
    if (meta.status === 'completed' || meta.status === 'failed') {
      // failed runs can be retried; completed are skipped on resume
      if (meta.status === 'completed') ids.add(id);
    }
  }
  return ids;
};

const finalizeStore = (store, manifest, options = {}) => {
  const runs = loadAllRuns(store);
  const summary = buildSummary(runs, {
    baseline: manifest.config.baseline || {},
    seed: manifest.config.seed,
  });
  writeJsonAtomic(store.summaryPath, summary);
  writeJsonAtomic(store.csvPath.replace(/\.csv$/, '.csv'), summaryToCsv(runs));

  manifest.completedAt = new Date().toISOString();
  manifest.status = options.status || 'completed';
  manifest.summaryPath = 'summary.json';
  saveManifest(store, manifest);
  return { summary, runs };
};

const openExistingStore = (resultDir) => {
  const root = path.resolve(resultDir);
  if (!fs.existsSync(root)) {
    throw new Error(`Result directory not found: ${root}`);
  }
  return {
    root,
    runsDir: path.join(root, 'runs'),
    logsDir: path.join(root, 'logs'),
    manifestPath: path.join(root, 'manifest.json'),
    summaryPath: path.join(root, 'summary.json'),
    reportPath: path.join(root, 'report.html'),
    csvPath: path.join(root, 'results.csv'),
  };
};

module.exports = {
  RESULT_SCHEMA_VERSION,
  formatRunDirName,
  createResultStore,
  openExistingStore,
  loadManifest,
  saveManifest,
  createManifest,
  updateRunStatus,
  runFilePath,
  logPaths,
  loadRun,
  iterateRuns,
  loadAllRuns,
  completedRunIds,
  finalizeStore,
  writeJsonAtomic,
};
