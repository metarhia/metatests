'use strict';

module.exports = {
  name: 'async',
  description: 'Async fixture with bounded concurrency',
  cases: {
    timer: {
      concurrency: 4,
      implementations: {
        'async-timer': '../implementations/async-timer.js',
      },
    },
  },
};
