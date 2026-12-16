import declarative from './lib/case.js';
import { benchmark, renderReport } from './lib/benchmark.js';

const caseTest = declarative.case;

export default {
  case: caseTest,
  benchmark,
  renderReport,
};

export {
  caseTest as case,
  benchmark,
  renderReport,
};
