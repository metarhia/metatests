'use strict';

module.exports = {
  async setup() {
    const keys = [];
    const map = new Map();
    for (let i = 0; i < 64; i++) {
      const key = `k${i}`;
      keys.push(key);
      map.set(key, i);
    }
    return { map, keys };
  },

  run(state) {
    const { map, keys } = state;
    let sum = 0;
    for (let i = 0; i < keys.length; i++) {
      sum += map.get(keys[i]);
    }
    return sum;
  },
};
