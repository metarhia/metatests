'use strict';

module.exports = {
  name: 'load-one',
  description: 'Load exactly one marker implementation per worker process',
  cases: {
    markers: {
      implementations: {
        a: '../implementations/loaded-marker-a.js',
        b: '../implementations/loaded-marker-b.js',
      },
    },
  },
};
