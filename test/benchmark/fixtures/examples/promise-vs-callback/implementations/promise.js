'use strict';

module.exports = {
  async setup() {
    return { value: 1 };
  },
  async run(state) {
    return await Promise.resolve(state.value);
  },
};
