'use strict';

module.exports = {
  run() {
    let x = 0;
    for (let i = 0; i < 100; i++) {
      x = (x + i * 17) % 10007;
    }
    return x;
  },
};
