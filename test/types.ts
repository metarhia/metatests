// Checked by `npm run types`, not executed
import metatests from '../metatests.js';
import {
  case as checkCase,
  benchmark,
  renderReport,
  type BenchmarkConfigInput,
  type BenchmarkImplementation,
  type BenchmarkResult,
} from '../metatests.js';

checkCase('case', { f: (x: number) => x }, { f: [[1, 1]] });
metatests.case('case', {}, {});

export const implementation: BenchmarkImplementation<number[]> = {
  setup: () => [],
  run: (state) => state.push(1),
  validate: (result) => result > 0,
};

const config: BenchmarkConfigInput = {
  duration: '500ms',
  warmup: { strategy: 'fixed', maxDuration: 100 },
};

export const main = async (): Promise<string> => {
  const suite = { name: 'suite', cases: { c: { implementations: {} } } };
  const result: BenchmarkResult = await benchmark({ config, suite });
  await metatests.benchmark('./suite.js');
  const { reportPath } = await renderReport(result.store.root, {
    previous: './previous',
  });
  return reportPath;
};
