'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { MODES, ConfigError, deepFreeze, deepClone } = require('./config.js');

const noopAsync = async () => {};
const noopValidate = async () => true;

const defaultHooks = {
  setup: noopAsync,
  validate: noopValidate,
  teardown: noopAsync,
};

class ContractError extends Error {
  constructor(message, code = 'CONTRACT_ERROR') {
    super(message);
    this.name = 'ContractError';
    this.code = code;
  }
}

const loadSuite = (suitePath, options = {}) => {
  const resolved = path.resolve(suitePath);
  if (!fs.existsSync(resolved)) {
    throw new ConfigError(`Suite file not found: ${resolved}`);
  }
  delete require.cache[require.resolve(resolved)];
  const raw = require(resolved);
  const suite = raw && raw.default ? raw.default : raw;
  if (!suite || typeof suite !== 'object' || Array.isArray(suite)) {
    throw new ConfigError(`Suite must export an object: ${resolved}`);
  }
  return normalizeSuite(suite, {
    baseDir: options.baseDir || path.dirname(resolved),
    suitePath: resolved,
  });
};

function normalizeSuite(suite, options = {}) {
  const baseDir = options.baseDir || process.cwd();
  if (!suite.name || typeof suite.name !== 'string') {
    throw new ConfigError('Suite must have a string "name"');
  }
  if (!suite.cases || typeof suite.cases !== 'object') {
    throw new ConfigError('Suite must have a non-empty "cases" object');
  }

  const caseNames = Object.keys(suite.cases);
  if (caseNames.length === 0) {
    throw new ConfigError('Suite cases must not be empty');
  }

  const cases = {};
  for (const caseName of caseNames) {
    const caseDef = suite.cases[caseName];
    if (!caseDef || typeof caseDef !== 'object') {
      throw new ConfigError(`Invalid case definition: "${caseName}"`);
    }
    if (
      !caseDef.implementations ||
      typeof caseDef.implementations !== 'object'
    ) {
      throw new ConfigError(
        `Case "${caseName}" must declare an implementations map`,
      );
    }
    const implNames = Object.keys(caseDef.implementations);
    if (implNames.length === 0) {
      throw new ConfigError(
        `Case "${caseName}" must declare at least one implementation`,
      );
    }
    const { mode, concurrency } = caseDef;
    if (mode !== undefined && !MODES.includes(mode)) {
      throw new ConfigError(`Invalid mode "${mode}" in case "${caseName}"`);
    }
    if (
      concurrency !== undefined &&
      (!Number.isInteger(concurrency) || concurrency < 1)
    ) {
      throw new ConfigError(
        `Concurrency in case "${caseName}" must be a positive integer`,
      );
    }
    const implementations = {};
    for (const implName of implNames) {
      const modulePath = caseDef.implementations[implName];
      if (typeof modulePath !== 'string' || !modulePath) {
        throw new ConfigError(
          `Implementation "${implName}" in case "${caseName}" ` +
            'must be a module path string',
        );
      }
      const resolved = path.isAbsolute(modulePath)
        ? path.normalize(modulePath)
        : path.resolve(baseDir, modulePath);
      if (!fs.existsSync(resolved)) {
        throw new ConfigError(
          `Implementation module not found: "${resolved}" ` +
            `(case "${caseName}", implementation "${implName}")`,
        );
      }
      implementations[implName] = resolved;
    }
    cases[caseName] = deepFreeze({
      name: caseName,
      concurrency,
      mode,
      implementations: deepFreeze(implementations),
      options: deepFreeze(deepClone(caseDef.options || {})),
    });
  }

  return deepFreeze({
    name: suite.name,
    description: suite.description || '',
    cases: deepFreeze(cases),
    suitePath: options.suitePath || null,
    baseDir,
  });
}

const loadImplementation = (modulePath) => {
  const resolved = path.resolve(modulePath);
  delete require.cache[require.resolve(resolved)];
  const raw = require(resolved);
  const impl = raw && raw.default ? raw.default : raw;
  if (!impl || typeof impl !== 'object') {
    throw new ContractError(
      `Implementation must export an object: ${resolved}`,
      'INVALID_EXPORT',
    );
  }
  if (typeof impl.run !== 'function') {
    throw new ContractError(
      `Implementation must export a run() function: ${resolved}`,
      'MISSING_RUN',
    );
  }
  return {
    modulePath: resolved,
    setup: typeof impl.setup === 'function' ? impl.setup : defaultHooks.setup,
    run: impl.run,
    validate:
      typeof impl.validate === 'function'
        ? impl.validate
        : defaultHooks.validate,
    teardown:
      typeof impl.teardown === 'function'
        ? impl.teardown
        : defaultHooks.teardown,
    meta: impl.meta || {},
  };
};

const isThenable = (value) =>
  value !== null &&
  typeof value === 'object' &&
  typeof value.then === 'function';

const toAsync = async (fn, ...args) => {
  const result = fn(...args);
  if (isThenable(result)) return await result;
  return result;
};

const createBenchmarkContext = (input) => {
  const context = {
    suite: input.suiteName,
    case: input.caseName,
    implementation: input.implementationName,
    repetition: input.repetition,
    runtime: deepFreeze(deepClone(input.runtime || {})),
    config: deepFreeze({
      duration: input.config.duration,
      sampleInterval: input.config.sampleInterval,
      mode: input.config.mode,
      concurrency: input.config.concurrency,
      warmup: deepClone(input.config.warmup),
    }),
    options: deepFreeze(deepClone(input.options || {})),
    metrics: input.metrics,
    signal: input.signal || null,
  };
  return deepFreeze(context);
};

const runValidation = async (impl, state, context) => {
  let result;
  try {
    result = await toAsync(impl.run, state, context);
  } catch (err) {
    const error = new ContractError(
      `Validation run() rejected: ${err.message}`,
      'VALIDATION_RUN_REJECTED',
    );
    error.cause = err;
    throw error;
  }
  let valid;
  try {
    valid = await toAsync(impl.validate, result, state, context);
  } catch (err) {
    const error = new ContractError(
      `validate() rejected: ${err.message}`,
      'VALIDATION_REJECTED',
    );
    error.cause = err;
    throw error;
  }
  if (!valid) {
    throw new ContractError(
      'validate() returned a falsy value',
      'VALIDATION_FAILED',
    );
  }
  return result;
};

const runSetup = async (impl, context) => {
  try {
    return await toAsync(impl.setup, context);
  } catch (err) {
    const error = new ContractError(
      `setup() failed: ${err.message}`,
      'SETUP_FAILED',
    );
    error.cause = err;
    throw error;
  }
};

const runTeardown = async (impl, state, context) => {
  try {
    await toAsync(impl.teardown, state, context);
  } catch (err) {
    const error = new ContractError(
      `teardown() failed: ${err.message}`,
      'TEARDOWN_FAILED',
    );
    error.cause = err;
    throw error;
  }
};

module.exports = {
  ContractError,
  loadSuite,
  normalizeSuite,
  loadImplementation,
  createBenchmarkContext,
  runValidation,
  runSetup,
  runTeardown,
  isThenable,
  toAsync,
};
