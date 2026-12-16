'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { benchmark, renderReport } = require('../../metatests.js');
const { fixturesDir, createTempDir } = require('./helpers.js');

const outRoot = createTempDir();
const suitePath = path.join(fixturesDir, 'suites', 'cpu.js');

const runSuite = (name, options = {}) =>
  benchmark({
    config: {
      duration: 50,
      repetitions: 1,
      cooldown: 0,
      warmup: { strategy: 'fixed', minDuration: 10, maxDuration: 20 },
      metrics: { profile: 'minimal' },
      resultDir: path.join(outRoot, name),
    },
    suitePath,
    ...options,
  });

const comparisonRows = (html) => {
  const tags = html.match(/<tr class="comparison"[^>]*>/g) || [];
  return tags.map((tag) => ({
    baseline: /data-baseline="([^"]*)"/.exec(tag)[1],
    isDefault: tag.includes('data-default="true"'),
    hidden: tag.includes('display:none'),
  }));
};

// Minimal DOM for the report script: filter selects and comparison rows
const applyFilter = (html, filters) => {
  const script = /<script>([\s\S]*)<\/script>/.exec(html)[1];
  const listeners = [];
  const rows = comparisonRows(html).map(({ baseline, isDefault }) => ({
    dataset: { baseline, default: String(isDefault) },
    getAttribute: () => null,
    style: { display: '' },
  }));
  const document = {
    getElementById: (id) => ({
      value: filters[id] || '',
      addEventListener: (name, listener) => listeners.push(listener),
    }),
    querySelectorAll: () => rows,
  };
  vm.runInNewContext(script, { document });
  listeners[0]();
  const visible = rows.filter((row) => row.style.display === '');
  return visible.map((row) => row.dataset.baseline);
};

test('report compares with previous results', async () => {
  const previous = await runSuite('previous', { report: false });
  const current = await runSuite('current', { previous: previous.store.root });
  const html = fs.readFileSync(current.reportPath, 'utf8');
  assert.match(html, /Historical comparison/);
  assert.match(html, /Previous ops\/s/);
  const versions = `${process.version} → ${process.version}`;
  assert.strictEqual(html.split(versions).length - 1, 2);

  const { reportPath } = await renderReport(current.store.root);
  const plain = fs.readFileSync(reportPath, 'utf8');
  assert.doesNotMatch(plain, /Historical comparison/);

  await assert.rejects(
    runSuite('broken', { previous: path.join(outRoot, 'missing') }),
    /Result directory not found/,
  );
  assert.ok(!fs.existsSync(path.join(outRoot, 'broken')));
});

test('report allows to select baseline', async () => {
  const { reportPath } = await runSuite('baseline');
  const html = fs.readFileSync(reportPath, 'utf8');
  assert.deepStrictEqual(comparisonRows(html), [
    { baseline: 'alloc-heavy', isDefault: true, hidden: false },
    { baseline: 'cpu-sync', isDefault: false, hidden: true },
  ]);
  assert.deepStrictEqual(applyFilter(html, {}), ['alloc-heavy']);
  const selected = applyFilter(html, { 'filter-baseline': 'cpu-sync' });
  assert.deepStrictEqual(selected, ['cpu-sync']);
});
