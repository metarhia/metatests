'use strict';

const { timed } = require('./metrics-helpers.js');

const GC_KIND_NAMES = {
  1: 'scavenge',
  2: 'markSweepCompact',
  4: 'incrementalMarking',
  8: 'weakPhantomCallbacks',
  15: 'all',
};

const createGcCollector = ({ profile } = {}) => {
  // A long run may produce tens of thousands of entries
  const keepEntries = profile === 'diagnostic';
  let PerformanceObserver = null;
  let observer = null;
  let availableFlag = false;
  let reason = null;
  let overheadNs = 0;
  const byKind = new Map();
  const entries = [];

  const ensureKind = (kind) => {
    if (!byKind.has(kind)) {
      byKind.set(kind, {
        kind,
        kindName: GC_KIND_NAMES[kind] || `kind-${kind}`,
        count: 0,
        durationMs: 0,
      });
    }
    return byKind.get(kind);
  };

  const collect = (list) => {
    for (const entry of list) {
      if (entry.entryType !== 'gc') continue;
      const kind = entry.detail?.kind ?? entry.kind ?? 0;
      const rec = ensureKind(kind);
      rec.count += 1;
      rec.durationMs += entry.duration;
      if (!keepEntries) continue;
      entries.push({
        kind,
        kindName: rec.kindName,
        durationMs: entry.duration,
        startTimeMs: entry.startTime,
      });
    }
  };

  return {
    name: 'gc',
    start() {
      try {
        ({ PerformanceObserver } = require('node:perf_hooks'));
      } catch (err) {
        reason = err.message;
        availableFlag = false;
        return;
      }
      if (typeof PerformanceObserver !== 'function') {
        reason = 'PerformanceObserver unavailable';
        availableFlag = false;
        return;
      }
      const result = timed(() => {
        observer = new PerformanceObserver((list) => {
          collect(list.getEntries());
        });
        observer.observe({ entryTypes: ['gc'] });
      });
      overheadNs += result.overheadNs;
      if (result.error) {
        reason = result.error.message;
        availableFlag = false;
        observer = null;
        return;
      }
      availableFlag = true;
    },
    sample() {},
    end() {
      if (observer) collect(observer.takeRecords());
      this.disconnect();
      const kinds = [...byKind.values()];
      return {
        available: availableFlag,
        reason,
        gcCountByKind: Object.fromEntries(
          kinds.map((k) => [`${k.kindName}Count`, k.count]),
        ),
        gcDurationByKindMs: Object.fromEntries(
          kinds.map((k) => [`${k.kindName}DurationMs`, k.durationMs]),
        ),
        totalGcCount: kinds.reduce((a, k) => a + k.count, 0),
        totalGcDurationMs: kinds.reduce((a, k) => a + k.durationMs, 0),
        entries,
        collectorOverheadNs: overheadNs,
      };
    },
    disconnect() {
      if (observer) {
        try {
          observer.disconnect();
        } catch {
          // ignore
        }
        observer = null;
      }
    },
  };
};

module.exports = {
  GC_KIND_NAMES,
  createGcCollector,
};
