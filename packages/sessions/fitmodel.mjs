/**
 * A small learned model for "will this prompt be small?", and the yardstick that decides whether
 * it beats the count table in modelfit.mjs.
 *
 * The model is a logistic regression over a dozen derived features (never prompt words). It starts
 * from weights that reproduce the built-in guess, and is pulled toward the person's own history
 * with a penalty that keeps it near that guess until there's enough data to say otherwise (a
 * Gaussian prior on the weights). About 15 numbers, fitted in milliseconds, stored in modelfit.json.
 *
 * The yardstick (evaluate) replays past prompts oldest first: each one is predicted using only the
 * prompts before it, the way the hint would have seen it, then added to what's known. It reports
 * how often a hint would have been right (precision), how many small prompts it would have caught
 * (recall), and whether its confidence means what it says (calibration, log loss, Brier).
 */
import { addOutcome, rulesP, tableP } from "./modelfit.mjs";

/** The features the model sees, by name. Every one is derived; none is text from the prompt. */
export const NAMES = ["bias", "quick", "follow", "big", "xs", "m", "l", "code", "paths1", "paths2", "context", "soon", "prevSmall", "prevBig"];

const logit = (p) => Math.log(p / (1 - p));
const sigmoid = (z) => 1 / (1 + Math.exp(-z));

/**
 * Feature vector for a prompt. `o` needs `features` and may have `context` (tokens at send),
 * `gap` (ms since the previous prompt) and `prevSmall` (true/false/null) as promptOutcomes gives them.
 */
export function vectorize(o) {
  const f = o.features;
  const ctx = Math.max(0, o.context ?? 0);
  return [
    1,
    f.group === "quick" ? 1 : 0, f.group === "follow" ? 1 : 0, f.group === "big" ? 1 : 0,
    f.size === "xs" ? 1 : 0, f.size === "m" ? 1 : 0, f.size === "l" ? 1 : 0,
    f.code ? 1 : 0, f.paths === 1 ? 1 : 0, f.paths >= 2 ? 1 : 0,
    Math.min(2, Math.log10(1 + ctx / 20_000)), // 0 at an empty context, ~1 at 200k, capped
    o.gap != null && o.gap < 120_000 ? 1 : 0, // sent within 2 minutes of the last one
    o.prevSmall === true ? 1 : 0, o.prevSmall === false ? 1 : 0,
  ];
}

/** Weights that give back the built-in guess (rulesP) for a fresh prompt: the starting point. */
export function priorWeights() {
  const base = logit(0.4);
  const w = Object.fromEntries(NAMES.map((n) => [n, 0]));
  w.bias = base;
  w.quick = logit(0.7) - base; w.follow = logit(0.45) - base; w.big = logit(0.12) - base;
  w.xs = logit(0.5) - base; w.m = logit(0.3) - base; w.l = logit(0.15) - base;
  w.code = logit(0.3) - base; w.paths2 = logit(0.3) - base;
  return NAMES.map((n) => w[n]);
}

export const predict = (w, x) => sigmoid(x.reduce((a, xi, i) => a + xi * w[i], 0));

/**
 * Fit weights to outcomes (each with `small`), starting from and pulled toward `prior`.
 * `lambda` is how strongly: the penalty is lambda/2 · |w − prior|². Plain gradient descent; the
 * problem is small and convex, so it settles in a few hundred steps.
 */
export function fitLogistic(outcomes, { prior = priorWeights(), lambda = 2, iters = 300, rate = 0.5, w0 = null } = {}) {
  const X = outcomes.map(vectorize), y = outcomes.map((o) => (o.small ? 1 : 0));
  const w = (w0 ?? prior).slice();
  const n = Math.max(1, X.length);
  for (let it = 0; it < iters; it++) {
    const g = w.map((wi, j) => lambda * (wi - prior[j]));
    for (let i = 0; i < X.length; i++) {
      const err = predict(w, X[i]) - y[i];
      for (let j = 0; j < w.length; j++) g[j] += err * X[i][j];
    }
    for (let j = 0; j < w.length; j++) w[j] -= (rate * g[j]) / (n + lambda);
  }
  return w;
}

/** What gets saved with the index: names next to weights, so an old file never mis-reads a new feature. */
export const packModel = (w, n) => ({ names: NAMES, w: w.map((x) => Math.round(x * 1000) / 1000), n });
export function unpackModel(m) {
  if (!m || !Array.isArray(m.names) || !Array.isArray(m.w)) return null;
  const at = Object.fromEntries(m.names.map((nm, i) => [nm, m.w[i]]));
  return NAMES.map((nm, i) => (typeof at[nm] === "number" ? at[nm] : priorWeights()[i]));
}

// ---- the yardstick ----

/** Ways to predict, each given the prompts seen so far. `refit` lets the logistic one skip refitting every step. */
export const PREDICTORS = {
  rules: () => ({ add() {}, p: (o) => rulesP(o.features) }),
  table: () => {
    const idx = { keys: {}, verbs: {} };
    return { add: (o) => addOutcome(idx, o), p: (o) => tableP(o.features, idx).p };
  },
  logistic: ({ lambda = 2, refitEvery = 1 } = {}) => {
    const seen = [];
    let w = priorWeights(), stale = 0;
    return {
      add(o) { seen.push(o); if (++stale >= refitEvery) { w = fitLogistic(seen, { lambda, w0: w, iters: 150 }); stale = 0; } },
      p: (o) => predict(w, vectorize(o)),
    };
  },
};

const isBig = (m) => /^claude-(opus|fable)/.test(String(m ?? ""));

/**
 * Replay `outcomes` (oldest first) through each predictor. Every prompt teaches every predictor,
 * but only prompts sent to a big model are scored, since only those can get a hint.
 * → { [name]: { n, base, logLoss, brier, flagged, right, precision, recall, bins } }
 */
export function evaluate(outcomes, { predictors = { rules: PREDICTORS.rules(), table: PREDICTORS.table(), logistic: PREDICTORS.logistic() }, threshold = 0.75, warmup = 0 } = {}) {
  const res = {};
  const rows = Object.fromEntries(Object.keys(predictors).map((k) => [k, []]));
  outcomes.forEach((o, i) => {
    for (const [k, pr] of Object.entries(predictors)) {
      if (i >= warmup && isBig(o.model)) rows[k].push({ p: Math.min(0.999, Math.max(0.001, pr.p(o))), y: o.small ? 1 : 0 });
      pr.add(o);
    }
  });
  for (const [k, r] of Object.entries(rows)) {
    const n = r.length, pos = r.filter((x) => x.y).length;
    const flagged = r.filter((x) => x.p >= threshold);
    const right = flagged.filter((x) => x.y).length;
    const bins = [[0, 0.25], [0.25, 0.5], [0.5, 0.75], [0.75, 1.01]].map(([lo, hi]) => {
      const b = r.filter((x) => x.p >= lo && x.p < hi);
      return { range: `${lo}-${Math.min(1, hi)}`, n: b.length, meanP: b.length ? b.reduce((a, x) => a + x.p, 0) / b.length : null, actual: b.length ? b.filter((x) => x.y).length / b.length : null };
    });
    res[k] = {
      n, base: n ? pos / n : null,
      logLoss: n ? -r.reduce((a, x) => a + (x.y ? Math.log(x.p) : Math.log(1 - x.p)), 0) / n : null,
      brier: n ? r.reduce((a, x) => a + (x.p - x.y) ** 2, 0) / n : null,
      flagged: flagged.length, right,
      precision: flagged.length ? right / flagged.length : null,
      recall: pos ? right / pos : null,
      bins,
      rows: r,
    };
  }
  return res;
}

/**
 * Is `a` really better than `b`, or is it noise? Paired bootstrap over the scored prompts' log
 * losses (both must come from the same evaluate run). → share of resamples where a beat b, and the
 * 90% interval of b's loss minus a's (positive = a is better).
 */
export function compare(a, b, { rounds = 2000, seed = 1 } = {}) {
  const n = Math.min(a.rows.length, b.rows.length);
  if (!n) return null;
  const ll = (x) => -(x.y ? Math.log(x.p) : Math.log(1 - x.p));
  const d = Array.from({ length: n }, (_, i) => ll(b.rows[i]) - ll(a.rows[i]));
  let s = seed >>> 0;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const means = [];
  for (let r = 0; r < rounds; r++) { let t = 0; for (let i = 0; i < n; i++) t += d[Math.floor(rnd() * n)]; means.push(t / n); }
  means.sort((x, y) => x - y);
  return { n, mean: d.reduce((x, y) => x + y, 0) / n, wins: means.filter((m) => m > 0).length / rounds, lo: means[Math.floor(rounds * 0.05)], hi: means[Math.floor(rounds * 0.95)] };
}

/** The log loss of always guessing the base rate: the bar any model has to clear to be worth anything. */
export function baselineLogLoss(base) {
  if (!base || base >= 1) return 0;
  return -(base * Math.log(base) + (1 - base) * Math.log(1 - base));
}
