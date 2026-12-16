'use strict';

const { Error: MetaError } = require('metautil');

const { percentile } = require('./metrics-helpers.js');

const METRIC_NAME_RE = /^[A-Za-z][A-Za-z0-9_.]*$/;

class CustomMetricsError extends MetaError {
  constructor(message) {
    super(message, 'ECUSTOM_METRIC');
    this.name = 'CustomMetricsError';
  }
}

const validateName = (name) => {
  if (typeof name !== 'string' || !METRIC_NAME_RE.test(name)) {
    throw new CustomMetricsError(
      `Invalid custom metric name "${name}". ` +
        'Use names like requests or io.readBytes',
    );
  }
};

const createCustomMetrics = () => {
  const counters = new Map();
  const gauges = new Map();
  const histograms = new Map();

  const ensureCounter = (name) => {
    validateName(name);
    if (!counters.has(name)) counters.set(name, 0);
    return name;
  };

  const ensureGauge = (name) => {
    validateName(name);
    if (!gauges.has(name)) gauges.set(name, 0);
    return name;
  };

  const ensureHistogram = (name) => {
    validateName(name);
    if (!histograms.has(name)) {
      histograms.set(name, {
        count: 0,
        sum: 0,
        minimum: null,
        maximum: null,
        values: [],
      });
    }
    return histograms.get(name);
  };

  const api = {
    increment(name, delta = 1) {
      ensureCounter(name);
      if (typeof delta !== 'number' || !Number.isFinite(delta)) {
        throw new CustomMetricsError('increment delta must be a finite number');
      }
      counters.set(name, counters.get(name) + delta);
    },
    add(name, delta) {
      api.increment(name, delta);
    },
    set(name, value) {
      ensureGauge(name);
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new CustomMetricsError('gauge value must be a finite number');
      }
      gauges.set(name, value);
    },
    observe(name, value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new CustomMetricsError('observe value must be a finite number');
      }
      const hist = ensureHistogram(name);
      hist.count += 1;
      hist.sum += value;
      hist.minimum =
        hist.minimum === null ? value : Math.min(hist.minimum, value);
      hist.maximum =
        hist.maximum === null ? value : Math.max(hist.maximum, value);
      hist.values.push(value);
    },
    snapshot() {
      const counterOut = {};
      for (const [name, value] of counters) {
        counterOut[name] = { type: 'counter', value };
      }
      const gaugeOut = {};
      for (const [name, value] of gauges) {
        gaugeOut[name] = { type: 'gauge', value };
      }
      const histogramOut = {};
      for (const [name, hist] of histograms) {
        const sorted = [...hist.values].sort((a, b) => a - b);
        histogramOut[name] = {
          type: 'histogram',
          count: hist.count,
          minimum: hist.minimum,
          maximum: hist.maximum,
          mean: hist.count ? hist.sum / hist.count : null,
          sum: hist.sum,
          p50: percentile(sorted, 0.5),
          p75: percentile(sorted, 0.75),
          p90: percentile(sorted, 0.9),
          p95: percentile(sorted, 0.95),
          p99: percentile(sorted, 0.99),
        };
      }
      return {
        namespace: 'custom',
        counters: counterOut,
        gauges: gaugeOut,
        histograms: histogramOut,
      };
    },
  };

  return api;
};

module.exports = {
  METRIC_NAME_RE,
  CustomMetricsError,
  createCustomMetrics,
};
