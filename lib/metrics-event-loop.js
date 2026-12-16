'use strict';

const { timed, summarizeSeries } = require('./metrics-helpers.js');

// Empty histogram reports NaN mean and meaningless percentiles
const hasSamples = (histogram) => Number.isFinite(histogram.mean);

const createEventLoopCollector = () => {
  let eluStart = null;
  let monitor = null; // whole measurement
  let windowMonitor = null; // reset on every sample
  let eluAvailable = false;
  let delayAvailable = false;
  let eluReason = null;
  let delayReason = null;
  let overheadNs = 0;
  const delaySamples = [];
  let perfHooks = null;

  return {
    name: 'eventLoop',
    start({ isAsync = true } = {}) {
      try {
        perfHooks = require('node:perf_hooks');
      } catch (err) {
        eluReason = err.message;
        delayReason = err.message;
        return;
      }

      if (typeof perfHooks.performance?.eventLoopUtilization === 'function') {
        const result = timed(() =>
          perfHooks.performance.eventLoopUtilization(),
        );
        overheadNs += result.overheadNs;
        if (!result.error) {
          eluStart = result.value;
          eluAvailable = true;
        } else {
          eluReason = result.error.message;
        }
      } else {
        eluReason = 'performance.eventLoopUtilization unavailable';
      }

      if (!isAsync) {
        delayReason = 'synchronous run() blocks the event loop';
      } else if (typeof perfHooks.monitorEventLoopDelay === 'function') {
        const result = timed(() => {
          monitor = perfHooks.monitorEventLoopDelay({ resolution: 10 });
          monitor.enable();
          windowMonitor = perfHooks.monitorEventLoopDelay({ resolution: 10 });
          windowMonitor.enable();
        });
        overheadNs += result.overheadNs;
        if (result.error) {
          delayReason = result.error.message;
          this.disconnect();
        } else {
          delayAvailable = true;
        }
      } else {
        delayReason = 'monitorEventLoopDelay unavailable';
      }
    },
    sample(elapsedNs) {
      if (!windowMonitor || !delayAvailable) return;
      if (!hasSamples(windowMonitor)) return;
      const result = timed(() => ({
        minNs: windowMonitor.min,
        maxNs: windowMonitor.max,
        meanNs: windowMonitor.mean,
        p50Ns: windowMonitor.percentile(50),
        p90Ns: windowMonitor.percentile(90),
        p99Ns: windowMonitor.percentile(99),
      }));
      overheadNs += result.overheadNs;
      if (!result.error) {
        delaySamples.push({ elapsedNs, ...result.value });
        windowMonitor.reset();
      }
    },
    end() {
      let utilization = null;
      if (eluAvailable && eluStart && perfHooks) {
        const result = timed(() =>
          perfHooks.performance.eventLoopUtilization(eluStart),
        );
        overheadNs += result.overheadNs;
        if (!result.error) {
          utilization = {
            idleMs: result.value.idle,
            activeMs: result.value.active,
            utilizationRatio: result.value.utilization,
          };
        } else {
          eluReason = result.error.message;
          eluAvailable = false;
        }
      }

      let delay = null;
      if (monitor && !hasSamples(monitor)) {
        delayAvailable = false;
        delayReason = 'no event loop delay samples';
      }
      if (monitor && delayAvailable) {
        const result = timed(() => ({
          minNs: monitor.min,
          maxNs: monitor.max,
          meanNs: monitor.mean,
          stddevNs: monitor.stddev,
          p50Ns: monitor.percentile(50),
          p75Ns: monitor.percentile(75),
          p90Ns: monitor.percentile(90),
          p95Ns: monitor.percentile(95),
          p99Ns: monitor.percentile(99),
        }));
        overheadNs += result.overheadNs;
        if (!result.error) delay = result.value;
      }

      this.disconnect();

      const utilizationFields = utilization || {
        idleMs: null,
        activeMs: null,
        utilizationRatio: null,
      };
      const delayFields = delay || {
        minNs: null,
        maxNs: null,
        meanNs: null,
        stddevNs: null,
        p50Ns: null,
        p75Ns: null,
        p90Ns: null,
        p95Ns: null,
        p99Ns: null,
      };

      return {
        available: eluAvailable || delayAvailable,
        eventLoopUtilization: {
          available: eluAvailable,
          reason: eluReason,
          ...utilizationFields,
        },
        eventLoopDelay: {
          available: delayAvailable,
          reason: delayReason,
          ...delayFields,
          series: summarizeSeries(delaySamples, (s) => s.meanNs),
        },
        collectorOverheadNs: overheadNs,
      };
    },
    disconnect() {
      if (monitor) monitor.disable();
      if (windowMonitor) windowMonitor.disable();
      monitor = null;
      windowMonitor = null;
    },
  };
};

module.exports = {
  createEventLoopCollector,
};
