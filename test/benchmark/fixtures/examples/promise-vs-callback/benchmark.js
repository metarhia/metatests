'use strict';

module.exports = {
  name: 'promise-vs-callback',
  description: 'Promise versus callback-style async workflow',
  cases: {
    resolve: {
      concurrency: 4,
      implementations: {
        promise: './implementations/promise.js',
        callback: './implementations/callback.js',
      },
    },
  },
};
