// Browser-based forecast model. Loaded before the dashboard in index.html.
'use strict';

const forecastCache = new WeakMap();
const HORIZON = 20;
const sigmoid = x => 1 / (1 + Math.exp(-x));

// Build momentum and volatility features from closes known on the input date.
function features(prices, i) {
  const gains = [5, 20, 60].map(k => Math.log(prices[i] / prices[i - k]));
  const returns = Array.from({length: 20}, (_, j) => Math.log(prices[i - j] / prices[i - j - 1]));
  const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
  const volatility =
      Math.sqrt(returns.reduce((sum, r) => sum + (r - mean) ** 2, 0) / returns.length);
  return [...gains, volatility];
}

// Fit a regularized logistic regression to predict whether the price goes up.
function fitDirection(samples) {
  const count = samples.length;
  const positive = samples.reduce((sum, row) => sum + row.up, 0);
  if (count < 50 || positive === 0 || positive === count) return null;
  const means = samples[0].x.map((_, j) => samples.reduce((sum, row) => sum + row.x[j], 0) / count);
  const scales = means.map(
      (mean, j) =>
          Math.sqrt(samples.reduce((sum, row) => sum + (row.x[j] - mean) ** 2, 0) / count) || 1);
  const standardize = x => [1, ...x.map((v, j) => (v - means[j]) / scales[j])];
  const train = samples.map(row => ({x: standardize(row.x), up: row.up}));
  const weights = Array(means.length + 1).fill(0);
  const predict = x => sigmoid(x.reduce((sum, v, j) => sum + v * weights[j], 0));
  for (let iteration = 0; iteration < 180; iteration++) {
    const gradient = Array(weights.length).fill(0);
    for (const row of train) {
      const error = predict(row.x) - row.up;
      row.x.forEach((v, j) => {gradient[j] += error * v});
    }
    for (let j = 0; j < weights.length; j++)
      weights[j] -= .18 * (gradient[j] / count + (j > 0 ? .08 * weights[j] : 0));
  }
  return {
    predict: x => predict(standardize(x)),
    contributions: x => standardize(x).slice(1).map((value, i) => value * weights[i + 1]),
    baseline: +(positive / count >= .5)
  };
}

// Test on spaced historical windows, then fit the model for the latest estimate.
function learn(history) {
  if (!Array.isArray(history) || history.length < 230) return null;
  if (forecastCache.has(history)) return forecastCache.get(history);
  const prices = history.map(row => row[1]);
  if (!prices.every(
          (p, i) => Number.isFinite(p) && p > 0 && (!i || history[i][0] > history[i - 1][0])))
    return null;
  const next = prices.length - 1;
  const samples = Array.from({length: next - HORIZON - 60 + 1}, (_, j) => {
    const i = j + 60;
    return {i, x: features(prices, i), up: +(prices[i + HORIZON] > prices[i])};
  });
  let tests = 0, hits = 0, baselineHits = 0;
  const firstTest = next - HORIZON - 4 * HORIZON;
  for (const row of samples.filter(
           row => row.i >= firstTest && (row.i - firstTest) % HORIZON === 0)) {
    // Each test uses only training outcomes already known on that date.
    const model = fitDirection(samples.filter(sample => sample.i + HORIZON <= row.i));
    if (!model) continue;
    hits += +(+(model.predict(row.x) >= .5) === row.up);
    baselineHits += +(model.baseline === row.up);
    tests++;
  }
  const fitted = fitDirection(samples);
  const latest = features(prices, next);
  const result = fitted ? {
    up: fitted.predict(latest),
    drivers: fitted.contributions(latest),
    tests,
    hits,
    baselineHits,
    date: history[next][0]
  } :
                          null;
  forecastCache.set(history, result);
  return result;
}
