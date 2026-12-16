'use strict';

// Student's t critical values for a two-sided 95% confidence interval.
// The first item corresponds to one degree of freedom.
// prettier-ignore
const T_CRITICAL_95 = [
  12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228,
  2.201, 2.179, 2.16, 2.145, 2.131, 2.12, 2.11, 2.101, 2.093, 2.086, 2.08,
  2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042, 2.040, 2.037,
  2.035, 2.032, 2.030, 2.028, 2.026, 2.024, 2.023, 2.021, 2.020, 2.018, 2.017,
  2.015, 2.014, 2.013, 2.012, 2.011, 2.010, 2.009, 2.008, 2.007, 2.006, 2.005,
  2.004, 2.003, 2.002, 2.002, 2.001, 2.000, 2.000, 1.999, 1.998, 1.998, 1.997,
  1.997, 1.996, 1.995, 1.995, 1.994, 1.994, 1.993, 1.993, 1.993, 1.992, 1.992,
  1.991, 1.991, 1.990, 1.990, 1.990, 1.989, 1.989, 1.989, 1.988, 1.988, 1.988,
  1.987, 1.987, 1.987, 1.986, 1.986, 1.986, 1.986, 1.985, 1.985, 1.985, 1.984,
  1.984, 1.984,
];

// Normal distribution limit for large samples
const T_CRITICAL_95_INFINITY = 1.96;

const criticalValueFor = (degreesOfFreedom) =>
  T_CRITICAL_95[degreesOfFreedom - 1] || T_CRITICAL_95_INFINITY;

const computeStats = (samples) => {
  const mean = samples.reduce((acc, v) => acc + v, 0) / samples.length;
  const variance =
    samples.reduce((acc, s) => acc + (s - mean) ** 2, 0) / (samples.length - 1);
  const standardDeviation = Math.sqrt(variance);
  // Standard error of mean =
  // the standard deviation of the sampling distribution of the sample mean.
  const standardErrorMean = standardDeviation / Math.sqrt(samples.length);
  const degreesOfFreedom = samples.length - 1;
  const criticalValue = criticalValueFor(degreesOfFreedom);
  const marginOfError = standardErrorMean * criticalValue;
  const relativeMarginOfError = (marginOfError / mean) * 100 || 0;
  return {
    mean,
    variance,
    standardDeviation,
    standardErrorMean,
    degreesOfFreedom,
    criticalValue,
    marginOfError,
    relativeMarginOfError,
  };
};

module.exports = {
  computeStats,
};
