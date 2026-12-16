'use strict';

const declarative = require('./lib/case.js');
const { benchmark, renderReport } = require('./lib/benchmark.js');

module.exports = {
  case: declarative.case,
  benchmark,
  renderReport,
};
