'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { accessSync, constants } = fs;
const { duration: metaDuration, Error: MetaError } = require('metautil');

const SCHEMA_VERSION = '1.0.0';
const MODES = ['throughput', 'latency'];

const DEFAULT_CONFIG = Object.freeze({
  schemaVersion: SCHEMA_VERSION,
  duration: 120000,
  repetitions: 3,
  sampleInterval: 1000,
  cooldown: 3000,
  order: 'round-robin',
  seed: 1,
  mode: 'throughput',
  concurrency: 1,
  timeout: null,
  gracePeriod: 5000,
  warmup: Object.freeze({
    strategy: 'stable',
    minDuration: 10000,
    maxDuration: 30000,
    windowDuration: 1000,
    stableWindows: 5,
    maxVariation: 0.03,
    maxSlope: 0.01,
  }),
  nodes: Object.freeze([]),
  metrics: Object.freeze({ profile: 'runtime' }),
  output: '.benchmarks',
  baseline: Object.freeze({}),
  resume: false,
  resultDir: null,
});

// Single-token forms including explicit milliseconds (metautil.duration
// does not support the "ms" suffix — "500ms" would be read as seconds).
const DURATION_RE = /^(\d+(?:\.\d+)?)(ms|s|m|h)?$/i;

class ConfigError extends MetaError {
  constructor(message) {
    super(message, 'ECONFIG');
    this.name = 'ConfigError';
  }
}

const deepFreeze = (value) => {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) {
    return value;
  }
  for (const key of Reflect.ownKeys(value)) {
    deepFreeze(value[key]);
  }
  return Object.freeze(value);
};

const deepClone = (value) =>
  value === undefined ? value : structuredClone(value);

const parseDuration = (value, fieldName = 'duration') => {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0 || !Number.isInteger(value)) {
      throw new ConfigError(
        `Invalid ${fieldName}: expected non-negative integer ` +
          `milliseconds, got ${value}`,
      );
    }
    return value;
  }
  if (typeof value !== 'string') {
    throw new ConfigError(
      `Invalid ${fieldName}: expected number or duration string, ` +
        `got ${typeof value}`,
    );
  }
  const trimmed = value.trim();
  const match = DURATION_RE.exec(trimmed);
  if (match) {
    const amount = Number(match[1]);
    const unit = (match[2] || 'ms').toLowerCase();
    const multipliers = { ms: 1, s: 1000, m: 60000, h: 3600000 };
    const ms = Math.round(amount * multipliers[unit]);
    if (!Number.isFinite(ms) || ms < 0) {
      throw new ConfigError(`Invalid ${fieldName}: "${value}"`);
    }
    return ms;
  }
  // Multi-part forms such as "1d 43s" via metautil.
  if (/ms/i.test(trimmed)) {
    throw new ConfigError(
      `Invalid ${fieldName}: "${value}". Use forms like 500ms, 10s, 2m`,
    );
  }
  const ms = metaDuration(trimmed);
  if (!Number.isFinite(ms) || ms < 0 || (ms === 0 && !/^0/.test(trimmed))) {
    throw new ConfigError(
      `Invalid ${fieldName}: "${value}". Use forms like 500ms, 10s, 2m`,
    );
  }
  return ms;
};

const resolvePath = (baseDir, target) => {
  if (!target) return target;
  if (path.isAbsolute(target)) return path.normalize(target);
  return path.resolve(baseDir, target);
};

const isExecutable = (filePath) => {
  try {
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    try {
      accessSync(filePath, constants.F_OK);
      const stat = fs.statSync(filePath);
      return stat.isFile();
    } catch {
      return false;
    }
  }
};

const ALLOWED_ROOT_KEYS = new Set([
  'schemaVersion',
  'duration',
  'repetitions',
  'sampleInterval',
  'cooldown',
  'order',
  'seed',
  'mode',
  'concurrency',
  'timeout',
  'gracePeriod',
  'warmup',
  'nodes',
  'metrics',
  'output',
  'baseline',
  'resume',
  'resultDir',
]);

const ALLOWED_WARMUP_KEYS = new Set([
  'strategy',
  'minDuration',
  'maxDuration',
  'windowDuration',
  'stableWindows',
  'maxVariation',
  'maxSlope',
]);

const ALLOWED_NODE_KEYS = new Set(['name', 'executable', 'args', 'env']);
const ALLOWED_METRICS_KEYS = new Set(['profile']);

const assertNoUnknown = (obj, allowed, label) => {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new ConfigError(`${label} must be an object`);
  }
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new ConfigError(`Unknown ${label} field: "${key}"`);
    }
  }
};

const parseNodeOption = (value) => {
  if (typeof value !== 'string' || !value.includes('=')) {
    throw new ConfigError(
      `Invalid --node value "${value}". Expected name=/path/to/node`,
    );
  }
  const idx = value.indexOf('=');
  const name = value.slice(0, idx).trim();
  const executable = value.slice(idx + 1).trim();
  if (!name || !executable) {
    throw new ConfigError(
      `Invalid --node value "${value}". Expected name=/path/to/node`,
    );
  }
  return { name, executable, args: [], env: {} };
};

const normalizeWarmup = (warmup) => {
  assertNoUnknown(warmup, ALLOWED_WARMUP_KEYS, 'warmup');
  const out = {
    strategy: warmup.strategy || DEFAULT_CONFIG.warmup.strategy,
    minDuration: parseDuration(
      warmup.minDuration ?? DEFAULT_CONFIG.warmup.minDuration,
      'warmup.minDuration',
    ),
    maxDuration: parseDuration(
      warmup.maxDuration ?? DEFAULT_CONFIG.warmup.maxDuration,
      'warmup.maxDuration',
    ),
    windowDuration: parseDuration(
      warmup.windowDuration ?? DEFAULT_CONFIG.warmup.windowDuration,
      'warmup.windowDuration',
    ),
    stableWindows: warmup.stableWindows ?? DEFAULT_CONFIG.warmup.stableWindows,
    maxVariation: warmup.maxVariation ?? DEFAULT_CONFIG.warmup.maxVariation,
    maxSlope: warmup.maxSlope ?? DEFAULT_CONFIG.warmup.maxSlope,
  };
  if (!['fixed', 'stable'].includes(out.strategy)) {
    throw new ConfigError(`Invalid warmup.strategy: "${out.strategy}"`);
  }
  if (out.minDuration > out.maxDuration) {
    throw new ConfigError(
      `warmup.minDuration (${out.minDuration}) cannot exceed ` +
        `warmup.maxDuration (${out.maxDuration})`,
    );
  }
  if (!Number.isInteger(out.stableWindows) || out.stableWindows < 1) {
    throw new ConfigError('warmup.stableWindows must be a positive integer');
  }
  if (!(out.maxVariation >= 0) || !(out.maxSlope >= 0)) {
    throw new ConfigError(
      'warmup.maxVariation and warmup.maxSlope must be non-negative numbers',
    );
  }
  return out;
};

const normalizeNodes = (nodes, baseDir) => {
  if (!Array.isArray(nodes) || nodes.length === 0) {
    throw new ConfigError(
      'nodes must be a non-empty array of Node.js runtime definitions',
    );
  }
  const names = new Set();
  const executables = new Set();
  return nodes.map((node, index) => {
    assertNoUnknown(node, ALLOWED_NODE_KEYS, `nodes[${index}]`);
    if (!node.name || typeof node.name !== 'string') {
      throw new ConfigError(`nodes[${index}].name is required`);
    }
    if (!node.executable || typeof node.executable !== 'string') {
      throw new ConfigError(`nodes[${index}].executable is required`);
    }
    if (names.has(node.name)) {
      throw new ConfigError(`Duplicate node name: "${node.name}"`);
    }
    names.add(node.name);
    const executable = resolvePath(baseDir, node.executable);
    if (!isExecutable(executable)) {
      throw new ConfigError(
        `Node executable missing or not executable: "${executable}" ` +
          `(nodes[${index}].name="${node.name}")`,
      );
    }
    if (executables.has(executable)) {
      throw new ConfigError(`Duplicate node executable: "${executable}"`);
    }
    executables.add(executable);
    if (node.args !== undefined && !Array.isArray(node.args)) {
      throw new ConfigError(`nodes[${index}].args must be an array`);
    }
    if (
      node.env !== undefined &&
      (typeof node.env !== 'object' ||
        node.env === null ||
        Array.isArray(node.env))
    ) {
      throw new ConfigError(`nodes[${index}].env must be an object`);
    }
    return {
      name: node.name,
      executable,
      args: Array.isArray(node.args) ? [...node.args] : [],
      env: node.env ? { ...node.env } : {},
    };
  });
};

const normalizeMetrics = (metrics) => {
  assertNoUnknown(metrics, ALLOWED_METRICS_KEYS, 'metrics');
  const profile = metrics.profile || DEFAULT_CONFIG.metrics.profile;
  if (!['minimal', 'runtime', 'diagnostic'].includes(profile)) {
    throw new ConfigError(`Invalid metrics.profile: "${profile}"`);
  }
  return { profile };
};

const normalizeConfig = (sources, options = {}) => {
  const baseDir = options.baseDir || process.cwd();
  const merged = deepClone(DEFAULT_CONFIG);

  for (const source of sources) {
    if (!source) continue;
    assertNoUnknown(source, ALLOWED_ROOT_KEYS, 'configuration');
    if (source.schemaVersion && source.schemaVersion !== SCHEMA_VERSION) {
      throw new ConfigError(
        `Unsupported schemaVersion "${source.schemaVersion}", ` +
          `expected "${SCHEMA_VERSION}"`,
      );
    }
    if (source.duration !== undefined) {
      merged.duration = parseDuration(source.duration, 'duration');
    }
    if (source.repetitions !== undefined) {
      if (!Number.isInteger(source.repetitions) || source.repetitions < 1) {
        throw new ConfigError('repetitions must be a positive integer');
      }
      merged.repetitions = source.repetitions;
    }
    if (source.sampleInterval !== undefined) {
      merged.sampleInterval = parseDuration(
        source.sampleInterval,
        'sampleInterval',
      );
    }
    if (source.cooldown !== undefined) {
      merged.cooldown = parseDuration(source.cooldown, 'cooldown');
    }
    if (source.order !== undefined) {
      if (!['grouped', 'round-robin', 'randomized'].includes(source.order)) {
        throw new ConfigError(`Invalid order: "${source.order}"`);
      }
      merged.order = source.order;
    }
    if (source.seed !== undefined) {
      if (!Number.isInteger(source.seed)) {
        throw new ConfigError('seed must be an integer');
      }
      merged.seed = source.seed;
    }
    if (source.mode !== undefined) {
      if (!MODES.includes(source.mode)) {
        throw new ConfigError(`Invalid mode: "${source.mode}"`);
      }
      merged.mode = source.mode;
    }
    if (source.concurrency !== undefined) {
      if (!Number.isInteger(source.concurrency) || source.concurrency < 1) {
        throw new ConfigError('concurrency must be a positive integer');
      }
      merged.concurrency = source.concurrency;
    }
    if (source.timeout !== undefined && source.timeout !== null) {
      merged.timeout = parseDuration(source.timeout, 'timeout');
    }
    if (source.gracePeriod !== undefined) {
      merged.gracePeriod = parseDuration(source.gracePeriod, 'gracePeriod');
    }
    if (source.warmup !== undefined) {
      merged.warmup = {
        ...merged.warmup,
        ...deepClone(source.warmup),
      };
    }
    if (source.nodes !== undefined) {
      merged.nodes = deepClone(source.nodes);
    }
    if (source.metrics !== undefined) {
      merged.metrics = {
        ...merged.metrics,
        ...deepClone(source.metrics),
      };
    }
    if (source.output !== undefined) {
      merged.output = source.output;
    }
    if (source.baseline !== undefined) {
      merged.baseline = deepClone(source.baseline);
    }
    if (source.resume !== undefined) {
      merged.resume = Boolean(source.resume);
    }
    if (source.resultDir !== undefined) {
      merged.resultDir = source.resultDir;
    }
  }

  if (!merged.nodes || merged.nodes.length === 0) {
    merged.nodes = [
      {
        name: `node-${process.version.slice(1).split('.')[0]}`,
        executable: process.execPath,
        args: [],
        env: {},
      },
    ];
  }

  const warmup = normalizeWarmup(merged.warmup);
  const defaultTimeout =
    merged.duration + warmup.maxDuration + merged.cooldown + 60000;

  const normalized = {
    schemaVersion: SCHEMA_VERSION,
    duration: merged.duration,
    repetitions: merged.repetitions,
    sampleInterval: merged.sampleInterval,
    cooldown: merged.cooldown,
    order: merged.order,
    seed: merged.seed,
    mode: merged.mode,
    concurrency: merged.concurrency,
    timeout: merged.timeout ?? defaultTimeout,
    gracePeriod: merged.gracePeriod,
    warmup,
    nodes: normalizeNodes(merged.nodes, baseDir),
    metrics: normalizeMetrics(merged.metrics),
    output: resolvePath(baseDir, merged.output),
    baseline: merged.baseline || {},
    resume: Boolean(merged.resume),
    resultDir: merged.resultDir ? resolvePath(baseDir, merged.resultDir) : null,
  };

  if (normalized.duration < 1) {
    throw new ConfigError('duration must be at least 1ms');
  }
  if (normalized.sampleInterval < 1) {
    throw new ConfigError('sampleInterval must be at least 1ms');
  }
  if (normalized.resume && !normalized.resultDir) {
    throw new ConfigError('resume requires resultDir');
  }

  return deepFreeze(normalized);
};

const loadConfigPath = (configPath) => {
  const resolved = path.resolve(configPath);
  if (!fs.existsSync(resolved)) {
    throw new ConfigError(`Configuration path not found: ${resolved}`);
  }

  const stat = fs.statSync(resolved);
  if (stat.isDirectory()) {
    throw new ConfigError(
      `Configuration path is a directory: ${resolved}. ` +
        'Use a .json file (e.g. benchmark.config.json)',
    );
  }

  const ext = path.extname(resolved).toLowerCase();
  if (ext !== '.json') {
    throw new ConfigError(
      `Unsupported configuration file type "${ext || '(none)'}". ` +
        'Use a .json file',
    );
  }

  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(resolved, 'utf8'));
  } catch (err) {
    throw new ConfigError(
      `Invalid JSON in configuration file ${resolved}: ${err.message}`,
    );
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ConfigError(
      `Configuration file must contain an object: ${resolved}`,
    );
  }
  return {
    raw: deepClone(raw),
    baseDir: path.dirname(resolved),
    path: resolved,
  };
};

// Paths passed as arguments are relative to baseDir (current directory by
// default), paths in a configuration file are relative to that file.
const cliOverridesFromArgs = (args = {}, baseDir = process.cwd()) => {
  const overrides = {};
  if (args.duration !== undefined) overrides.duration = args.duration;
  if (args.repetitions !== undefined) overrides.repetitions = args.repetitions;
  if (args.sampleInterval !== undefined) {
    overrides.sampleInterval = args.sampleInterval;
  }
  if (args.cooldown !== undefined) overrides.cooldown = args.cooldown;
  if (args.order !== undefined) overrides.order = args.order;
  if (args.seed !== undefined) overrides.seed = args.seed;
  if (args.mode !== undefined) overrides.mode = args.mode;
  if (args.concurrency !== undefined) overrides.concurrency = args.concurrency;
  if (args.timeout !== undefined) overrides.timeout = args.timeout;
  if (args.output !== undefined) {
    overrides.output = resolvePath(baseDir, args.output);
  }
  if (args.resume !== undefined) overrides.resume = args.resume;
  if (args.resultDir !== undefined) {
    overrides.resultDir = resolvePath(baseDir, args.resultDir);
  }

  if (args.warmupMin !== undefined || args.warmupMax !== undefined) {
    overrides.warmup = {};
    if (args.warmupMin !== undefined) {
      overrides.warmup.minDuration = args.warmupMin;
    }
    if (args.warmupMax !== undefined) {
      overrides.warmup.maxDuration = args.warmupMax;
    }
    if (args.warmupStrategy !== undefined) {
      overrides.warmup.strategy = args.warmupStrategy;
    }
  } else if (args.warmupStrategy !== undefined) {
    overrides.warmup = { strategy: args.warmupStrategy };
  }

  if (args.metricsProfile !== undefined) {
    overrides.metrics = { profile: args.metricsProfile };
  }

  if (args.node !== undefined) {
    const nodes = Array.isArray(args.node) ? args.node : [args.node];
    overrides.nodes = nodes.map(parseNodeOption).map((node) => ({
      ...node,
      executable: resolvePath(baseDir, node.executable),
    }));
  }

  return overrides;
};

const loadBenchmarkConfig = (options = {}) => {
  const sources = [];
  const argsDir = options.baseDir || process.cwd();
  let baseDir = argsDir;
  let configPath = null;

  if (options.config) {
    if (typeof options.config === 'string') {
      const loaded = loadConfigPath(options.config);
      sources.push(loaded.raw);
      baseDir = loaded.baseDir;
      configPath = loaded.path;
    } else if (typeof options.config === 'object') {
      // Already normalized config is accepted as well
      const { meta, ...source } = options.config;
      sources.push(deepClone(source));
      configPath = meta?.configPath || null;
      baseDir = options.baseDir || meta?.baseDir || baseDir;
    }
  }

  if (options.overrides) {
    sources.push(deepClone(options.overrides));
  }

  if (options.args) {
    sources.push(cliOverridesFromArgs(options.args, argsDir));
  }

  const config = normalizeConfig(sources, { baseDir });
  return deepFreeze({
    ...config,
    meta: Object.freeze({
      configPath,
      baseDir,
      loadedAt: new Date().toISOString(),
    }),
  });
};

module.exports = {
  SCHEMA_VERSION,
  MODES,
  DEFAULT_CONFIG,
  ConfigError,
  parseDuration,
  resolvePath,
  isExecutable,
  deepFreeze,
  deepClone,
  normalizeConfig,
  loadConfigPath,
  cliOverridesFromArgs,
  loadBenchmarkConfig,
  parseNodeOption,
};
