'use strict';

module.exports = {
  run() {
    const items = [];
    for (let i = 0; i < 32; i++) {
      items.push({ i, buf: [i, i + 1, i + 2] });
    }
    return items.length;
  },
};
