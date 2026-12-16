'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fixturesDir, createTempDir } = require('./helpers.js');

const CLI = path.join(__dirname, '..', '..', 'bin', 'cli.js');
const SUITE = path.join(fixturesDir, 'suites', 'load-one.js');
const NODE = `current=${process.execPath}`;

const outRoot = createTempDir();

const start = (args) => {
  const child = spawn(process.execPath, [CLI, ...args], { cwd: outRoot });
  const output = { stdout: '', stderr: '' };
  for (const name of Object.keys(output)) {
    child[name].setEncoding('utf8');
    child[name].on('data', (chunk) => {
      output[name] += chunk;
    });
  }
  const finished = once(child, 'close').then(([code]) => ({ code, ...output }));
  return { child, finished };
};

const run = (...args) => start(args).finished;

const options = (duration, resultDir) => [
  ...['--duration', duration, '--repetitions', '1', '--cooldown', '0'],
  ...['--warmup-strategy', 'fixed', '--warmup-min', '10ms'],
  ...['--warmup-max', '20ms', '--result-dir', resultDir],
];

const loadManifest = (resultDir) => {
  const file = path.join(outRoot, resultDir, 'manifest.json');
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
};

test('cli runs benchmark and renders report', async () => {
  // Suite follows a repeatable option, paths are relative to cwd
  const args = [...options('50ms', 'first'), '--node', NODE, SUITE];
  const result = await run('benchmark', ...args);
  assert.strictEqual(result.code, 0, result.stderr);
  assert.match(result.stdout, /Benchmark completed: 2\/2 completed/);
  assert.strictEqual(loadManifest('first').status, 'completed');

  const report = await run('report', 'first', '--output', 'report.html');
  assert.strictEqual(report.code, 0, report.stderr);
  assert.ok(fs.existsSync(path.join(outRoot, 'report.html')));
});

test('cli reports invalid usage', async () => {
  const unknownCommand = await run('test');
  assert.strictEqual(unknownCommand.code, 1);
  assert.match(unknownCommand.stderr, /Unknown command/);

  const unknownOption = await run('benchmark', '--fast', SUITE);
  assert.strictEqual(unknownOption.code, 1);
  assert.match(unknownOption.stderr, /Unknown option: --fast/);

  const noResultDir = await run('benchmark', '--resume', SUITE);
  assert.strictEqual(noResultDir.code, 1);
  assert.match(noResultDir.stderr, /resume requires resultDir/);
});

// There are no POSIX signals on Windows, child is terminated immediately
const skip = process.platform === 'win32';

test('cli saves results when interrupted', { skip }, async () => {
  const args = [...options('60s', 'interrupted'), SUITE];
  const { child, finished } = start(['benchmark', ...args]);
  const isRunning = () => {
    const runs = loadManifest('interrupted')?.runs || {};
    return Object.values(runs).some(({ status }) => status === 'running');
  };
  while (!isRunning() && child.exitCode === null) await sleep(20);
  child.kill('SIGINT');
  const { code, stderr } = await finished;
  assert.strictEqual(code, 130, stderr);
  const { status, runs } = loadManifest('interrupted');
  assert.strictEqual(status, 'interrupted');
  const statuses = Object.values(runs).map((item) => item.status);
  assert.deepStrictEqual(statuses, ['cancelled']);
});
