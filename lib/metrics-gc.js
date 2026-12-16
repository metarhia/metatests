'use strict';

const { timed } = require('./metrics-helpers.js');

const GC_KIND_NAMES = {
  1: 'scavenge',
  2: 'markSweepCompact',
  4: 'incrementalMarking',
  8: 'weakPhantomCallbacks',
  15: 'all',
};

const createGcCollector = () => {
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
          for (const entry of list.getEntries()) {
            if (entry.entryType !== 'gc') continue;
            const kind = entry.kind ?? entry.detail?.kind ?? 0;
            const rec = ensureKind(kind);
            rec.count += 1;
            rec.durationMs += entry.duration;
            entries.push({
              kind,
              kindName: rec.kindName,
              durationMs: entry.duration,
              startTimeMs: entry.startTime,
            });
          }
        });
        observer.observe({ entryTypes: ['gc'], buffered: true });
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
