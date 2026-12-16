'use strict';

module.exports = {
  async setup() {
    return { value: 1 };
  },
  run(state) {
    return new Promise((resolve) => {
      setImmediate(() => resolve(state.value));
    });
  },
};
