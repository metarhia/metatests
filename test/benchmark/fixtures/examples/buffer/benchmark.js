'use strict';

module.exports = {
  name: 'buffer',
  description: 'Buffer allocation strategies',
  cases: {
    copy: {
      implementations: {
        alloc: './implementations/alloc.js',
        from: './implementations/from.js',
      },
    },
  },
};
