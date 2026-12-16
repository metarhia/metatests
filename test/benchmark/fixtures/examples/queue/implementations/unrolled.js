'use strict';

module.exports = {
  async setup() {
    return { q: new Array(8), head: 0, tail: 0 };
  },

  run(state) {
    const q = state.q;
    let head = state.head;
    let tail = state.tail;

    q[tail++] = 1;
    q[tail++] = 2;
    q[tail++] = 3;
    const a = q[head++];
    const b = q[head++];
    const c = q[head++];

    state.head = 0;
    state.tail = 0;
    return a + b + c;
  },
};
