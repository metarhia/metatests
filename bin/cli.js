#!/usr/bin/env node
'use strict';

const path = require('node:path');
const { spinalToCamel } = require('metautil');

const { loadBenchmarkConfig, ConfigError } = require('../lib/config.js');
const { loadSuite } = require('../lib/contract.js');
const { runBenchmark, renderReport } = require('../lib/benchmark.js');

const COMMANDS = new Set(['benchmark', 'report', 'help']);

const usage = (command) => {
  const bin = path.basename(process.argv[1] || 'metatests');
  const sections = {
    benchmark: `${bin} benchmark [options] <suite>

Options:
  -c, --config <file>              JSON config file
  --node <name=path>               Runtime (repeatable)
  --duration <dur>                 Measurement duration (e.g. 500ms, 2m)
  --warmup-min <dur>               Min warm-up
  --warmup-max <dur>               Max warm-up
  --warmup-strategy <fixed|stable>
  --repetitions <n>                Process repetitions
  --sample-interval <dur>          Metric sample interval
  --cooldown <dur>                 Cooldown between workers
  --order <grouped|round-robin|randomized>
  --seed <n>                       Randomized order seed
  --mode <throughput|latency>
  --concurrency <n>
  --timeout <dur>
  --output <dir>
  --metrics-profile <minimal|runtime|diagnostic>
  --report                         Write report.html
  --resume                         Resume from --result-dir
  --result-dir <dir>
  --compare-with <dir>
  -h, --help                       Show help`,

    report: `${bin} report [options] <result-directory>

Options:
  --output <file>       Optional HTML output path
  --compare-with <dir>  Previous result directory
  -h, --help            Show help`,
  };

  if (command && sections[command]) {
    console.log(sections[command]);
    return;
  }
  console.log(`Usage:
  ${bin} <command> [options]

Commands:
  benchmark <suite>         Isolated cross-version benchmarks
  report <result-directory> Render HTML report

Use node:test / node:assert for unit tests.
Use "${bin} help <command>" for command options.`);
};

const parseArgv = (argv, schema) => {
  const values = {};
  const positionals = [];
  const aliases = schema.aliases || {};
  const options = schema.options || {};
  const defaults = schema.defaults || {};

  for (const [key, def] of Object.entries(defaults)) {
    values[key] = def;
  }

  const resolveKey = (raw) => {
    const name = aliases[raw] || raw;
    return spinalToCamel(name);
  };

  let i = 0;
  while (i < argv.length) {
    const token = argv[i];
    if (token === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      let raw = eq === -1 ? token.slice(2) : token.slice(2, eq);
      const inline = eq === -1 ? undefined : token.slice(eq + 1);
      let negated = false;
      if (
        raw.startsWith('no-') &&
        options[spinalToCamel(raw.slice(3))]?.type === 'boolean'
      ) {
        negated = true;
        raw = raw.slice(3);
      }
      const key = resolveKey(raw);
      const opt = options[key];
      if (!opt) {
        console.error(`Unknown option: --${raw}`);
        usage(schema.command);
        process.exit(1);
      }
      if (opt.type === 'boolean') {
        let boolVal = true;
        if (negated) boolVal = false;
        else if (inline !== undefined) boolVal = inline !== 'false';
        values[key] = boolVal;
        i += 1;
        continue;
      }
      const collected = [];
      if (inline !== undefined) {
        collected.push(inline);
      } else {
        i += 1;
        while (i < argv.length && !argv[i].startsWith('-')) {
          collected.push(argv[i]);
          i += 1;
          if (!opt.multiple) break;
        }
        if (collected.length === 0) {
          console.error(`Option --${raw} requires a value`);
          process.exit(1);
        }
      }
      const cast = (v) => (opt.type === 'number' ? Number(v) : v);
      if (opt.multiple) {
        const prev = values[key] || [];
        values[key] = [...prev, ...collected.map(cast)];
      } else {
        values[key] = cast(collected[0]);
        if (collected.length > 1) {
          positionals.push(...collected.slice(1));
        }
      }
      if (inline !== undefined) i += 1;
      continue;
    }
    if (token.startsWith('-') && token.length > 1 && !token.startsWith('--')) {
      const chars = token.slice(1).split('');
      for (let c = 0; c < chars.length; c++) {
        const raw = chars[c];
        const key = resolveKey(raw);
        const opt = options[key];
        if (!opt) {
          console.error(`Unknown option: -${raw}`);
          usage(schema.command);
          process.exit(1);
        }
        if (opt.type === 'boolean') {
          values[key] = true;
          continue;
        }
        let value;
        if (c < chars.length - 1) {
          value = chars.slice(c + 1).join('');
          c = chars.length;
        } else {
          i += 1;
          if (i >= argv.length || argv[i].startsWith('-')) {
            console.error(`Option -${raw} requires a value`);
            process.exit(1);
          }
          value = argv[i];
        }
        values[key] = opt.type === 'number' ? Number(value) : value;
      }
      i += 1;
      continue;
    }
    positionals.push(token);
    i += 1;
  }

  return { ...values, _: positionals };
};

const benchmarkOptions = {
  command: 'benchmark',
  aliases: { c: 'config', h: 'help' },
  defaults: { report: false, resume: false },
  options: {
    config: { type: 'string' },
    node: { type: 'string', multiple: true },
    duration: { type: 'string' },
    warmupMin: { type: 'string' },
    warmupMax: { type: 'string' },
    warmupStrategy: { type: 'string' },
    repetitions: { type: 'number' },
    sampleInterval: { type: 'string' },
    cooldown: { type: 'string' },
    order: { type: 'string' },
    seed: { type: 'number' },
    mode: { type: 'string' },
    concurrency: { type: 'number' },
    timeout: { type: 'string' },
    output: { type: 'string' },
    metricsProfile: { type: 'string' },
    report: { type: 'boolean' },
    resume: { type: 'boolean' },
    resultDir: { type: 'string' },
    compareWith: { type: 'string' },
    help: { type: 'boolean' },
  },
};

const reportOptions = {
  command: 'report',
  aliases: { h: 'help' },
  options: {
    output: { type: 'string' },
    compareWith: { type: 'string' },
    help: { type: 'boolean' },
  },
};

const runBenchmarkCommand = async (args) => {
  try {
    const suitePath = path.resolve(args.suite);
    const config = loadBenchmarkConfig({
      config: args.config,
      args,
      baseDir: args.config
        ? path.dirname(path.resolve(args.config))
        : path.dirname(suitePath),
    });
    const suite = loadSuite(suitePath);
    console.log(
      `Running isolated benchmark suite "${suite.name}" ` +
        `(${config.nodes.length} runtime(s), ` +
        `${config.repetitions} repetition(s), ` +
        `duration ${config.duration}ms, order ${config.order})`,
    );
    const result = await runBenchmark({
      config,
      suite,
      report: Boolean(args.report),
      previous: args.compareWith || null,
    });
    console.log(
      `Benchmark ${result.status}: ` +
        `${result.stats.completed}/${result.stats.planned} completed, ` +
        `${result.stats.failed} failed, ` +
        `max concurrent workers=${result.stats.maxActiveWorkers}`,
    );
    console.log(`Results: ${result.store.root}`);
    if (result.reportPath) console.log(`Report: ${result.reportPath}`);
    process.exitCode = result.exitCode;
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error('Configuration error:', err.message);
    } else {
      console.error(err);
    }
    process.exitCode = 1;
  }
};

const runReportCommand = async (args) => {
  try {
    const resultDir = path.resolve(args.resultDirectory);
    const result = await renderReport(resultDir, {
      previous: args.compareWith || null,
      output: args.output ? path.resolve(args.output) : undefined,
    });
    console.log(`Report written to ${result.reportPath}`);
  } catch (err) {
    console.error(err.message || err);
    process.exitCode = 1;
  }
};

const main = () => {
  const argv = process.argv.slice(2);
  const first = argv[0];

  if (!first || first === 'help' || first === '--help' || first === '-h') {
    usage(argv[1]);
    return;
  }

  if (!COMMANDS.has(first)) {
    console.error(
      `Unknown command "${first}". Unit tests should use node --test.\n`,
    );
    usage();
    process.exit(1);
  }

  const command = first;
  const rest = argv.slice(1);
  if (command === 'benchmark') {
    const args = parseArgv(rest, benchmarkOptions);
    if (args.help) {
      usage('benchmark');
      return;
    }
    args.suite = args._[0];
    if (!args.suite) {
      console.error('Missing suite argument\n');
      usage('benchmark');
      process.exit(1);
    }
    runBenchmarkCommand(args);
    return;
  }
  if (command === 'report') {
    const args = parseArgv(rest, reportOptions);
    if (args.help) {
      usage('report');
      return;
    }
    args.resultDirectory = args._[0];
    if (!args.resultDirectory) {
      console.error('Missing result-directory argument\n');
      usage('report');
      process.exit(1);
    }
    runReportCommand(args);
  }
};

main();
