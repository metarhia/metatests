'use strict';

module.exports = {
  async setup() {
    const data = Buffer.alloc(64, 7);
    return { data, strategy: 'alloc' };
  },
  run(state) {
    const buf = Buffer.allocUnsafe(state.data.length);
    state.data.copy(buf);
    return buf[0];
  },
};
