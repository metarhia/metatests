'use strict';

const { timed, available, unavailable } = require('./metrics-helpers.js');

const RESOURCE_FIELDS = [
  ['userCPUTime', 'userCPUTimeUs'],
  ['systemCPUTime', 'systemCPUTimeUs'],
  ['maxRSS', 'maxRSSKb'],
  ['sharedMemorySize', 'sharedMemorySizeKb'],
  ['unsharedDataSize', 'unsharedDataSizeKb'],
  ['unsharedStackSize', 'unsharedStackSizeKb'],
  ['minorPageFault', 'minorPageFaultCount'],
  ['majorPageFault', 'majorPageFaultCount'],
  ['swappedOut', 'swappedOutCount'],
  ['fsRead', 'fsReadCount'],
  ['fsWrite', 'fsWriteCount'],
  ['ipcSent', 'ipcSentCount'],
  ['ipcReceived', 'ipcReceivedCount'],
  ['signalsCount', 'signalsCount'],
  ['voluntaryContextSwitches', 'voluntaryContextSwitchesCount'],
  ['involuntaryContextSwitches', 'involuntaryContextSwitchesCount'],
];

const normalizeResourceUsage = (ru) => {
  const out = {};
  for (const [src, dest] of RESOURCE_FIELDS) {
    out[dest] = typeof ru[src] === 'number' ? ru[src] : null;
  }
  return out;
};

const collectResourceUsage = () => {
  if (typeof process.resourceUsage !== 'function') {
    return {
      snapshot: unavailable(
        'resourceUsage',
        'process.resourceUsage unavailable',
      ),
      overheadNs: 0,
    };
  }
  const result = timed(() => process.resourceUsage());
  if (result.error) {
    return {
      snapshot: unavailable('resourceUsage', result.error.message),
      overheadNs: result.overheadNs,
    };
  }
  return {
    snapshot: available('resourceUsage', normalizeResourceUsage(result.value)),
    overheadNs: result.overheadNs,
    raw: result.value,
  };
};

const resourceDelta = (start, end) => {
  if (!start?.available || !end?.available) {
    const empty = {};
    for (const [, dest] of RESOURCE_FIELDS) empty[dest] = null;
    return { available: false, ...empty };
  }
  const delta = { available: true };
  for (const [, dest] of RESOURCE_FIELDS) {
    const a = start.value[dest];
    const b = end.value[dest];
    delta[dest] = a === null || b === null ? null : b - a;
  }
  // maxRSS is a high-water mark, not cumulative
  delta.maxRSSKb = end.value.maxRSSKb;
  return delta;
};

const createResourceCollector = () => {
  let start = null;
  let startRaw = null;
  let overheadNs = 0;

  return {
    name: 'resource',
    start() {
      const { snapshot, overheadNs: oh, raw } = collectResourceUsage();
      start = snapshot;
      startRaw = raw || null;
      overheadNs += oh;
    },
    sample() {},
    end() {
      const { snapshot, overheadNs: oh, raw } = collectResourceUsage();
      overheadNs += oh;
      const delta = resourceDelta(start, snapshot);
      return {
        available: delta.available,
        delta,
        pageFaults: {
          minorPageFaultCount: delta.minorPageFaultCount,
          majorPageFaultCount: delta.majorPageFaultCount,
        },
        contextSwitches: {
          voluntaryContextSwitchesCount: delta.voluntaryContextSwitchesCount,
          involuntaryContextSwitchesCount:
            delta.involuntaryContextSwitchesCount,
        },
        filesystem: {
          fsReadCount: delta.fsReadCount,
          fsWriteCount: delta.fsWriteCount,
        },
        maxRSSKb: delta.maxRSSKb,
        raw: {
          start: startRaw,
          end: raw || null,
        },
        collectorOverheadNs: overheadNs,
      };
    },
    disconnect() {},
  };
};

module.exports = {
  RESOURCE_FIELDS,
  collectResourceUsage,
  resourceDelta,
  createResourceCollector,
};
