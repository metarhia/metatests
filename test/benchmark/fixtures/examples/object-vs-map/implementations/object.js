'use strict';

module.exports = {
  async setup() {
    const keys = [];
    const obj = Object.create(null);
    for (let i = 0; i < 64; i++) {
      const key = `k${i}`;
      keys.push(key);
      obj[key] = i;
    }
    return { obj, keys };
  },

  run(state) {
    const { obj, keys } = state;
    let sum = 0;
    for (let i = 0; i < keys.length; i++) {
      sum += obj[keys[i]];
    }
    return sum;
  },
};
