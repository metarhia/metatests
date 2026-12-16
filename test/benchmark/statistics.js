'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { computeStats } = require('../../lib/stats.js');
const {
  buildSummary,
  compareImplementations,
  summaryToCsv,
} = require('../../lib/statistics.js');

const makeAggregates = (count, mean) =>
  Array.from({ length: count }, (unused, i) => ({
    status: 'completed',
    throughputOpsPerSec: mean + ((i * 7919) % 21) - 10,
  }));

const makeRun = (overrides = {}) => ({
  id: 'run',
  status: 'completed',
  runtimeName: 'node',
  caseName: 'case',
  implementationName: 'impl',
  repetition: 1,
  measurement: { operations: 200, durationNs: 2e9 },
  ...overrides,
});

test('statistics use t critical value for n - 1 degrees of freedom', () => {
  assert.strictEqual(computeStats([1, 2]).criticalValue, 12.706);
  assert.strictEqual(computeStats([1, 2, 3]).criticalValue, 4.303);
  const large = Array.from({ length: 500 }, (unused, i) => i);
  assert.strictEqual(computeStats(large).criticalValue, 1.96);
});

test('statistics bootstrap interval narrows with sample size', () => {
  const width = (count) => {
    const { confidenceInterval95: ci } = compareImplementations(
      makeAggregates(count, 100),
      makeAggregates(count, 110),
    );
    assert.strictEqual(ci.status, 'ok');
    assert.ok(ci.low < 0.1 && ci.high > 0.1);
    return ci.high - ci.low;
  };
  const small = width(21);
  const large = width(2100);
  assert.ok(large < small / 5, `${large} is not much less than ${small}`);
});

test('statistics comparison handles missing and insufficient data', () => {
  const missing = compareImplementations(makeAggregates(3, 100), []);
  assert.strictEqual(missing.absoluteDifference, null);
  assert.strictEqual(missing.relativeDifference, null);
  assert.strictEqual(missing.ratio, null);
  const few = compareImplementations(
    makeAggregates(2, 100),
    makeAggregates(2, 100),
  );
  assert.strictEqual(few.confidenceStatus, 'insufficient');
  assert.strictEqual(few.confidenceInterval95.low, null);
});

test('statistics summary keeps names containing separators', () => {
  const runs = [
    makeRun({ caseName: 'a::b', implementationName: 'x' }),
    makeRun({ caseName: 'a::b', implementationName: 'y' }),
  ];
  const { groups, comparisons } = buildSummary(runs);
  assert.strictEqual(groups[0].caseName, 'a::b');
  assert.strictEqual(groups[0].implementationName, 'x');
  assert.strictEqual(comparisons.length, 1);
  assert.strictEqual(comparisons[0].baseline, 'x');
  assert.strictEqual(comparisons[0].candidate, 'y');
});

test('statistics CSV is plain text with escaped quotes', () => {
  const runs = [
    makeRun({ implementationName: 'say "hi", ok' }),
    makeRun({ status: 'failed', measurement: null }),
  ];
  assert.strictEqual(
    summaryToCsv(runs),
    '"version","name","configuration","rate","time"\n' +
      '"new","case.say ""hi"", ok","node",100,2\n',
  );
});
