'use strict';

module.exports = {
  name: 'queue',
  description: 'Queue push/shift microbenchmarks',
  cases: {
    roundTrip: {
      implementations: {
        array: './implementations/array.js',
        unrolled: './implementations/unrolled.js',
        circular: './implementations/circular.js',
      },
    },
  },
};
