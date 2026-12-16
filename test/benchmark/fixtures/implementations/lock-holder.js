'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

module.exports = {
  async setup(context) {
    const lockFile =
      context.options.lockFile ||
      path.join(os.tmpdir(), `metatests-bench-lock-${process.pid}.lock`);

    let fd;
    try {
      fd = fs.openSync(lockFile, 'wx');
    } catch (err) {
      if (err && err.code === 'EEXIST') {
        fs.writeFileSync(
          `${lockFile}.overlap`,
          JSON.stringify({
            pid: process.pid,
            at: Date.now(),
          }),
        );
      }
      throw err;
    }

    return { lockFile, fd };
  },

  run(state) {
    fs.fstatSync(state.fd);
    return process.pid;
  },

  async teardown(state) {
    if (!state) return;
    try {
      if (state.fd !== undefined) fs.closeSync(state.fd);
    } catch {
      // already closed
    }
    try {
      fs.unlinkSync(state.lockFile);
    } catch {
      // ignore missing lock
    }
  },
};
