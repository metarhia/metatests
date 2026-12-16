# metatests

[![ci status](https://github.com/metarhia/metatests/workflows/Testing%20CI/badge.svg)](https://github.com/metarhia/metatests/actions?query=workflow%3A%22Testing+CI%22+branch%3Amaster)
[![snyk](https://snyk.io/test/github/metarhia/metatests/badge.svg)](https://snyk.io/test/github/metarhia/metatests)
[![npm version](https://badge.fury.io/js/metatests.svg)](https://www.npmjs.com/package/metatests)
[![npm downloads/month](https://img.shields.io/npm/dm/metatests.svg)](https://www.npmjs.com/package/metatests)
[![npm downloads](https://img.shields.io/npm/dt/metatests.svg)](https://www.npmjs.com/package/metatests)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/metarhia/metatests/blob/master/LICENSE)

`metatests` is a complementary toolkit for the Metarhia stack. Unit tests use
Node.js built-ins (`node:test` and `node:assert`); this package adds declarative
case helpers and isolated cross-version benchmarks.

## Principles

- Use `node --test` as the test runner and `node:assert` / `node:assert/strict`
  for assertions.
- Unit tests run as ordinary Node.js processes — no custom sandboxes, module
  mocks, or timer shims from this package. Use the usual Node.js approach
  (`node:test` mocks/timers when needed).
- `metatests` does not replace the Node.js test runner or assert library.
- Optional helpers cover declarative pure-function tables and benchmarking.

## Unit tests

```javascript
const { test } = require('node:test');
const assert = require('node:assert/strict');

test('math', () => {
  assert.equal(2 + 2, 4);
});
```

```bash
node --test
```

## Declarative cases

Assert-style helper for pure functions: call it at module top level (like
`node:assert`), not inside a `test()` callback. It runs immediately and throws
on mismatch.

```javascript
const metatests = require('metatests');
const { duration } = require('metautil');

metatests.case(
  'Test metautil.duration',
  { duration },
  {
    duration: [
      ['1d', 86400000],
      ['10h', 36000000],
      ['7m', 420000],
      ['13s', 13000],
      ['2d 43s', 172843000],
    ],
  },
);
```

## Benchmarks

Each plan entry runs in its own child process
(`Node × case × implementation × repetition`) so implementations do not share
module cache, heap, or V8 optimization state. The parent never loads
implementation modules.

```bash
metatests benchmark ./suite.js \
  --node node-22=/opt/node-v22/bin/node \
  --node node-24=/opt/node-v24/bin/node \
  --duration 2m \
  --repetitions 3 \
  --report

metatests report .benchmarks/<result-dir>
```

Recommended matrix (as of August 2026): Node.js 22, 24, and 26. Pass explicit
executables for historical versions.

### Suite and implementation

Suite (paths only — no imports of implementations):

```js
'use strict';

module.exports = {
  name: 'queue',
  cases: {
    roundTrip: {
      implementations: {
        array: './implementations/array.js',
        circular: './implementations/circular.js',
      },
    },
  },
};
```

Implementation (only `run` is required):

```js
'use strict';

module.exports = {
  setup: async (context) => ({ queue: [] }),
  run: (state) => {
    state.queue.push(1);
    return state.queue.shift();
  },
  validate: async (result) => Number.isInteger(result),
  teardown: async (state) => {
    state.queue.length = 0;
  },
};
```

Custom metrics via `context.metrics.increment` / `add` / `observe` / `set`.

### Configuration

JSON config (CLI flags override file values). Durations accept `500ms`, `10s`,
`2m`, or integer milliseconds. Paths in a config file are relative to that
file, paths in CLI flags are relative to the current directory:

```json
{
  "duration": "2m",
  "repetitions": 3,
  "sampleInterval": "1s",
  "cooldown": "3s",
  "order": "round-robin",
  "seed": 1,
  "warmup": {
    "strategy": "stable",
    "minDuration": "10s",
    "maxDuration": "30s",
    "windowDuration": "1s",
    "stableWindows": 5,
    "maxVariation": 0.03,
    "maxSlope": 0.01
  },
  "nodes": [{ "name": "node-24", "executable": "/opt/node-v24/bin/node" }],
  "metrics": { "profile": "runtime" },
  "output": ".benchmarks"
}
```

| Option              | Meaning                                   |
| ------------------- | ----------------------------------------- |
| `--config`          | JSON config file                          |
| `--node`            | `name=path` runtime (repeatable)          |
| `--duration`        | Measurement duration                      |
| `--warmup-min/max`  | Warm-up bounds                            |
| `--warmup-strategy` | `fixed` or `stable`                       |
| `--repetitions`     | Independent process samples               |
| `--order`           | `grouped`, `round-robin`, or `randomized` |
| `--mode`            | `throughput` or `latency`                 |
| `--concurrency`     | Async concurrency                         |
| `--metrics-profile` | `minimal`, `runtime`, or `diagnostic`     |
| `--report`          | Write `report.html`                       |
| `--result-dir`      | Exact directory for results               |
| `--resume`          | Resume `--result-dir` with saved settings |
| `--compare-with`    | Previous results, implies `--report`      |

Worker flow: setup → validate → warm-up → measure → teardown. `run` is called
twice before warm-up: to detect async operations and to get a result for
`validate`. Warm-up is excluded from totals. Default measurement duration is 120s when unset.
Workers never run in parallel; cooldown applies between entries.

Results under `.benchmarks/<timestamp>/`: `manifest.json`, `summary.json`,
`results.csv`, `runs/`, `logs/`, optional `report.html`. Interrupt with
`SIGINT` and resume with `--resume --result-dir …`: completed entries are
skipped, the rest run with the settings saved in `manifest.json`. A directory
with existing results is never overwritten by a new run.

Metric profiles: `minimal` (time/ops/CPU/RSS), `runtime` (+ heap/GC/event
loop), `diagnostic` (+ every GC event). Event loop delay is not available for
synchronous `run`, because it blocks the event loop.

In `latency` mode every operation is timed separately and percentiles are
calculated from a uniform sample of up to 10000 operations. The timer itself
takes tens of nanoseconds, so use `throughput` mode for very fast operations.

Confidence intervals use bootstrap over process-level repetitions. With fewer
than three repetitions, confidence is `insufficient`. Do not combine different
Node versions or machines in one comparison.

### Programmatic API

```js
const metatests = require('metatests');

const result = await metatests.benchmark({
  suitePath: './suite.js',
  args: {
    duration: '500ms',
    repetitions: 1,
    node: [`current=${process.execPath}`],
  },
  report: false, // report.html is written by default
});

await metatests.renderReport(result.store.root);
```

## Contributors

See [AUTHORS](AUTHORS) for the list of contributors.

## License

[MIT](LICENSE) © [Metarhia contributors](AUTHORS)
