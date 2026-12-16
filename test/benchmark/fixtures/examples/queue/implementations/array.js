'use strict';

module.exports = {
  async setup() {
    return { queue: [] };
  },

  run(state) {
    const q = state.queue;
    q.push(1);
    q.push(2);
    q.push(3);
    const a = q.shift();
    const b = q.shift();
    const c = q.shift();
    return a + b + c;
  },
};
