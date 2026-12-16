'use strict';

module.exports = {
  async run() {
    await new Promise((r) => setImmediate(r));
    return 1;
  },
};
