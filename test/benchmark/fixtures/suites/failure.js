'use strict';

module.exports = {
  name: 'failure',
  description: 'Fixture cases that fail in run() or validate()',
  cases: {
    'intentional-failure': {
      implementations: {
        fail: '../implementations/intentional-failure.js',
      },
    },
    'validation-failure': {
      implementations: {
        fail: '../implementations/validation-failure.js',
      },
    },
  },
};
