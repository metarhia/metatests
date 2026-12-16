'use strict';

module.exports = {
  name: 'fs-read',
  description: 'Filesystem read strategies',
  cases: {
    read: {
      implementations: {
        sync: './implementations/sync.js',
        async: './implementations/async.js',
      },
    },
  },
};
