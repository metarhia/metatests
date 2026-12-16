'use strict';

module.exports = {
  async setup() {
    return {
      buf: new Array(16),
      head: 0,
      tail: 0,
      mask: 15,
    };
  },

  run(state) {
    const { buf, mask } = state;
    let { head, tail } = state;

    buf[tail] = 1;
    tail = (tail + 1) & mask;
    buf[tail] = 2;
    tail = (tail + 1) & mask;
    buf[tail] = 3;
    tail = (tail + 1) & mask;

    const a = buf[head];
    head = (head + 1) & mask;
    const b = buf[head];
    head = (head + 1) & mask;
    const c = buf[head];
    head = (head + 1) & mask;

    state.head = head;
    state.tail = tail;
    return a + b + c;
  },
};
