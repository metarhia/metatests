'use strict';

const {
  timed,
  available,
  unavailable,
  summarizeSeries,
} = require('./metrics-helpers.js');

const collectCpuUsage = () => {
  const result = timed(() => process.cpuUsage());
  if (result.error) {
    return {
      snapshot: unavailable('cpuUsage', result.error.message),
      overheadNs: result.overheadNs,
    };
  }
  return {
    snapshot: available('cpuUsage', {
      userUs: result.value.user,
      systemUs: result.value.system,
    }),
    overheadNs: result.overheadNs,
  };
};

const cpuDelta = (start, end, wallNs) => {
  if (!start?.available || !end?.available) {
    return {
      userUs: null,
      systemUs: null,
      totalUs: null,
      utilizationRatio: null,
      available: false,
    };
  }
  const userUs = end.value.userUs - start.value.userUs;
  const systemUs = end.value.systemUs - start.value.systemUs;
  const totalUs = userUs + systemUs;
  const wallUs = wallNs / 1000;
  return {
    userUs,
    systemUs,
    totalUs,
    utilizationRatio: wallUs > 0 ? totalUs / wallUs : null,
    available: true,
  };
};

const createCpuCollector = () => {
  let start = null;
  const samples = [];
  let overheadNs = 0;

  return {
    name: 'cpu',
    start() {
      const { snapshot, overheadNs: oh } = collectCpuUsage();
      start = snapshot;
      overheadNs += oh;
    },
    sample(elapsedNs) {
      const { snapshot, overheadNs: oh } = collectCpuUsage();
      overheadNs += oh;
      if (!snapshot.available || !start?.available) return;
      samples.push({
        elapsedNs,
        userUs: snapshot.value.userUs - start.value.userUs,
        systemUs: snapshot.value.systemUs - start.value.systemUs,
      });
    },
    end(wallNs) {
      const { snapshot, overheadNs: oh } = collectCpuUsage();
      overheadNs += oh;
      const delta = cpuDelta(start, snapshot, wallNs);
      return {
        available: delta.available,
        userCpuTimeUs: delta.userUs,
        systemCpuTimeUs: delta.systemUs,
        totalCpuTimeUs: delta.totalUs,
        processCpuUtilizationRatio: delta.utilizationRatio,
        series: summarizeSeries(samples, (s) => s.userUs + s.systemUs),
        raw: {
          start: start?.value || null,
          end: snapshot?.value || null,
        },
        collectorOverheadNs: overheadNs,
      };
    },
    disconnect() {},
  };
};

module.exports = {
  collectCpuUsage,
  cpuDelta,
  createCpuCollector,
};
