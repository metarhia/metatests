'use strict';

/* eslint-disable max-len */

const fs = require('node:fs');
const {
  openExistingStore,
  loadManifest,
  loadAllRuns,
} = require('./storage.js');
const {
  buildSummary,
  compareImplementations,
  compareWithBaseline,
  groupRuns,
  groupsByCase,
} = require('./statistics.js');

const esc = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const fmt = (value, digits = 2) => {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return 'n/a';
  }
  if (typeof value !== 'number') return esc(value);
  if (!Number.isFinite(value)) return 'n/a';
  return value.toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: digits,
    useGrouping: true,
  });
};

const tdNum = (content) => `<td class="num">${content}</td>`;
const thNum = (label) => `<th class="num">${label}</th>`;

const svgLineChart = (seriesList, options = {}) => {
  const width = options.width || 640;
  const height = options.height || 220;
  const pad = 36;
  const allY = seriesList.flatMap((s) => s.points.map((p) => p.y));
  const allX = seriesList.flatMap((s) => s.points.map((p) => p.x));
  if (!allY.length) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      <text x="20" y="30" fill="#666">No data / metric unavailable</text>
    </svg>`;
  }
  const minX = Math.min(...allX);
  const maxX = Math.max(...allX);
  const minY = Math.min(...allY);
  const maxY = Math.max(...allY);
  const dx = maxX - minX || 1;
  const dy = maxY - minY || 1;
  const mapX = (x) => pad + ((x - minX) / dx) * (width - pad * 2);
  const mapY = (y) => height - pad - ((y - minY) / dy) * (height - pad * 2);
  const palette = ['#0b6e4f', '#c44', '#2471a3', '#e67e22', '#8e44ad'];

  const paths = seriesList
    .map((series, idx) => {
      if (!series.points.length) return '';
      const d = series.points
        .map((p, i) => `${i === 0 ? 'M' : 'L'}${mapX(p.x)},${mapY(p.y)}`)
        .join(' ');
      const dots = series.points
        .map(
          (p) =>
            `<circle cx="${mapX(p.x)}" cy="${mapY(p.y)}" r="2.5" fill="${palette[idx % palette.length]}">` +
            `<title>${esc(series.label)}: x=${fmt(p.x)} y=${fmt(p.y)} ${esc(options.unit || '')}</title></circle>`,
        )
        .join('');
      return `<path d="${d}" fill="none" stroke="${palette[idx % palette.length]}" stroke-width="2"/>${dots}`;
    })
    .join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" height="${height}">
    <rect x="0" y="0" width="${width}" height="${height}" fill="#fafafa" stroke="#ddd"/>
    <text x="${pad}" y="16" font-size="12" fill="#333">${esc(options.title || '')} (${esc(options.unit || '')})</text>
    <text x="${pad}" y="${height - 8}" font-size="10" fill="#666">${fmt(minX)} – ${fmt(maxX)}</text>
    <text x="4" y="${pad}" font-size="10" fill="#666">${fmt(maxY)}</text>
    <text x="4" y="${height - pad}" font-size="10" fill="#666">${fmt(minY)}</text>
    ${paths}
  </svg>`;
};

const barChart = (items, options = {}) => {
  const width = options.width || 640;
  const barH = 22;
  const pad = 140;
  if (!items.length) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="80">
      <text x="20" y="30" fill="#666">No data / metric unavailable</text>
    </svg>`;
  }
  const height = Math.max(80, items.length * (barH + 8) + 40);
  const max = Math.max(...items.map((i) => i.value), 1);
  const bars = items
    .map((item, idx) => {
      const y = 30 + idx * (barH + 8);
      const w = ((item.value || 0) / max) * (width - pad - 40);
      return `<text x="8" y="${y + 15}" font-size="11">${esc(item.label)}</text>
        <rect x="${pad}" y="${y}" width="${w}" height="${barH}" fill="#0b6e4f">
          <title>${esc(item.label)}: ${fmt(item.value)} ${esc(options.unit || '')}</title>
        </rect>
        <text x="${pad + w + 6}" y="${y + 15}" font-size="11">${fmt(item.value)}</text>`;
    })
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" height="${height}">
    <rect width="${width}" height="${height}" fill="#fafafa" stroke="#ddd"/>
    <text x="8" y="18" font-size="12">${esc(options.title || '')} (${esc(options.unit || '')})</text>
    ${bars}
  </svg>`;
};

const collectFilters = (runs) => {
  const cases = new Set();
  const implementations = new Set();
  const runtimes = new Set();
  const repetitions = new Set();
  for (const run of runs) {
    cases.add(run.caseName);
    implementations.add(run.implementationName);
    runtimes.add(run.runtimeName);
    repetitions.add(String(run.repetition));
  }
  return {
    cases: [...cases].sort(),
    implementations: [...implementations].sort(),
    runtimes: [...runtimes].sort(),
    repetitions: [...repetitions].sort(),
  };
};

const highlightClass = (run, group) => {
  const classes = [];
  if (run.status !== 'completed') classes.push('failed');
  if (run.warmup && run.warmup.reason === 'maximum-duration') {
    classes.push('unstable-warmup');
  }
  const cv = group?.aggregate?.throughput?.coefficientOfVariation;
  if (cv !== null && cv !== undefined && cv > 0.1) {
    classes.push('high-variance');
  }
  const rssDelta = run.metrics?.collectors?.memory?.rssBytes?.delta;
  if (
    rssDelta &&
    rssDelta > 0 &&
    run.metrics.collectors.memory.rssBytes.start
  ) {
    const growth =
      rssDelta / Math.max(run.metrics.collectors.memory.rssBytes.start, 1);
    if (growth > 0.2) classes.push('memory-growth');
  }
  return classes.join(' ');
};

const percent = (ratio) =>
  ratio === null || ratio === undefined ? 'n/a' : `${fmt(ratio * 100)}%`;

const comparisonKey = (c) =>
  JSON.stringify([c.runtimeName, c.caseName, c.baseline, c.candidate]);

const comparisonCells = (comparison) => {
  const { low, high } = comparison.confidenceInterval95;
  return `${tdNum(percent(comparison.relativeDifference))}
        ${tdNum(fmt(comparison.ratio, 3))}
        <td>${esc(comparison.confidenceStatus)}</td>
        ${tdNum(percent(low))}
        ${tdNum(percent(high))}`;
};

const loadPrevious = (resultDir) => {
  const store = openExistingStore(resultDir);
  const manifest = loadManifest(store);
  if (!manifest) throw new Error(`manifest.json missing in ${store.root}`);
  return { root: store.root, manifest, runs: loadAllRuns(store) };
};

const nodeVersion = (manifest, runtimeName) =>
  manifest.probedNodes?.find((n) => n.name === runtimeName)?.detected?.version;

// Compare every group with the same group of the previous result directory
const compareWithPrevious = (groups, manifest, previous) => {
  const previousGroups = new Map(
    groupRuns(previous.runs).map((group) => [group.key, group]),
  );
  const comparisons = [];
  for (const group of groups) {
    const before = previousGroups.get(group.key);
    if (!before) continue;
    const { runtimeName, caseName, implementationName } = group;
    comparisons.push({
      runtimeName,
      caseName,
      implementationName,
      previousNodeVersion: nodeVersion(previous.manifest, runtimeName),
      nodeVersion: nodeVersion(manifest, runtimeName),
      previousMean: before.aggregate.throughput.mean,
      mean: group.aggregate.throughput.mean,
      comparison: compareImplementations(
        before.aggregate.runs,
        group.aggregate.runs,
        { seed: manifest.config?.seed },
      ),
    });
  }
  return comparisons;
};

const previousHtml = (groups, manifest, previous) => {
  const rows = compareWithPrevious(groups, manifest, previous)
    .map(
      (
        c,
      ) => `<tr data-case="${esc(c.caseName)}" data-impl="${esc(c.implementationName)}" data-runtime="${esc(c.runtimeName)}">
        <td>${esc(c.caseName)}</td>
        <td>${esc(c.implementationName)}</td>
        <td>${esc(c.runtimeName)}</td>
        <td>${esc(c.previousNodeVersion)} → ${esc(c.nodeVersion)}</td>
        ${tdNum(fmt(c.previousMean))}
        ${tdNum(fmt(c.mean))}
        ${comparisonCells(c.comparison)}
      </tr>`,
    )
    .join('');
  return `<section>
    <h2>Historical comparison</h2>
    <p class="muted">Compared against ${esc(previous.root)} started ${esc(previous.manifest.startedAt)}</p>
    <table>
      <thead><tr>
        <th>Case</th><th>Impl</th><th>Runtime</th><th>Node.js</th>
        ${thNum('Previous ops/s')}${thNum('Current ops/s')}
        ${thNum('Relative diff')}${thNum('Ratio')}<th>Confidence</th>
        ${thNum('95% CI low')}${thNum('95% CI high')}
      </tr></thead>
      <tbody>${rows || '<tr><td colspan="11">No matching runs</td></tr>'}</tbody>
    </table>
  </section>`;
};

const buildHtml = ({ manifest, summary, runs, previous = null }) => {
  const filters = collectFilters(runs);
  const throughputBars = summary.groups.map((g) => ({
    label: `${g.runtimeName}/${g.caseName}/${g.implementationName}`,
    value: g.aggregate.throughput.mean || 0,
  }));

  // Rows for every possible baseline, the filter selects which are visible
  const defaultBaselines = new Set(
    summary.comparisons.map((c) => comparisonKey(c)),
  );
  const { seed } = manifest.config || {};
  const comparisonRows = [...groupsByCase(summary.groups)]
    .flatMap((caseGroups) =>
      caseGroups.flatMap((baseline) =>
        compareWithBaseline(baseline, caseGroups, seed),
      ),
    )
    .map((c) => {
      const isDefault = defaultBaselines.has(comparisonKey(c));
      return `<tr class="comparison" data-case="${esc(c.caseName)}" data-impl="${esc(c.candidate)}" data-runtime="${esc(c.runtimeName)}"
        data-baseline="${esc(c.baseline)}" data-default="${isDefault}"${isDefault ? '' : ' style="display:none"'}>
        <td>${esc(c.runtimeName)}</td>
        <td>${esc(c.caseName)}</td>
        <td>${esc(c.baseline)}</td>
        <td>${esc(c.candidate)}</td>
        ${comparisonCells(c.comparison)}
      </tr>`;
    })
    .join('');

  const summaryRows = summary.groups
    .map((g) => {
      const t = g.aggregate.throughput;
      const n = g.aggregate.sampleCount;
      const cv =
        n < 2 ||
        t.coefficientOfVariation === null ||
        t.coefficientOfVariation === undefined
          ? 'n/a'
          : fmt(t.coefficientOfVariation, 4);
      const rme =
        n < 2 ||
        t.relativeMarginOfError === null ||
        t.relativeMarginOfError === undefined
          ? 'n/a'
          : `${fmt(t.relativeMarginOfError)}%`;
      return `<tr class="${esc(highlightClass({ status: 'completed', warmup: g.aggregate.runs[0]?.warmup, metrics: g.aggregate.runs[0]?.metrics }, g))}"
        data-case="${esc(g.caseName)}" data-impl="${esc(g.implementationName)}" data-runtime="${esc(g.runtimeName)}">
        <td>${esc(g.caseName)}</td>
        <td>${esc(g.implementationName)}</td>
        <td>${esc(g.runtimeName)}</td>
        ${tdNum(n)}
        ${tdNum(fmt(t.mean))}
        ${tdNum(fmt(t.median))}
        ${tdNum(fmt(t.minimum))}
        ${tdNum(fmt(t.maximum))}
        ${tdNum(cv)}
        ${tdNum(rme)}
      </tr>`;
    })
    .join('');

  const runRows = runs
    .map((run) => {
      const group = summary.groups.find(
        (g) =>
          g.runtimeName === run.runtimeName &&
          g.caseName === run.caseName &&
          g.implementationName === run.implementationName,
      );
      return `<tr class="${esc(highlightClass(run, group))}"
        data-case="${esc(run.caseName)}" data-impl="${esc(run.implementationName)}"
        data-runtime="${esc(run.runtimeName)}" data-rep="${esc(run.repetition)}">
        <td>${esc(run.id)}</td>
        <td>${esc(run.status)}</td>
        <td>${esc(run.caseName)}</td>
        <td>${esc(run.implementationName)}</td>
        <td>${esc(run.runtimeName)}</td>
        ${tdNum(esc(run.repetition))}
        ${tdNum(run.measurement ? fmt(run.measurement.throughputOpsPerSec) : 'n/a')}
        ${tdNum(run.measurement ? fmt(run.measurement.operations, 0) : 'n/a')}
        <td>${run.warmup ? esc(run.warmup.reason) : 'n/a'}</td>
        <td>${(run.warnings || []).map((w) => esc(w.code)).join(', ') || '—'}</td>
        <td>${(run.errors || []).map((e) => esc(e.code || e.message)).join(', ') || '—'}</td>
      </tr>`;
    })
    .join('');

  const warmupCharts = runs
    .filter((r) => r.warmup?.windows?.length)
    .slice(0, 12)
    .map((run) => {
      const points = run.warmup.windows.map((w) => ({
        x: w.elapsedNs / 1e9,
        y: w.throughputOpsPerSec,
      }));
      return `<section class="chart" data-case="${esc(run.caseName)}" data-impl="${esc(run.implementationName)}" data-runtime="${esc(run.runtimeName)}" data-rep="${esc(run.repetition)}">
        <h4>Warm-up: ${esc(run.id)} (${esc(run.warmup.reason)})</h4>
        ${svgLineChart([{ label: run.id, points }], { title: 'Warm-up throughput', unit: 'ops/s' })}
      </section>`;
    })
    .join('');

  const measureCharts = runs
    .filter((r) => r.measurement?.windows?.length)
    .slice(0, 12)
    .map((run) => {
      const points = run.measurement.windows.map((w) => ({
        x: w.elapsedNs / 1e9,
        y: w.throughputOpsPerSec,
      }));
      return `<section class="chart" data-case="${esc(run.caseName)}" data-impl="${esc(run.implementationName)}" data-runtime="${esc(run.runtimeName)}" data-rep="${esc(run.repetition)}">
        <h4>Measurement: ${esc(run.id)}</h4>
        ${svgLineChart([{ label: run.id, points }], { title: 'Measurement throughput', unit: 'ops/s' })}
      </section>`;
    })
    .join('');

  const resourceRows = runs
    .map((run) => {
      const cpu = run.metrics?.collectors?.cpu;
      const mem = run.metrics?.collectors?.memory;
      const res = run.metrics?.collectors?.resource;
      const gc = run.metrics?.collectors?.gc;
      const el = run.metrics?.collectors?.eventLoop;
      return `<tr data-case="${esc(run.caseName)}" data-impl="${esc(run.implementationName)}" data-runtime="${esc(run.runtimeName)}" data-rep="${esc(run.repetition)}">
        <td>${esc(run.id)}</td>
        ${tdNum(cpu?.available ? fmt(cpu.userCpuTimeUs) : 'unavailable')}
        ${tdNum(cpu?.available ? fmt(cpu.systemCpuTimeUs) : 'unavailable')}
        ${tdNum(cpu?.available ? fmt(cpu.processCpuUtilizationRatio, 4) : 'unavailable')}
        ${tdNum(mem?.maximumRssBytes !== null && mem?.maximumRssBytes !== undefined ? fmt(mem.maximumRssBytes, 0) : 'unavailable')}
        ${tdNum(mem?.heapUsedBytes?.maximum !== null && mem?.heapUsedBytes?.maximum !== undefined ? fmt(mem.heapUsedBytes.maximum, 0) : 'unavailable')}
        ${tdNum(gc?.available ? fmt(gc.totalGcCount, 0) : 'unavailable')}
        ${tdNum(gc?.available ? fmt(gc.totalGcDurationMs) : 'unavailable')}
        ${tdNum(el?.eventLoopUtilization?.available ? fmt(el.eventLoopUtilization.utilizationRatio, 4) : 'unavailable')}
        ${tdNum(el?.eventLoopDelay?.available ? fmt(el.eventLoopDelay.p99Ns, 0) : 'unavailable')}
        ${tdNum(res?.filesystem?.fsReadCount ?? 'unavailable')}
        ${tdNum(res?.filesystem?.fsWriteCount ?? 'unavailable')}
        ${tdNum(fmt(run.metrics?.totalCollectorOverheadNs, 0))}
      </tr>`;
    })
    .join('');

  const customRows = runs
    .map((run) => {
      const custom = run.customMetrics || run.metrics?.custom;
      if (!custom) return '';
      const parts = [];
      for (const [name, c] of Object.entries(custom.counters || {})) {
        parts.push(`${name}=${c.value}`);
      }
      for (const [name, g] of Object.entries(custom.gauges || {})) {
        parts.push(`${name}=${g.value}`);
      }
      for (const [name, h] of Object.entries(custom.histograms || {})) {
        parts.push(
          `${name}{n=${h.count},mean=${fmt(h.mean)},p95=${fmt(h.p95)}}`,
        );
      }
      if (!parts.length) return '';
      return `<tr data-case="${esc(run.caseName)}" data-impl="${esc(run.implementationName)}" data-runtime="${esc(run.runtimeName)}">
        <td>${esc(run.id)}</td><td>${esc(parts.join('; '))}</td>
      </tr>`;
    })
    .join('');

  const env = manifest.environment || {};
  const nodes = (manifest.probedNodes || [])
    .map(
      (n) =>
        `<tr><td>${esc(n.name)}</td><td>${esc(n.requestedExecutable)}</td><td>${esc(n.detected?.version)}</td><td>${esc(n.detected?.versions?.v8)}</td><td>${esc(n.detected?.versions?.uv)}</td><td>${esc(n.detected?.platform)}/${esc(n.detected?.arch)}</td></tr>`,
    )
    .join('');

  const previousSection = previous
    ? previousHtml(summary.groups, manifest, previous)
    : '';

  const filterOptions = (values) =>
    values.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>metatests benchmark report — ${esc(manifest.suite?.name)}</title>
<style>
  :root { --bg:#fff; --fg:#1a1a1a; --muted:#666; --line:#e5e5e5; --fail:#fdecea; --warn:#fff4e5; --var:#f3e8ff; --mem:#e8f4ff; }
  body { font: 14px/1.45 system-ui, sans-serif; margin: 0; color: var(--fg); background: var(--bg); }
  header { padding: 20px 24px; border-bottom: 1px solid var(--line); }
  main { padding: 16px 24px 48px; }
  h1 { margin: 0 0 6px; font-size: 22px; }
  h2 { margin-top: 28px; border-bottom: 1px solid var(--line); padding-bottom: 6px; }
  .muted { color: var(--muted); }
  .filters { display: flex; flex-wrap: wrap; gap: 10px; margin: 12px 0 20px; }
  .filters label { font-size: 12px; color: var(--muted); display: flex; flex-direction: column; gap: 4px; }
  table { border-collapse: collapse; width: 100%; margin: 12px 0; font-size: 12px; }
  th, td { border: 1px solid var(--line); padding: 6px 8px; text-align: left; vertical-align: top; }
  th { background: #f6f6f6; position: sticky; top: 0; }
  th.num, td.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  tr.failed { background: var(--fail); }
  tr.unstable-warmup { background: var(--warn); }
  tr.high-variance { background: var(--var); }
  tr.memory-growth { background: var(--mem); }
  .legend span { display: inline-block; padding: 2px 8px; margin-right: 8px; border-radius: 3px; font-size: 12px; }
  .chart { margin: 12px 0 20px; }
  .grid { display: grid; gap: 16px; }
  @media (min-width: 960px) { .grid.two { grid-template-columns: 1fr 1fr; } }
</style>
</head>
<body>
<header>
  <h1>Benchmark report: ${esc(manifest.suite?.name)}</h1>
  <p class="muted">schema ${esc(manifest.schemaVersion)} · status ${esc(manifest.status)} · started ${esc(manifest.startedAt)} · completed ${esc(manifest.completedAt || '—')}</p>
  <p class="legend">
    <span class="failed" style="background:var(--fail)">failed</span>
    <span style="background:var(--warn)">unstable warm-up</span>
    <span style="background:var(--var)">high variance</span>
    <span style="background:var(--mem)">memory growth</span>
  </p>
</header>
<main>
  <section class="filters" id="filters">
    <label>Case<select id="filter-case"><option value="">all</option>${filterOptions(filters.cases)}</select></label>
    <label>Implementation<select id="filter-impl"><option value="">all</option>${filterOptions(filters.implementations)}</select></label>
    <label>Node.js version<select id="filter-runtime"><option value="">all</option>${filterOptions(filters.runtimes)}</select></label>
    <label>Repetition<select id="filter-rep"><option value="">all</option>${filterOptions(filters.repetitions)}</select></label>
    <label>Baseline<select id="filter-baseline"><option value="">default</option>${filterOptions(filters.implementations)}</select></label>
  </section>

  <section>
    <h2>Summary by case</h2>
    <div class="grid two">
      ${barChart(throughputBars, { title: 'Mean throughput by implementation', unit: 'ops/s' })}
      <div>
        <table>
          <thead><tr>
            <th>Case</th><th>Impl</th><th>Runtime</th>
            ${thNum('n')}${thNum('Mean ops/s')}${thNum('Median')}
            ${thNum('Min')}${thNum('Max')}${thNum('CV')}${thNum('RME')}
          </tr></thead>
          <tbody id="summary-body">${summaryRows}</tbody>
        </table>
      </div>
    </div>
  </section>

  <section>
    <h2>Relative performance against baseline</h2>
    <p class="muted">Confidence is statistical confidence over process-level repetitions, not the percentage difference itself.</p>
    <table>
      <thead><tr>
        <th>Runtime</th><th>Case</th><th>Baseline</th><th>Candidate</th>
        ${thNum('Relative diff')}${thNum('Ratio')}<th>Confidence</th>
        ${thNum('95% CI low')}${thNum('95% CI high')}
      </tr></thead>
      <tbody>${comparisonRows || '<tr><td colspan="9">No comparisons</td></tr>'}</tbody>
    </table>
  </section>

  <section>
    <h2>Warm-up time series</h2>
    ${warmupCharts || '<p class="muted">No warm-up samples</p>'}
  </section>

  <section>
    <h2>Measurement throughput time series</h2>
    ${measureCharts || '<p class="muted">No measurement samples</p>'}
  </section>

  <section>
    <h2>CPU, memory, GC, event loop, I/O</h2>
    <table>
      <thead><tr>
        <th>Run</th>
        ${thNum('User CPU µs')}${thNum('System CPU µs')}${thNum('CPU util')}
        ${thNum('Max RSS B')}${thNum('Max heapUsed B')}${thNum('GC count')}${thNum('GC ms')}
        ${thNum('EL util')}${thNum('EL delay p99 ns')}${thNum('fsRead')}${thNum('fsWrite')}
        ${thNum('Collector overhead ns')}
      </tr></thead>
      <tbody>${resourceRows}</tbody>
    </table>
  </section>

  <section>
    <h2>Custom metrics</h2>
    <table>
      <thead><tr><th>Run</th><th>Metrics</th></tr></thead>
      <tbody>${customRows || '<tr><td colspan="2">No custom metrics</td></tr>'}</tbody>
    </table>
  </section>

  <section>
    <h2>Runs</h2>
    <table>
      <thead><tr>
        <th>ID</th><th>Status</th><th>Case</th><th>Impl</th><th>Runtime</th>
        ${thNum('Rep')}${thNum('Throughput')}${thNum('Ops')}
        <th>Warm-up</th><th>Warnings</th><th>Errors</th>
      </tr></thead>
      <tbody id="runs-body">${runRows}</tbody>
    </table>
  </section>

  <section>
    <h2>Environment and runtime metadata</h2>
    <p>Host Node ${esc(env.nodeVersion)} · platform ${esc(env.platform)}/${esc(env.arch)} · CPUs ${esc(env.cpuCount)} · total memory ${fmt(env.totalMemoryBytes, 0)} B</p>
    <table>
      <thead><tr><th>Name</th><th>Requested executable</th><th>Detected version</th><th>V8</th><th>uv</th><th>Platform</th></tr></thead>
      <tbody>${nodes}</tbody>
    </table>
  </section>

  ${previousSection}

  <section>
    <h2>Configuration</h2>
    <pre>${esc(JSON.stringify(manifest.config, null, 2))}</pre>
  </section>
</main>
<script>
(function () {
  const ids = ['case', 'impl', 'runtime', 'rep', 'baseline'];
  const apply = () => {
    const selected = {};
    for (const id of ids) {
      selected[id] = document.getElementById('filter-' + id).value;
    }
    document.querySelectorAll('tr[data-case], section.chart[data-case]').forEach((el) => {
      const ok =
        (!selected.case || el.getAttribute('data-case') === selected.case) &&
        (!selected.impl || el.getAttribute('data-impl') === selected.impl) &&
        (!selected.runtime || el.getAttribute('data-runtime') === selected.runtime) &&
        (!selected.rep || !el.getAttribute('data-rep') || el.getAttribute('data-rep') === selected.rep);
      const { baseline } = el.dataset;
      const visible = !baseline || (selected.baseline ?
        baseline === selected.baseline : el.dataset.default === 'true');
      el.style.display = ok && visible ? '' : 'none';
    });
  };
  for (const id of ids) {
    document.getElementById('filter-' + id).addEventListener('change', apply);
  }
})();
</script>
</body>
</html>`;
};

const renderReport = async (resultDir, options = {}) => {
  const store = openExistingStore(resultDir);
  const manifest = loadManifest(store);
  if (!manifest) throw new Error(`manifest.json missing in ${store.root}`);
  const runs = loadAllRuns(store);
  const summary = buildSummary(runs, {
    baseline: manifest.config.baseline || {},
    seed: manifest.config.seed,
  });
  const previous = options.previous ? loadPrevious(options.previous) : null;
  const html = buildHtml({ manifest, summary, runs, previous });
  const out = options.output || store.reportPath;
  fs.writeFileSync(out, html, 'utf8');
  return { reportPath: out, summary, manifest, runs };
};

module.exports = {
  buildHtml,
  loadPrevious,
  renderReport,
};
