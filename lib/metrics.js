'use strict';

const { createCpuCollector } = require('./metrics-cpu.js');
const { createMemoryCollector } = require('./metrics-memory.js');
const { createResourceCollector } = require('./metrics-resource.js');
const { createGcCollector } = require('./metrics-gc.js');
const { createEventLoopCollector } = require('./metrics-event-loop.js');
const { collectEnvironment } = require('./metrics-environment.js');
const { createCustomMetrics } = require('./metrics-custom.js');

const PROFILES = {
  minimal: ['cpu', 'memory', 'resource'],
  runtime: ['cpu', 'memory', 'resource', 'gc', 'eventLoop'],
  diagnostic: ['cpu', 'memory', 'resource', 'gc', 'eventLoop'],
};

const createCollector = (name, options) => {
  switch (name) {
    case 'cpu':
      return createCpuCollector(options);
    case 'memory':
      return createMemoryCollector(options);
    case 'resource':
      return createResourceCollector(options);
    case 'gc':
      return createGcCollector(options);
    case 'eventLoop':
      return createEventLoopCollector(options);
    default:
      throw new Error(`Unknown metric collector: ${name}`);
  }
};

const createMetricsSession = (profile = 'runtime', options = {}) => {
  const names = PROFILES[profile] || PROFILES.runtime;
  const collectors = names.map((name) =>
    createCollector(name, { ...options, profile }),
  );
  const custom = createCustomMetrics();
  let started = false;

  return {
    profile,
    custom,
    start({ isAsync = true } = {}) {
      for (const collector of collectors) collector.start({ isAsync });
      started = true;
    },
    sample(elapsedNs) {
      if (!started) return;
      for (const collector of collectors) collector.sample(elapsedNs);
    },
    end(wallNs) {
      const metrics = {
        profile,
        environment: collectEnvironment().snapshot,
        collectors: {},
        totalCollectorOverheadNs: 0,
      };
      for (const collector of collectors) {
        const result = collector.end(wallNs);
        metrics.collectors[collector.name] = result;
        metrics.totalCollectorOverheadNs += result.collectorOverheadNs || 0;
      }
      metrics.custom = custom.snapshot();
      return metrics;
    },
    disconnect() {
      for (const collector of collectors) collector.disconnect();
    },
  };
};

module.exports = {
  PROFILES,
  createMetricsSession,
  createCustomMetrics,
};
