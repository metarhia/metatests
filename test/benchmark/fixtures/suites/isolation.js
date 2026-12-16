'use strict';

module.exports = {
  name: 'isolation',
  description: 'Prove worker processes do not overlap via exclusive lock file',
  cases: {
    lock: {
      implementations: {
        a: '../implementations/lock-holder.js',
        b: '../implementations/lock-holder.js',
      },
    },
  },
};
