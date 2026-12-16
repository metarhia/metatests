'use strict';

module.exports = {
  async setup() {
    return { chunks: [] };
  },

  run(state) {
    state.chunks.push(Buffer.alloc(1024));
    return state.chunks.length;
  },
};
