'use strict';

module.exports = {
  async setup() {
    const data = Buffer.alloc(64, 7);
    return { data };
  },
  run(state) {
    const buf = Buffer.from(state.data);
    return buf[0];
  },
};
