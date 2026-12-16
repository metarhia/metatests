'use strict';

module.exports = {
  name: 'custom',
  description: 'Custom metrics fixture suite',
  cases: {
    metrics: {
      implementations: {
        'custom-metrics': '../implementations/custom-metrics.js',
      },
    },
  },
};
