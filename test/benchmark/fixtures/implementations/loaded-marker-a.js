'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

global.__BENCH_LOADED__ = 'a';

module.exports = {
  async setup(context) {
    const markerFile =
      context.options.markerFile ||
      path.join(os.tmpdir(), `metatests-bench-marker-a-${process.pid}.txt`);
    fs.writeFileSync(
      markerFile,
      JSON.stringify({
        pid: process.pid,
        loaded: global.__BENCH_LOADED__,
      }),
    );
    return { markerFile };
  },

  run() {
    return global.__BENCH_LOADED__;
  },

  async validate(result) {
    return result === 'a';
  },

  teardown({ markerFile }) {
    fs.rmSync(markerFile, { force: true });
  },
};
