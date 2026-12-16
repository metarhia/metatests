'use strict';

module.exports = {
  name: 'cpu-fixture',
  description: 'Deterministic CPU and allocation fixture suite',
  cases: {
    work: {
      implementations: {
        'cpu-sync': '../implementations/cpu-sync.js',
        'alloc-heavy': '../implementations/alloc-heavy.js',
      },
    },
  },
};
