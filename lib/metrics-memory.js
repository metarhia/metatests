'use strict';

const {
  timed,
  available,
  unavailable,
  summarizeSeries,
} = require('./metrics-helpers.js');

const hasRss = () => typeof process.memoryUsage.rss === 'function';

const collectRss = () => {
  if (!hasRss()) {
    return {
      snapshot: unavailable('rssBytes', 'process.memoryUsage.rss unavailable'),
      overheadNs: 0,
    };
  }
  const result = timed(() => process.memoryUsage.rss());
  if (result.error) {
    return {
      snapshot: unavailable('rssBytes', result.error.message),
      overheadNs: result.overheadNs,
    };
  }
  return {
    snapshot: available('rssBytes', result.value),
    overheadNs: result.overheadNs,
  };
};

const collectMemoryUsage = () => {
  const result = timed(() => process.memoryUsage());
  if (result.error) {
    return {
      snapshot: unavailable('memoryUsage', result.error.message),
      overheadNs: result.overheadNs,
    };
  }
  const mu = result.value;
  return {
    snapshot: available('memoryUsage', {
      rssBytes: mu.rss,
      heapTotalBytes: mu.heapTotal,
      heapUsedBytes: mu.heapUsed,
      externalBytes: mu.external,
      arrayBuffersBytes:
        typeof mu.arrayBuffers === 'number' ? mu.arrayBuffers : null,
    }),
    overheadNs: result.overheadNs,
  };
};

const collectHeapStatistics = () => {
  let v8;
  try {
    v8 = require('node:v8');
  } catch (err) {
    return {
      snapshot: unavailable('heapStatistics', err.message),
      overheadNs: 0,
    };
  }
  if (typeof v8.getHeapStatistics !== 'function') {
    return {
      snapshot: unavailable(
        'heapStatistics',
        'v8.getHeapStatistics unavailable',
      ),
      overheadNs: 0,
    };
  }
  const result = timed(() => v8.getHeapStatistics());
  if (result.error) {
    return {
      snapshot: unavailable('heapStatistics', result.error.message),
      overheadNs: result.overheadNs,
    };
  }
  const h = result.value;
  return {
    snapshot: available('heapStatistics', {
      totalHeapSizeBytes: h.total_heap_size,
      totalHeapSizeExecutableBytes: h.total_heap_size_executable,
      totalPhysicalSizeBytes: h.total_physical_size,
      totalAvailableSizeBytes: h.total_available_size,
      usedHeapSizeBytes: h.used_heap_size,
      heapSizeLimitBytes: h.heap_size_limit,
      mallocedMemoryBytes: h.malloced_memory ?? null,
      peakMallocedMemoryBytes: h.peak_malloced_memory ?? null,
      numberOfNativeContextsCount: h.number_of_native_contexts ?? null,
      numberOfDetachedContextsCount: h.number_of_detached_contexts ?? null,
    }),
    overheadNs: result.overheadNs,
  };
};

const collectHeapSpaceStatistics = () => {
  let v8;
  try {
    v8 = require('node:v8');
  } catch (err) {
    return {
      snapshot: unavailable('heapSpaceStatistics', err.message),
      overheadNs: 0,
    };
  }
  if (typeof v8.getHeapSpaceStatistics !== 'function') {
    return {
      snapshot: unavailable(
        'heapSpaceStatistics',
        'v8.getHeapSpaceStatistics unavailable',
      ),
      overheadNs: 0,
    };
  }
  const result = timed(() => v8.getHeapSpaceStatistics());
  if (result.error) {
    return {
      snapshot: unavailable('heapSpaceStatistics', result.error.message),
      overheadNs: result.overheadNs,
    };
  }
  return {
    snapshot: available(
      'heapSpaceStatistics',
      result.value.map((space) => ({
        spaceName: space.space_name,
        spaceSizeBytes: space.space_size,
        spaceUsedSizeBytes: space.space_used_size,
        spaceAvailableSizeBytes: space.space_available_size,
        physicalSpaceSizeBytes: space.physical_space_size,
      })),
    ),
    overheadNs: result.overheadNs,
  };
};

const createMemoryCollector = (options = {}) => {
  const fullIntervalNs = BigInt((options.fullSampleIntervalMs || 5000) * 1e6);
  let lastFull = 0n;
  let overheadNs = 0;
  const rssSamples = [];
  const heapSamples = [];
  let startMem = null;
  let endMem = null;
  let startHeap = null;
  let endHeap = null;
  let endSpaces = null;

  return {
    name: 'memory',
    start() {
      const rss = collectRss();
      overheadNs += rss.overheadNs;
      const mem = collectMemoryUsage();
      overheadNs += mem.overheadNs;
      const heap = collectHeapStatistics();
      overheadNs += heap.overheadNs;
      startMem = mem.snapshot;
      startHeap = heap.snapshot;
      lastFull = 0n;
      if (rss.snapshot.available) {
        rssSamples.push({ elapsedNs: 0, rssBytes: rss.snapshot.value });
      }
    },
    sample(elapsedNs) {
      const rss = collectRss();
      overheadNs += rss.overheadNs;
      if (rss.snapshot.available) {
        rssSamples.push({ elapsedNs, rssBytes: rss.snapshot.value });
      }
      const elapsed = BigInt(elapsedNs);
      if (elapsed - lastFull >= fullIntervalNs) {
        lastFull = elapsed;
        const mem = collectMemoryUsage();
        overheadNs += mem.overheadNs;
        if (mem.snapshot.available) {
          heapSamples.push({ elapsedNs, ...mem.snapshot.value });
        }
      }
    },
    end() {
      const rss = collectRss();
      overheadNs += rss.overheadNs;
      const mem = collectMemoryUsage();
      overheadNs += mem.overheadNs;
      const heap = collectHeapStatistics();
      overheadNs += heap.overheadNs;
      const spaces = collectHeapSpaceStatistics();
      overheadNs += spaces.overheadNs;
      endMem = mem.snapshot;
      endHeap = heap.snapshot;
      endSpaces = spaces.snapshot;
      if (rss.snapshot.available) {
        rssSamples.push({
          elapsedNs: rssSamples.length
            ? rssSamples[rssSamples.length - 1].elapsedNs
            : 0,
          rssBytes: rss.snapshot.value,
        });
      }

      const rssSeries = summarizeSeries(rssSamples, (s) => s.rssBytes);
      return {
        available: Boolean(startMem?.available || rssSeries.samples.length),
        maximumRssBytes: rssSeries.maximum,
        rssBytes: rssSeries,
        heapTotalBytes: summarizeSeries(heapSamples, (s) => s.heapTotalBytes),
        heapUsedBytes: summarizeSeries(heapSamples, (s) => s.heapUsedBytes),
        externalBytes: summarizeSeries(heapSamples, (s) => s.externalBytes),
        arrayBuffersBytes: summarizeSeries(
          heapSamples,
          (s) => s.arrayBuffersBytes,
        ),
        v8HeapStatistics: {
          start: startHeap?.available ? startHeap.value : null,
          end: endHeap?.available ? endHeap.value : null,
          available: Boolean(startHeap?.available || endHeap?.available),
        },
        v8HeapSpaceStatistics: {
          end: endSpaces?.available ? endSpaces.value : null,
          available: Boolean(endSpaces?.available),
        },
        raw: {
          startMemory: startMem?.value || null,
          endMemory: endMem?.value || null,
        },
        collectorOverheadNs: overheadNs,
      };
    },
    disconnect() {},
  };
};

module.exports = {
  collectRss,
  collectMemoryUsage,
  collectHeapStatistics,
  collectHeapSpaceStatistics,
  createMemoryCollector,
};
