// Declarative cases

declare function checkCase(
  caption: string,
  namespace: Record<string, any>,
  list: Record<string, any[]>,
): void;

export { checkCase as case };

// Benchmarks

/** Milliseconds or duration strings accepted by config (`500ms`, `10s`, `2m`). */
export type DurationInput = number | string;

export type BenchmarkOrder = 'grouped' | 'round-robin' | 'randomized';
export type BenchmarkMode = 'throughput' | 'latency';
export type WarmupStrategy = 'fixed' | 'stable';
export type MetricsProfile = 'minimal' | 'runtime' | 'diagnostic';
export type WarmupEndReason =
  'stable' | 'maximum-duration' | 'fixed-duration' | 'cancelled' | 'failed';

export interface BenchmarkNodeConfig {
  name: string;
  executable: string;
  args?: string[];
  env?: Record<string, string>;
}

export interface WarmupConfig {
  strategy?: WarmupStrategy;
  minDuration: number;
  maxDuration: number;
  windowDuration: number;
  stableWindows: number;
  maxVariation: number;
  maxSlope: number;
}

export interface WarmupConfigInput {
  strategy?: WarmupStrategy;
  minDuration?: DurationInput;
  maxDuration?: DurationInput;
  windowDuration?: DurationInput;
  stableWindows?: number;
  maxVariation?: number;
  maxSlope?: number;
}

export interface BenchmarkMetricsConfig {
  profile: MetricsProfile;
}

/** Normalized config after load (durations are milliseconds). */
export interface BenchmarkConfig {
  schemaVersion?: string;
  duration: number;
  repetitions: number;
  sampleInterval: number;
  cooldown: number;
  order: BenchmarkOrder;
  seed?: number;
  mode?: BenchmarkMode;
  concurrency?: number;
  timeout?: number | null;
  gracePeriod?: number;
  warmup: WarmupConfig;
  nodes: BenchmarkNodeConfig[];
  metrics: BenchmarkMetricsConfig;
  output: string;
  baseline?: Record<string, string>;
  resume?: boolean;
  resultDir?: string | null;
}

/** User-facing config before normalization (duration strings allowed). */
export interface BenchmarkConfigInput {
  schemaVersion?: string;
  duration?: DurationInput;
  repetitions?: number;
  sampleInterval?: DurationInput;
  cooldown?: DurationInput;
  order?: BenchmarkOrder;
  seed?: number;
  mode?: BenchmarkMode;
  concurrency?: number;
  timeout?: DurationInput | null;
  gracePeriod?: DurationInput;
  warmup?: WarmupConfigInput;
  nodes?: BenchmarkNodeConfig[];
  metrics?: Partial<BenchmarkMetricsConfig>;
  output?: string;
  baseline?: Record<string, string>;
  resume?: boolean;
  resultDir?: string | null;
}

export interface NormalizedBenchmarkConfig extends Readonly<BenchmarkConfig> {
  readonly schemaVersion: string;
  readonly timeout: number | null;
  readonly gracePeriod: number;
  readonly mode: BenchmarkMode;
  readonly concurrency: number;
  readonly seed: number;
  readonly baseline: Readonly<Record<string, string>>;
  readonly resume: boolean;
  readonly resultDir: string | null;
  readonly meta?: Readonly<{
    configPath: string | null;
    baseDir: string;
    loadedAt: string;
  }>;
}

export interface BenchmarkCaseDefinition {
  implementations: Record<string, string>;
  concurrency?: number;
  mode?: BenchmarkMode;
  options?: Record<string, unknown>;
}

export interface BenchmarkSuiteDefinition {
  name: string;
  description?: string;
  cases: Record<string, BenchmarkCaseDefinition>;
}

export interface CustomMetrics {
  increment(name: string, delta?: number): void;
  add(name: string, delta: number): void;
  set(name: string, value: number): void;
  observe(name: string, value: number): void;
  snapshot(): CustomMetricsSnapshot;
}

export interface CustomMetricsSnapshot {
  namespace: 'custom';
  counters: Record<string, { type: 'counter'; value: number }>;
  gauges: Record<string, { type: 'gauge'; value: number }>;
  histograms: Record<
    string,
    {
      type: 'histogram';
      count: number;
      minimum: number | null;
      maximum: number | null;
      mean: number | null;
      sum: number;
      p50: number | null;
      p75: number | null;
      p90: number | null;
      p95: number | null;
      p99: number | null;
    }
  >;
}

export interface BenchmarkContext {
  readonly suite: string;
  readonly case: string;
  readonly implementation: string;
  readonly repetition: number;
  readonly runtime: Readonly<Record<string, unknown>>;
  readonly config: Readonly<{
    duration: number;
    sampleInterval: number;
    mode: BenchmarkMode;
    concurrency: number;
    warmup: WarmupConfig;
  }>;
  readonly options: Readonly<Record<string, unknown>>;
  readonly metrics: CustomMetrics;
  readonly signal: AbortSignal | null;
}

export interface BenchmarkImplementation<State = any> {
  setup?: (context: BenchmarkContext) => State | Promise<State>;
  run: (state: State, context: BenchmarkContext) => any;
  validate?: (
    result: any,
    state: State,
    context: BenchmarkContext,
  ) => boolean | Promise<boolean>;
  teardown?: (state: State, context: BenchmarkContext) => void | Promise<void>;
  meta?: Record<string, unknown>;
}

export interface BenchmarkRunResult {
  schemaVersion: string;
  id: string;
  status: 'completed' | 'failed' | 'cancelled' | 'timeout' | string;
  suiteName: string;
  caseName: string;
  implementationName: string;
  repetition: number;
  runtimeName: string | null;
  pid?: number | null;
  warmup?: {
    reason: WarmupEndReason | null;
    stable?: boolean;
    operations?: number;
    durationNs?: number;
    batchSize?: number;
    windows?: Array<Record<string, number>>;
    series?: number[];
  } | null;
  measurement?: {
    mode: BenchmarkMode;
    operations: number;
    durationNs: number;
    throughputOpsPerSec: number;
    meanLatencyNs?: number | null;
    latencySamplesNs?: number[];
    windows?: Array<Record<string, number>>;
    batchSize?: number;
    concurrency?: number;
  } | null;
  metrics?: Record<string, unknown> | null;
  customMetrics?: CustomMetricsSnapshot | null;
  warnings?: Array<{ code: string; message: string }>;
  errors?: Array<{ code?: string; message: string; stack?: string }>;
}

export interface BenchmarkSummary {
  schemaVersion: string;
  groups: Array<Record<string, unknown>>;
  comparisons: Array<Record<string, unknown>>;
  generatedAt: string;
}

export interface BenchmarkOptions {
  suitePath?: string;
  suite?: BenchmarkSuiteDefinition | Record<string, unknown>;
  config?: string | BenchmarkConfigInput | NormalizedBenchmarkConfig;
  args?: Record<string, unknown>;
  baseDir?: string;
  overrides?: BenchmarkConfigInput;
  report?: boolean;
  previous?: string | null;
}

export interface BenchmarkResult {
  status: string;
  store: {
    root: string;
    manifestPath: string;
    summaryPath: string;
    reportPath: string;
    csvPath: string;
  };
  manifest: Record<string, unknown>;
  summary: BenchmarkSummary;
  runs: BenchmarkRunResult[];
  reportPath: string | null;
  stats: {
    planned: number;
    completed: number;
    failed: number;
    uniquePids: number;
    maxActiveWorkers: number;
  };
  exitCode: number;
}

export interface ReportOptions {
  previous?: string | null;
  output?: string;
}

export declare function benchmark(
  options?: BenchmarkOptions | string,
): Promise<BenchmarkResult>;

export declare function renderReport(
  resultDir: string,
  options?: ReportOptions,
): Promise<{
  reportPath: string;
  summary: BenchmarkSummary;
  manifest: Record<string, unknown>;
  runs: BenchmarkRunResult[];
}>;

declare const metatests: {
  case: typeof checkCase;
  benchmark: typeof benchmark;
  renderReport: typeof renderReport;
};

export default metatests;
