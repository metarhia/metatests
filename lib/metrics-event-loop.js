'use strict';

const { timed, summarizeSeries } = require('./metrics-helpers.js');

const createEventLoopCollector = () => {
  let eluStart = null;
  let monitor = null;
  let eluAvailable = false;
  let delayAvailable = false;
  let eluReason = null;
  let delayReason = null;
  let overheadNs = 0;
  const delaySamples = [];
  let perfHooks = null;

  return {
    name: 'eventLoop',
    start() {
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

      if (typeof perfHooks.monitorEventLoopDelay === 'function') {
        const result = timed(() => {
          monitor = perfHooks.monitorEventLoopDelay({ resolution: 10 });
          monitor.enable();
        });
        overheadNs += result.overheadNs;
        if (result.error) {
          delayReason = result.error.message;
          monitor = null;
        } else {
          delayAvailable = true;
        }
      } else {
        delayReason = 'monitorEventLoopDelay unavailable';
      }
    },
    sample(elapsedNs) {
      if (!monitor || !delayAvailable) return;
      const result = timed(() => ({
        minNs: monitor.min,
        maxNs: monitor.max,
        meanNs: monitor.mean,
        p50Ns: monitor.percentile(50),
        p90Ns: monitor.percentile(90),
        p99Ns: monitor.percentile(99),
      }));
      overheadNs += result.overheadNs;
      if (!result.error) {
        delaySamples.push({ elapsedNs, ...result.value });
        monitor.reset();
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
      if (monitor) {
        try {
          monitor.disable();
        } catch {
          // ignore
        }
        monitor = null;
      }
    },
  };
};

module.exports = {
  createEventLoopCollector,
};
