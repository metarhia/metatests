'use strict';

const nowNs = () => process.hrtime.bigint();

const timed = (fn) => {
  const start = nowNs();
  let value;
  let error = null;
  try {
    value = fn();
  } catch (err) {
    error = err;
    value = null;
  }
  const overheadNs = Number(nowNs() - start);
  return { value, overheadNs, error };
};

const unavailable = (name, reason) => ({
  name,
  available: false,
  reason,
  value: null,
});

const available = (name, value, extra = {}) => ({
  name,
  available: true,
  value,
  ...extra,
});

const percentile = (sorted, p) => {
  if (!sorted.length) return null;
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  const w = idx - lo;
  return sorted[lo] * (1 - w) + sorted[hi] * w;
};

const summarizeSeries = (samples, getValue) => {
  if (!samples.length) {
    return {
      start: null,
      end: null,
      delta: null,
      minimum: null,
      maximum: null,
      mean: null,
      p50: null,
      p95: null,
      p99: null,
      samples: [],
    };
  }
  const values = samples
    .map(getValue)
    .filter((v) => v !== null && v !== undefined);
  const sorted = [...values].sort((a, b) => a - b);
  const sum = values.reduce((a, b) => a + b, 0);
  return {
    start: values[0],
    end: values[values.length - 1],
    delta: values[values.length - 1] - values[0],
    minimum: sorted[0],
    maximum: sorted[sorted.length - 1],
    mean: values.length ? sum / values.length : null,
    p50: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    p99: percentile(sorted, 0.99),
    samples,
  };
};

module.exports = {
  nowNs,
  timed,
  unavailable,
  available,
  percentile,
  summarizeSeries,
};
