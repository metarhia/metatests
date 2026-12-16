'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

module.exports = {
  async setup() {
    const file = path.join(
      os.tmpdir(),
      `metatests-fs-read-async-${process.pid}.bin`,
    );
    fs.writeFileSync(file, Buffer.alloc(4096, 1));
    return { file };
  },
  async run(state) {
    const data = await fs.promises.readFile(state.file);
    return data.length;
  },
  async teardown(state) {
    try {
      await fs.promises.unlink(state.file);
    } catch {
      // ignore
    }
  },
};
