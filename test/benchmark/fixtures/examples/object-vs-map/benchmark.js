'use strict';

module.exports = {
  name: 'object-vs-map',
  description: 'Object property vs Map lookup microbenchmark',
  cases: {
    lookup: {
      implementations: {
        object: './implementations/object.js',
        map: './implementations/map.js',
      },
    },
  },
};
