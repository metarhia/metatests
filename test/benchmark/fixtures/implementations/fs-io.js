'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

module.exports = {
  async setup() {
    const filePath = path.join(
      os.tmpdir(),
      `metatests-bench-fs-io-${process.pid}.txt`,
    );
    fs.writeFileSync(filePath, 'ok');
    fs.readFileSync(filePath, 'utf8');
    return { filePath };
  },

  run(state) {
    return fs.readFileSync(state.filePath, 'utf8');
  },

  async validate(result) {
    return result === 'ok';
  },

  async teardown(state) {
    try {
      fs.unlinkSync(state.filePath);
    } catch {
      // ignore missing temp file
    }
  },
};
