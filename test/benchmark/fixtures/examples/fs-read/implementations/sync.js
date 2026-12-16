'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

module.exports = {
  async setup() {
    const file = path.join(os.tmpdir(), `metatests-fs-read-${process.pid}.bin`);
    fs.writeFileSync(file, Buffer.alloc(4096, 1));
    return { file };
  },
  run(state) {
    return fs.readFileSync(state.file).length;
  },
  async teardown(state) {
    try {
      fs.unlinkSync(state.file);
    } catch {
      // ignore
    }
  },
};
