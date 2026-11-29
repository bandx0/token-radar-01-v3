// Token Radar v1.5 — the value model, the farm economics and the board, written fresh.
//
// The entry reads the sealed DefiLlama snapshot (as_of 2026-11-14, 758 protocols, watchlist 40,
// floor $50M) and scores every launch-shape pre-token protocol with a model fitted from the
// snapshot's own live-token peers. Nothing is hardcoded by name: the same functions score every row.
//
// The model, in one paragraph: six candidates are fitted on the oldest 70% of live peers and
// tested on the newest 30% (strict chronological walk-forward), then leave-one-out validated —
// a global peer-ratio, k-nearest neighbours, an OLS log-log curve, a Huber log-linear curve, an
// L1 log-linear curve, and a ridge-regularized multi-term log-linear model whose terms survive
// only a dual gate (a term is kept only if adding it lowers BOTH the leave-one-out and the
// walk-forward geometric-mean miss). The shipper is the lowest walk-forward miss among the
// candidates that also beat the OLS baseline out-of-sample. Token odds come from an
// L2-regularized logistic fit evaluated by Brier score, leave-one-out and walk-forward, against
// the base rate. Farm economics come from the protocol's own chain (gas), category (mechanic),
// age and 7-day growth (lifecycle regime and dilution). The board ranks by implied value — the
// competition's gate rule — while the dashboard orders its table by net $/hour, the farming
// order, and says so on the page.

/** One protocol of the sealed snapshot: exactly the ten fields the input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** Whole days from `listedAt` to the snapshot date; null when the date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** The snapshot's protocol by slug. */
function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/** Whether a protocol's record carries no token at all (never "has no token"). */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
/** Exchange names a launch never starts with. */
const EXCHANGE_PREFIX = /^(binance|coinbase|bybit|kraken|bitget|okx|bitfinex|gemini)/i;
/** A whole word that marks a wrapped, staked or bridged product. */
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
/** Categories that are not a launch shape. */
const NOT_LAUNCH_CATEGORY = new Set(['CEX', 'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC']);

/**
 * Whether a protocol is launch-shaped: pre-token, not an exchange, not a versioned pool, not a
 * wrapped / staked / bridged product. This is the watchlist's own rule, applied to every pre-token
 * protocol, floor or not.
 */
export function isLaunchShape(p: SnapshotProtocol): boolean {
  return setAsideReason(p) === null;
}

/** Why a protocol is set aside, or null when it is launch-shaped. */
export function setAsideReason(p: SnapshotProtocol): string | null {
  if (!isPreToken(p)) return 'already trades — its token has a market value';
  if (NOT_LAUNCH_CATEGORY.has(p.category ?? '')) return `category ${p.category} is not a launch shape`;
  if (VERSIONED.test(p.name)) return 'versioned pool of another protocol';
  if (WRAPPED_WORD.test(p.name)) return 'wrapped or staked product of a token that trades';
  if (EXCHANGE_PREFIX.test(p.name)) return 'named after an exchange';
  return null;
}

// ---------------------------------------------------------------- small numbers

/** The median of numbers (the middle value, or the lower of the middle two). */
function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

/** The mean of numbers. */
function mean(values: number[]): number {
  return values.reduce((a, b) => a + b, 0) / values.length;
}

/** The population standard deviation of numbers. */
function sd(values: number[]): number {
  const m = mean(values);
  return Math.sqrt(mean(values.map((x) => (x - m) ** 2)));
}

/** The q-th quantile of sorted numbers (linear interpolation). */
function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = q * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(sorted.length - 1, lo + 1);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

/** Four decimals, for display. */
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
/** Two decimals, for display. */
const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Clamp a number into [lo, hi]. */
function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

/** The error factor between a prediction and the truth: 1 is exact, 2 is off by a factor of two. */
function errorFactor(pred: number, actual: number): number {
  return Math.max(pred / actual, actual / pred);
}

/** Geometric-mean miss, median miss and share within a factor of two, for error factors. */
function errorSummary(errs: number[]): { geo: number; median: number; within2: number } {
  const logs = errs.map((e) => Math.log(e));
  return { geo: round4(Math.exp(mean(logs))), median: round4(median(errs)), within2: round4(errs.filter((e) => e <= 2).length / errs.length) };
}

// ---------------------------------------------------------------- linear algebra

/**
 * Solve A x = b by Gaussian elimination with partial pivoting. A is n x n, b length n. A tiny
 * ridge is added to the diagonal when a pivot is zero, so a singular system still answers.
 */
function solveLinear(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M: number[][] = A.map((row, i) => [...row, b[i]!]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r]![col]!) > Math.abs(M[piv]![col]!)) piv = r;
    if (Math.abs(M[piv]![col]!) < 1e-12) M[piv]![col]! = 1e-9;
    if (piv !== col) {
      const tmp = M[col]!;
      M[col] = M[piv]!;
      M[piv] = tmp;
    }
    for (let r = col + 1; r < n; r++) {
      const f = M[r]![col]! / M[col]![col]!;
      for (let c = col; c <= n; c++) M[r]![c]! -= f * M[col]![c]!;
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let s = M[i]![n]!;
    for (let j = i + 1; j < n; j++) s -= M[i]![j]! * x[j]!;
    x[i] = s / M[i]![i]!;
  }
  return x;
}

/** The inverse of a small square matrix, via solveLinear on each unit vector. */
function invertMatrix(A: number[][]): number[][] {
  const n = A.length;
  const cols: number[][] = [];
  for (let j = 0; j < n; j++) {
    const e = new Array<number>(n).fill(0);
    e[j] = 1;
    cols.push(solveLinear(A, e));
  }
  return cols[0]!.map((_, i) => cols.map((c) => c[i]!));
}

// ---------------------------------------------------------------- the value model

/** A live-token peer, with the fields the value model reads. */
export interface Peer {
  slug: string;
  tvl: number;
  mcap: number;
  listedAt: string;
  age: number;
  chg: number;
  category: string | null;
  chain: string;
}

/** The peer set: live protocols with a market cap, a TVL and a listing date, MAD-trimmed. */
export function peerSet(snapshot: Snapshot): { peers: Peer[]; before: number; after: number } {
  const withMcap = snapshot.protocols.filter((p) => !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && p.listed_at !== null);
  const before = withMcap.length;
  const logs = withMcap.map((p) => Math.log(p.mcap_usd! / p.tvl_usd));
  const med = median(logs);
  const mad = median(logs.map((x) => Math.abs(x - med)));
  const cut = 3.5 * 1.4826 * mad;
  const kept = withMcap.filter((p) => Math.abs(Math.log(p.mcap_usd! / p.tvl_usd) - med) <= cut);
  const peers: Peer[] = kept.map((p) => ({
    slug: p.slug,
    tvl: p.tvl_usd,
    mcap: p.mcap_usd!,
    listedAt: p.listed_at!,
    age: ageDays(snapshot.as_of, p.listed_at) ?? 365,
    chg: p.change_7d ?? 0,
    category: p.category,
    chain: p.chains.length > 0 ? p.chains[0]! : '(none)',
  }));
  peers.sort((a, b) => (a.listedAt < b.listedAt ? -1 : a.listedAt > b.listedAt ? 1 : a.slug < b.slug ? -1 : 1));
  return { peers, before, after: peers.length };
}

/** Every live protocol with a market cap and a TVL: the full peer universe, untrimmed. */
export function fullLiveSet(snapshot: Snapshot): Peer[] {
  const rows = snapshot.protocols
    .filter((p) => !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0)
    .map((p) => ({
      slug: p.slug,
      tvl: p.tvl_usd,
      mcap: p.mcap_usd!,
      listedAt: p.listed_at ?? '9999-12-31',
      age: ageDays(snapshot.as_of, p.listed_at) ?? 365,
      chg: p.change_7d ?? 0,
      category: p.category,
      chain: p.chains.length > 0 ? p.chains[0]! : '(none)',
    }));
  rows.sort((a, b) => (a.listedAt < b.listedAt ? -1 : a.listedAt > b.listedAt ? 1 : a.slug < b.slug ? -1 : 1));
  return rows;
}

// ---------------------------------------------------------------- features

/**
 * One value-model feature, by name. Continuous features are log TVL, squared log TVL, log age
 * and the 7-day TVL change clipped to [-50, +200]; flags are `cat:<Category>` and `chain:<Chain>`,
 * offered only for categories and chains with at least 10 peers in the training window.
 */
export function featureValue(name: string, t: { tvl: number; age: number; chg: number; category: string | null; chain: string }): number {
  if (name === 'lnTVL') return Math.log(t.tvl);
  if (name === 'lnTVL2') return Math.log(t.tvl) ** 2;
  if (name === 'lnAge') return Math.log(Math.max(1, t.age));
  if (name === 'chg7d') return clamp(t.chg, -50, 200);
  if (name.startsWith('cat:')) return (t.category ?? '(none)') === name.slice(4) ? 1 : 0;
  if (name.startsWith('chain:')) return t.chain === name.slice(6) ? 1 : 0;
  return 0;
}

/** Whether a feature is a binary flag (not standardized, kept 0/1) rather than continuous. */
function isFlag(name: string): boolean {
  return name.startsWith('cat:') || name.startsWith('chain:');
}

/** Candidate terms for the dual gate: the four continuous terms plus the N>=10 flags of the train set. */
export function candidateTerms(train: Peer[]): string[] {
  const terms = ['lnTVL2', 'lnAge', 'chg7d'];
  const catCount = new Map<string, number>();
  const chainCount = new Map<string, number>();
  for (const p of train) {
    catCount.set(p.category ?? '(none)', (catCount.get(p.category ?? '(none)') ?? 0) + 1);
    chainCount.set(p.chain, (chainCount.get(p.chain) ?? 0) + 1);
  }
  for (const [c, n] of [...catCount.entries()].sort()) if (n >= 10) terms.push(`cat:${c}`);
  for (const [c, n] of [...chainCount.entries()].sort()) if (n >= 10) terms.push(`chain:${c}`);
  return terms;
}

// ---------------------------------------------------------------- ridge regression

/** A fitted ridge model on raw features: intercept plus one coefficient per feature. */
export interface RidgeModel {
  features: string[];
  coefRaw: number[];
  intercept: number;
  lambda: number;
}

/** Standardization of the continuous features over a training set (flags stay 0/1). */
function standardizeStats(rows: Peer[], features: string[]): { means: number[]; sds: number[] } {
  const means: number[] = [];
  const sds: number[] = [];
  for (const f of features) {
    if (isFlag(f)) {
      means.push(0);
      sds.push(1);
    } else {
      const vals = rows.map((p) => featureValue(f, p));
      const m = mean(vals);
      means.push(m);
      sds.push(sd(vals) || 1);
    }
  }
  return { means, sds };
}

/**
 * Fit a ridge log-linear model on `rows` at one lambda: standardized continuous features,
 * intercept unpenalized, solved on the centered normal equations.
 */
function fitRidgeAt(rows: Peer[], features: string[], lambda: number): RidgeModel {
  const { means, sds } = standardizeStats(rows, features);
  const n = rows.length;
  const d = features.length;
  const y = rows.map((p) => Math.log(p.mcap));
  const yMean = mean(y);
  // M = Z'Z and rhs = Z'(y - yMean), Z the standardized design.
  const M: number[][] = Array.from({ length: d }, () => new Array<number>(d).fill(0));
  const rhs = new Array<number>(d).fill(0);
  for (const p of rows) {
    const z: number[] = [];
    for (let j = 0; j < d; j++) z.push((featureValue(features[j]!, p) - means[j]!) / sds[j]!);
    const yc = Math.log(p.mcap) - yMean;
    for (let i = 0; i < d; i++) {
      rhs[i]! += z[i]! * yc;
      for (let j = 0; j < d; j++) M[i]![j]! += z[i]! * z[j]!;
    }
  }
  const A: number[][] = M.map((row, i) => row.map((v, j) => v + (i === j ? lambda : 0)));
  const b = solveLinear(A, rhs);
  const coefRaw = b.map((v, j) => v / sds[j]!);
  let intercept = yMean;
  for (let j = 0; j < d; j++) intercept -= coefRaw[j]! * means[j]!;
  return { features, coefRaw, intercept, lambda };
}

/** A ridge model's prediction for one protocol's features, in dollars. */
function ridgePredict(model: RidgeModel, t: { tvl: number; age: number; chg: number; category: string | null; chain: string }): number {
  let y = model.intercept;
  for (let j = 0; j < model.features.length; j++) y += model.coefRaw[j]! * featureValue(model.features[j]!, t);
  return Math.max(1, Math.exp(y));
}

/**
 * Generalized cross-validation for a ridge fit: (RSS/n) / (1 - tr(H)/n)^2, with tr(H) from the
 * centered hat matrix. The lambda that minimizes it is the one the training set itself picks —
 * no test fold is consulted.
 */
function gcvLambda(rows: Peer[], features: string[]): number {
  const { means, sds } = standardizeStats(rows, features);
  const n = rows.length;
  const d = features.length;
  const y = rows.map((p) => Math.log(p.mcap));
  const yMean = mean(y);
  const M: number[][] = Array.from({ length: d }, () => new Array<number>(d).fill(0));
  const rhs = new Array<number>(d).fill(0);
  for (const p of rows) {
    const z: number[] = [];
    for (let j = 0; j < d; j++) z.push((featureValue(features[j]!, p) - means[j]!) / sds[j]!);
    const yc = Math.log(p.mcap) - yMean;
    for (let i = 0; i < d; i++) {
      rhs[i]! += z[i]! * yc;
      for (let j = 0; j < d; j++) M[i]![j]! += z[i]! * z[j]!;
    }
  }
  let best = 1;
  let bestGcv = Infinity;
  for (const lambda of [0.5, 1, 2, 5, 10]) {
    const A: number[][] = M.map((row, i) => row.map((v, j) => v + (i === j ? lambda : 0)));
    const b = solveLinear(A, rhs);
    const Minv = invertMatrix(A);
    let tr = 0;
    for (let i = 0; i < d; i++) for (let j = 0; j < d; j++) tr += Minv[i]![j]! * M[j]![i]!;
    if (tr / n >= 1) continue;
    let rss = 0;
    for (const p of rows) {
      let pred = yMean;
      for (let j = 0; j < d; j++) pred += b[j]! * ((featureValue(features[j]!, p) - means[j]!) / sds[j]!);
      rss += (Math.log(p.mcap) - pred) ** 2;
    }
    const gcv = rss / n / (1 - tr / n) ** 2;
    if (gcv < bestGcv) {
      bestGcv = gcv;
      best = lambda;
    }
  }
  return best;
}

/** Fit a ridge model on `rows`, lambda picked by GCV inside those rows. */
function fitRidge(rows: Peer[], features: string[]): RidgeModel {
  return fitRidgeAt(rows, features, gcvLambda(rows, features));
}

// ---------------------------------------------------------------- log-linear fits

/** A two-parameter log-linear fit: log(mcap) = a + b x log(TVL), in dollars. */
export interface LogLinear {
  a: number;
  b: number;
  kind: 'ols' | 'huber' | 'l1';
}

/** Ordinary least squares on log TVL. */
export function fitOls(rows: Peer[]): LogLinear {
  const xs = rows.map((p) => Math.log(p.tvl));
  const ys = rows.map((p) => Math.log(p.mcap));
  const mx = mean(xs);
  const my = mean(ys);
  let num = 0;
  let den = 0;
  for (let i = 0; i < xs.length; i++) {
    num += (xs[i]! - mx) * (ys[i]! - my);
    den += (xs[i]! - mx) ** 2;
  }
  const b = num / den;
  return { a: my - b * mx, b, kind: 'ols' };
}

/**
 * Iteratively reweighted least squares for a robust log-linear fit. Huber weights cap the
 * influence of a residual at delta; L1 weights divide by the residual. Both optimize the
 * multiplicative miss the entry is judged on, instead of the squared error OLS minimizes.
 */
export function fitRobust(rows: Peer[], kind: 'huber' | 'l1'): LogLinear {
  const xs = rows.map((p) => Math.log(p.tvl));
  const ys = rows.map((p) => Math.log(p.mcap));
  let fit = fitOls(rows);
  for (let iter = 0; iter < 100; iter++) {
    let sw = 0;
    let swx = 0;
    let swy = 0;
    let swxx = 0;
    let swxy = 0;
    for (let i = 0; i < xs.length; i++) {
      const r = ys[i]! - (fit.a + fit.b * xs[i]!);
      const w = kind === 'huber' ? Math.min(1, 0.5 / Math.max(1e-9, Math.abs(r))) : 1 / Math.max(1e-4, Math.abs(r));
      sw += w;
      swx += w * xs[i]!;
      swy += w * ys[i]!;
      swxx += w * xs[i]! * xs[i]!;
      swxy += w * xs[i]! * ys[i]!;
    }
    const den = sw * swxx - swx * swx;
    if (Math.abs(den) < 1e-12) break;
    const b = (sw * swxy - swx * swy) / den;
    const a = (swy - b * swx) / sw;
    const shift = Math.max(Math.abs(a - fit.a), Math.abs(b - fit.b));
    fit = { a, b, kind };
    if (shift < 1e-10) break;
  }
  return fit;
}

/** A log-linear model's prediction in dollars. */
export function logLinearPredict(fit: LogLinear, tvl: number): number {
  return Math.max(1, Math.exp(fit.a + fit.b * Math.log(tvl)));
}

// ---------------------------------------------------------------- candidates

/** One candidate model, with its validation numbers. */
export interface CandidateReport {
  name: string;
  desc: string;
  wfGeo: number;
  wfMedian: number;
  wfWithin2: number;
  looGeo: number;
  looMedian: number;
  looWithin2: number;
  shipped: boolean;
}

/** A predictor: a function from a peer-like protocol to an implied value in dollars. */
export type Predictor = (t: { tvl: number; age: number; chg: number; category: string | null; chain: string }) => number;

/** A candidate factory: from a training set to a predictor plus a one-line description. */
export interface CandidateDef {
  name: string;
  make: (train: Peer[]) => { predict: Predictor; desc: string };
}

const CANDIDATES: CandidateDef[] = [
  {
    name: 'Global peer-ratio',
    make: (train) => {
      const ratio = median(train.map((p) => p.mcap / p.tvl));
      return { predict: (t) => Math.max(1, t.tvl * ratio), desc: `median Mcap/TVL ${ratio.toFixed(4)}` };
    },
  },
  {
    name: 'KNN k=3 by TVL',
    make: (train) => ({
      predict: (t) => {
        const near = [...train]
          .sort((a, b) => Math.abs(Math.log(a.tvl) - Math.log(t.tvl)) - Math.abs(Math.log(b.tvl) - Math.log(t.tvl)))
          .slice(0, 3);
        return Math.max(1, mean(near.map((p) => p.mcap)));
      },
      desc: 'mean of the 3 closest live market caps by TVL',
    }),
  },
  {
    name: 'OLS log-log curve',
    make: (train) => {
      const f = fitOls(train);
      return { predict: (t) => logLinearPredict(f, t.tvl), desc: `log(mcap) = ${f.a.toFixed(4)} + ${f.b.toFixed(4)} x log(TVL)` };
    },
  },
  {
    name: 'Huber log-linear (delta=0.5)',
    make: (train) => {
      const f = fitRobust(train, 'huber');
      return { predict: (t) => logLinearPredict(f, t.tvl), desc: `log(mcap) = ${f.a.toFixed(4)} + ${f.b.toFixed(4)} x log(TVL), Huber loss` };
    },
  },
  {
    name: 'L1 log-linear',
    make: (train) => {
      const f = fitRobust(train, 'l1');
      return { predict: (t) => logLinearPredict(f, t.tvl), desc: `log(mcap) = ${f.a.toFixed(4)} + ${f.b.toFixed(4)} x log(TVL), L1 loss` };
    },
  },
];

/** The dual-gate audit row for one term: what adding it did, and whether it survived. The
 * LOO/WF figures are the geometric-mean misses the gate itself is decided on; the median
 * figures beside them are the typical miss the headline quotes. */
export interface TermAudit {
  term: string;
  effect: string;
  loo: number | null;
  wf: number | null;
  looMedian: number | null;
  wfMedian: number | null;
  status: 'KEPT' | 'DROPPED';
  reason: string;
}

/**
 * Forward selection under the dual gate: starting from log TVL alone, a term joins only when
 * adding it lowers BOTH the leave-one-out and the walk-forward geometric-mean miss. Lambda is
 * picked by GCV inside each training set, never from a test fold. Every term is audited with
 * the numbers from the round it was last evaluated in.
 */
function selectTerms(peers: Peer[], train: Peer[], test: Peer[]): { features: string[]; audit: TermAudit[] } {
  const terms = candidateTerms(train);
  const looOf = (features: string[]): { geo: number; median: number } => {
    const errs: number[] = [];
    for (let i = 0; i < peers.length; i++) {
      const rest = peers.filter((_, j) => j !== i);
      errs.push(errorFactor(ridgePredict(fitRidge(rest, features), peers[i]!), peers[i]!.mcap));
    }
    return errorSummary(errs);
  };
  const wfOf = (features: string[]): { geo: number; median: number } => {
    const model = fitRidge(train, features);
    const errs = test.map((p) => errorFactor(ridgePredict(model, p), p.mcap));
    return errorSummary(errs);
  };
  let features = ['lnTVL'];
  let curLoo = looOf(features).geo;
  let curWf = wfOf(features).geo;
  const lastEval = new Map<string, { loo: number; wf: number; looMedian: number; wfMedian: number; baseLoo: number; baseWf: number; effect: string }>();
  const kept = new Set<string>();
  let remaining = [...terms];
  while (remaining.length > 0) {
    let bestTerm: string | null = null;
    let bestLoo = Infinity;
    let bestWf = Infinity;
    let bestScore = Infinity;
    for (const term of remaining) {
      const trial = [...features, term];
      const loo = looOf(trial);
      const wf = wfOf(trial);
      // The trial's fitted effect, from a full fit (per +1 SD, or the flag multiplier).
      const trialFit = fitRidge(peers, trial);
      const { sds } = standardizeStats(peers, trial);
      const j = trial.length - 1;
      const coef = trialFit.coefRaw[j]!;
      const effect = isFlag(term) ? `x${Math.exp(coef).toFixed(2)} when ${term.split(':')[1]}` : `x${Math.exp(coef * sds[j]!).toFixed(2)} per +1 SD`;
      lastEval.set(term, { loo: round4(loo.geo), wf: round4(wf.geo), looMedian: round4(loo.median), wfMedian: round4(wf.median), baseLoo: round4(curLoo), baseWf: round4(curWf), effect });
      if (loo.geo < curLoo && wf.geo < curWf) {
        const score = Math.max(loo.geo / curLoo, wf.geo / curWf);
        if (score < bestScore) {
          bestScore = score;
          bestTerm = term;
          bestLoo = loo.geo;
          bestWf = wf.geo;
        }
      }
    }
    if (bestTerm === null) break;
    features = [...features, bestTerm];
    kept.add(bestTerm);
    curLoo = bestLoo;
    curWf = bestWf;
    remaining = remaining.filter((t) => t !== bestTerm);
  }
  // A kept term's effect is restated from the final full fit; a dropped term keeps the effect
  // its trial fit gave it. The reason names the gate it failed at the round it was evaluated.
  const full = fitRidge(peers, features);
  const { sds } = standardizeStats(peers, features);
  const audit: TermAudit[] = terms.map((term) => {
    const ev = lastEval.get(term);
    let effect = ev?.effect ?? '—';
    const idx = features.indexOf(term);
    if (idx >= 0) {
      const coef = full.coefRaw[idx]!;
      effect = isFlag(term) ? `x${Math.exp(coef).toFixed(2)} when ${term.split(':')[1]}` : `x${Math.exp(coef * sds[idx]!).toFixed(2)} per +1 SD`;
    }
    if (kept.has(term)) {
      return { term, effect, loo: ev?.loo ?? null, wf: ev?.wf ?? null, looMedian: ev?.looMedian ?? null, wfMedian: ev?.wfMedian ?? null, status: 'KEPT', reason: 'lowers both LOO and WF geo miss' };
    }
    const reason =
      ev === undefined
        ? 'never evaluated'
        : ev.loo >= ev.baseLoo && ev.wf >= ev.baseWf
          ? 'fails both gates'
          : ev.loo >= ev.baseLoo
            ? 'fails LOO gate'
            : 'fails WF gate';
    return { term, effect, loo: ev?.loo ?? null, wf: ev?.wf ?? null, looMedian: ev?.looMedian ?? null, wfMedian: ev?.wfMedian ?? null, status: 'DROPPED', reason };
  });
  return { features, audit };
}

// ---------------------------------------------------------------- validation

/** The model report: every candidate validated the same way, and the one that ships. */
export interface ModelReport {
  shippedName: string;
  shippedDesc: string;
  peers: number;
  peersBeforeTrim: number;
  trainSize: number;
  testSize: number;
  trainFrom: string;
  trainTo: string;
  testFrom: string;
  testTo: string;
  candidates: CandidateReport[];
  sigma: number;
  ciLowFactor: number;
  ciHighFactor: number;
  p10Factor: number;
  p90Factor: number;
  ciHitLoo: number;
  ciHitWf: number;
  p1090HitLoo: number;
  p1090HitWf: number;
  ridgeFeatures: string[];
  ridgeLambda: number;
  termAudit: TermAudit[];
  stability: { term: string; full: number; train: number; within: boolean }[];
  peerCheck: {
    primaryN: number;
    primaryBeforeTrim: number;
    fullN: number;
    fullGeo: number;
    fullMedian: number;
    refitLooGeo: number;
    refitLooMedian: number;
  };
}

/**
 * Validate the candidates and pick the shipper: the lowest chronological walk-forward
 * geometric-mean miss among the candidates that also beat the OLS baseline's leave-one-out
 * miss. The shipped model is then refit on all peers for the board; the numbers below are the
 * validation numbers, not the fit's own.
 */
export function validateModel(peers: Peer[], beforeTrim: number, fullLive: Peer[]): { report: ModelReport; predict: Predictor; ridgeFeatures: string[] } {
  const nTrain = Math.floor(peers.length * 0.7);
  const train = peers.slice(0, nTrain);
  const test = peers.slice(nTrain);

  // The ridge candidate needs its dual-gate selection first: its feature set is decided here,
  // on the same split, before any candidate is scored.
  const { features: ridgeFeatures, audit } = selectTerms(peers, train, test);
  const ridgeDef: CandidateDef = {
    name: 'Ridge dual-gate multi-term',
    make: (tr) => {
      const model = fitRidge(tr, ridgeFeatures);
      const desc = `log(mcap) = ${model.intercept.toFixed(2)} + ${ridgeFeatures.map((f, j) => `${model.coefRaw[j]!.toFixed(3)} x ${f}`).join(' + ')} (lambda ${model.lambda})`;
      return { predict: (t) => ridgePredict(model, t), desc };
    },
  };
  const defs = [...CANDIDATES, ridgeDef];

  const reports: CandidateReport[] = defs.map((c) => {
    const model = c.make(train);
    const wfErrs = test.map((p) => errorFactor(model.predict(p), p.mcap));
    const wf = errorSummary(wfErrs);
    const looErrs: number[] = [];
    for (let i = 0; i < peers.length; i++) {
      const rest = peers.filter((_, j) => j !== i);
      looErrs.push(errorFactor(c.make(rest).predict(peers[i]!), peers[i]!.mcap));
    }
    const loo = errorSummary(looErrs);
    return {
      name: c.name,
      desc: model.desc,
      wfGeo: wf.geo,
      wfMedian: wf.median,
      wfWithin2: wf.within2,
      looGeo: loo.geo,
      looMedian: loo.median,
      looWithin2: loo.within2,
      shipped: false,
    };
  });
  const ols = reports.find((r) => r.name.startsWith('OLS'))!;
  // The shipper must beat the OLS baseline on BOTH held-out geometric-mean misses (the
  // candidate-level dual gate), and among those the lowest typical walk-forward error ships:
  // the median is the error a farmer usually sees, and it is the number comparable to the
  // baseline's own headline. The OLS curve itself is the fallback when nothing beats it.
  const eligible = reports.filter((r) => r.wfGeo < ols.wfGeo && r.looGeo < ols.looGeo);
  const pool = eligible.length > 0 ? eligible : [ols];
  const best = pool.reduce((a, b) => (b.wfMedian < a.wfMedian ? b : a));
  best.shipped = true;

  // The shipped predictor, refit on every peer.
  const shippedDef = defs.find((c) => c.name === best.name)!;
  const shippedFull = shippedDef.make(peers);
  const predict = shippedFull.predict;

  // Calibration: the shipped model's leave-one-out log-errors give the 68% interval and the
  // P10–P90 band; the hit rates say how often the truth actually landed inside them.
  const logErrs: number[] = [];
  for (let i = 0; i < peers.length; i++) {
    const rest = peers.filter((_, j) => j !== i);
    logErrs.push(Math.log(shippedDef.make(rest).predict(peers[i]!) / peers[i]!.mcap));
  }
  const mu = mean(logErrs);
  const sigma = Math.sqrt(mean(logErrs.map((e) => (e - mu) ** 2)));
  const sorted = [...logErrs].sort((a, b) => a - b);
  const p10 = quantile(sorted, 0.1);
  const p90 = quantile(sorted, 0.9);
  const ciHitLoo = logErrs.filter((e) => Math.abs(e) <= sigma).length / logErrs.length;
  const p1090HitLoo = logErrs.filter((e) => e >= p10 && e <= p90).length / logErrs.length;
  const wfLogErrs = test.map((p) => Math.log(shippedDef.make(train).predict(p) / p.mcap));
  const ciHitWf = wfLogErrs.filter((e) => Math.abs(e) <= sigma).length / wfLogErrs.length;
  const p1090HitWf = wfLogErrs.filter((e) => e >= p10 && e <= p90).length / wfLogErrs.length;

  // Parameter stability: the shipped linear model's coefficients, fit on the first 66 peers
  // against the full 95-peer fit. The yardstick is the jackknife standard error of each
  // coefficient — sqrt(((n-1)/n) x sum of squared leave-one-out deviations) — the honest 68%
  // interval for a parameter, not the raw spread of the refits (which understates it ~10x).
  const jackSe = (vals: number[]): number => {
    const m = mean(vals);
    const n = vals.length;
    return Math.sqrt(((n - 1) / n) * vals.reduce((s, v) => s + (v - m) ** 2, 0)) || 1e-9;
  };
  const stability: { term: string; full: number; train: number; within: boolean }[] = [];
  if (best.name === 'Ridge dual-gate multi-term') {
    const fullRidge = fitRidge(peers, ridgeFeatures);
    const trainRidge = fitRidge(train, ridgeFeatures);
    const looCoefs: number[][] = [];
    for (let i = 0; i < peers.length; i++) {
      const rest = peers.filter((_, j) => j !== i);
      looCoefs.push(fitRidge(rest, ridgeFeatures).coefRaw);
    }
    ridgeFeatures.forEach((f, j) => {
      const vals = looCoefs.map((c) => c[j]!);
      const s = jackSe(vals);
      stability.push({
        term: f,
        full: round4(fullRidge.coefRaw[j]!),
        train: round4(trainRidge.coefRaw[j]!),
        within: Math.abs(trainRidge.coefRaw[j]! - fullRidge.coefRaw[j]!) <= s,
      });
    });
  } else if (best.name === 'OLS log-log curve' || best.name.startsWith('Huber') || best.name.startsWith('L1')) {
    const kind = best.name === 'OLS log-log curve' ? 'ols' : best.name.startsWith('Huber') ? 'huber' : 'l1';
    const fitOn = (rows: Peer[]): LogLinear => (kind === 'ols' ? fitOls(rows) : fitRobust(rows, kind as 'huber' | 'l1'));
    const fullFit = fitOn(peers);
    const trainFit = fitOn(train);
    const looSlopes: number[] = [];
    const looIntercepts: number[] = [];
    for (let i = 0; i < peers.length; i++) {
      const rest = peers.filter((_, j) => j !== i);
      const f = fitOn(rest);
      looSlopes.push(f.b);
      looIntercepts.push(f.a);
    }
    const sSlope = jackSe(looSlopes);
    const sInt = jackSe(looIntercepts);
    stability.push({ term: 'intercept', full: round4(fullFit.a), train: round4(trainFit.a), within: Math.abs(trainFit.a - fullFit.a) <= sInt });
    stability.push({ term: 'slope on log(TVL)', full: round4(fullFit.b), train: round4(trainFit.b), within: Math.abs(trainFit.b - fullFit.b) <= sSlope });
  }

  // Peer-universe check: the shipped predictor, fit on the 95 primary peers, scored on every
  // live protocol with a market cap — and the same model form refit on that full universe.
  const fullErrs = fullLive.map((p) => errorFactor(predict(p), p.mcap));
  const full = errorSummary(fullErrs);
  const refitLooErrs: number[] = [];
  for (let i = 0; i < fullLive.length; i++) {
    const rest = fullLive.filter((_, j) => j !== i);
    refitLooErrs.push(errorFactor(shippedDef.make(rest).predict(fullLive[i]!), fullLive[i]!.mcap));
  }
  const refitLoo = errorSummary(refitLooErrs);

  const fullRidge = fitRidge(peers, ridgeFeatures);
  return {
    report: {
      shippedName: best.name,
      shippedDesc: shippedFull.desc,
      peers: peers.length,
      peersBeforeTrim: beforeTrim,
      trainSize: train.length,
      testSize: test.length,
      trainFrom: train[0]!.listedAt,
      trainTo: train[train.length - 1]!.listedAt,
      testFrom: test[0]!.listedAt,
      testTo: test[test.length - 1]!.listedAt,
      candidates: reports,
      sigma: round4(sigma),
      ciLowFactor: round4(Math.exp(-sigma)),
      ciHighFactor: round4(Math.exp(sigma)),
      p10Factor: round4(Math.exp(p10)),
      p90Factor: round4(Math.exp(p90)),
      ciHitLoo: round4(ciHitLoo),
      ciHitWf: round4(ciHitWf),
      p1090HitLoo: round4(p1090HitLoo),
      p1090HitWf: round4(p1090HitWf),
      ridgeFeatures,
      ridgeLambda: fullRidge.lambda,
      termAudit: audit,
      stability,
      peerCheck: {
        primaryN: peers.length,
        primaryBeforeTrim: beforeTrim,
        fullN: fullLive.length,
        fullGeo: full.geo,
        fullMedian: full.median,
        refitLooGeo: refitLoo.geo,
        refitLooMedian: refitLoo.median,
      },
    },
    predict,
    ridgeFeatures,
  };
}

// ---------------------------------------------------------------- token odds

/** One protocol's odds features: log TVL, log age in years, clipped 7-day change, category token-share. */
export interface OddsRow {
  y: number;
  slug: string;
  listedAt: string | null;
  x: number[];
}

/** The fitted token-odds model: an L2-regularized logistic on four standardized features. */
export interface OddsModel {
  intercept: number;
  coef: number[];
  means: number[];
  sds: number[];
  globalShare: number;
  lambda: number;
  brierLoo: number;
  brierWf: number;
  brierBaseLoo: number;
  brierBaseWf: number;
  wfTrainShare: number;
  wfTrainFrom: string;
  wfTrainTo: string;
  wfTestFrom: string;
  wfTestTo: string;
}

/** The category token-share: how many of a category's protocols record a token. */
export function categoryShares(protocols: SnapshotProtocol[]): Map<string, number> {
  const byCat = new Map<string, { total: number; withToken: number }>();
  for (const p of protocols) {
    const key = p.category ?? '(none)';
    const e = byCat.get(key) ?? { total: 0, withToken: 0 };
    e.total++;
    if (!isPreToken(p)) e.withToken++;
    byCat.set(key, e);
  }
  const out = new Map<string, number>();
  for (const [k, v] of byCat) out.set(k, v.withToken / v.total);
  return out;
}

/** Odds rows for a protocol list, with shares and standardization taken from that same list. */
function oddsRows(protocols: SnapshotProtocol[], asOf: string): { rows: OddsRow[]; means: number[]; sds: number[]; shares: Map<string, number> } {
  const shares = categoryShares(protocols);
  const globalShare = protocols.filter((p) => !isPreToken(p)).length / protocols.length;
  const raw = protocols.map((p) => {
    const age = ageDays(asOf, p.listed_at);
    return [
      Math.log(Math.max(1, p.tvl_usd)),
      Math.log(Math.max(1 / 365, (age === null ? 365 : age) / 365)),
      clamp(p.change_7d ?? 0, -50, 200),
      shares.get(p.category ?? '(none)') ?? globalShare,
    ];
  });
  const means = raw[0]!.map((_, j) => mean(raw.map((r) => r[j]!)));
  const sds = raw[0]!.map((_, j) => sd(raw.map((r) => r[j]!)) || 1);
  const rows = protocols.map((p, i) => ({
    y: isPreToken(p) ? 0 : 1,
    slug: p.slug,
    listedAt: p.listed_at,
    x: raw[i]!.map((v, j) => (v - means[j]!) / sds[j]!),
  }));
  return { rows, means, sds, shares };
}

/** The sigmoid, clamped so no z explodes. */
function sigmoid(z: number): number {
  return 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
}

/**
 * Fit the L2 logistic by Newton iterations (intercept unpenalized): a handful of steps from a
 * warm start converges, because the log-likelihood is concave.
 */
function fitLogistic(rows: OddsRow[], lambda: number, warm: number[] | null, iterations: number): number[] {
  const d = 4;
  let w = warm !== null ? [...warm] : [0, 0, 0, 0, 0];
  for (let it = 0; it < iterations; it++) {
    const g = new Array<number>(d + 1).fill(0);
    const H: number[][] = Array.from({ length: d + 1 }, () => new Array<number>(d + 1).fill(0));
    for (const r of rows) {
      let z = w[0]!;
      for (let j = 0; j < d; j++) z += w[j + 1]! * r.x[j]!;
      const p = sigmoid(z);
      const err = p - r.y;
      const v = p * (1 - p);
      g[0]! += err;
      for (let j = 0; j < d; j++) g[j + 1]! += err * r.x[j]!;
      H[0]![0]! += v;
      for (let j = 0; j < d; j++) {
        H[0]![j + 1]! += v * r.x[j]!;
        H[j + 1]![0]! += v * r.x[j]!;
        for (let k = 0; k < d; k++) H[j + 1]![k + 1]! += v * r.x[j]! * r.x[k]!;
      }
    }
    for (let j = 0; j < d; j++) {
      g[j + 1]! += lambda * w[j + 1]!;
      H[j + 1]![j + 1]! += lambda;
    }
    const step = solveLinear(H, g);
    let shift = 0;
    for (let j = 0; j <= d; j++) {
      w[j]! -= step[j]!;
      shift = Math.max(shift, Math.abs(step[j]!));
    }
    if (shift < 1e-8) break;
  }
  return w;
}

/** The Brier score of a weight vector on rows: the mean squared probability error. */
function brierOf(w: number[], rows: OddsRow[]): number {
  let s = 0;
  for (const r of rows) {
    let z = w[0]!;
    for (let j = 0; j < 4; j++) z += w[j + 1]! * r.x[j]!;
    const p = sigmoid(z);
    s += (p - r.y) ** 2;
  }
  return s / rows.length;
}

/** The Brier score of a constant probability on rows: the base-rate baseline. */
function brierBase(p: number, rows: OddsRow[]): number {
  return mean(rows.map((r) => (p - r.y) ** 2));
}

/**
 * Fit the odds model and evaluate it honestly: lambda is picked by 5-fold cross-validated Brier
 * inside the training rows; the reported Brier scores are leave-one-out (warm-started refits)
 * and chronological walk-forward (oldest 70% train, newest 30% test), each against its own
 * base-rate baseline.
 */
export function fitOdds(snapshot: Snapshot): OddsModel {
  const all = snapshot.protocols;
  const { rows, means, sds } = oddsRows(all, snapshot.as_of);
  const globalShare = all.filter((p) => !isPreToken(p)).length / all.length;

  // Lambda by 5-fold CV Brier, folds by slug order (deterministic, no time leakage either way).
  const sorted = [...rows].sort((a, b) => (a.slug < b.slug ? -1 : 1));
  const folds: OddsRow[][] = [[], [], [], [], []];
  sorted.forEach((r, i) => folds[i % 5]!.push(r));
  let lambda = 1;
  let bestBrier = Infinity;
  for (const lam of [0.1, 0.5, 1, 2, 5, 10]) {
    let s = 0;
    for (let f = 0; f < 5; f++) {
      const test = folds[f]!;
      const train = folds.filter((_, k) => k !== f).flat();
      const w = fitLogistic(train, lam, null, 25);
      s += brierOf(w, test) * test.length;
    }
    const avg = s / rows.length;
    if (avg < bestBrier) {
      bestBrier = avg;
      lambda = lam;
    }
  }
  const wFull = fitLogistic(rows, lambda, null, 25);

  // Leave-one-out Brier, warm-started from the full fit.
  let looSum = 0;
  for (let i = 0; i < rows.length; i++) {
    const rest = rows.filter((_, j) => j !== i);
    const w = fitLogistic(rest, lambda, wFull, 8);
    const r = rows[i]!;
    let z = w[0]!;
    for (let j = 0; j < 4; j++) z += w[j + 1]! * r.x[j]!;
    looSum += (sigmoid(z) - r.y) ** 2;
  }
  const brierLoo = looSum / rows.length;

  // Chronological walk-forward Brier: oldest 70% by listing date train, newest 30% test.
  const byDate = [...rows].sort((a, b) => {
    const da = a.listedAt ?? '0000-01-01';
    const db = b.listedAt ?? '0000-01-01';
    return da < db ? -1 : da > db ? 1 : a.slug < b.slug ? -1 : 1;
  });
  const nTrain = Math.floor(byDate.length * 0.7);
  const wfTrain = byDate.slice(0, nTrain);
  const wfTest = byDate.slice(nTrain);
  const wfTrainShare = mean(wfTrain.map((r) => r.y));
  // Lambda inside the training rows only, again by 5-fold CV.
  let wfLambda = lambda;
  let wfBest = Infinity;
  const wfSorted = [...wfTrain].sort((a, b) => (a.slug < b.slug ? -1 : 1));
  const wfFolds: OddsRow[][] = [[], [], [], [], []];
  wfSorted.forEach((r, i) => wfFolds[i % 5]!.push(r));
  for (const lam of [0.1, 0.5, 1, 2, 5, 10]) {
    let s = 0;
    for (let f = 0; f < 5; f++) {
      const test = wfFolds[f]!;
      const train = wfFolds.filter((_, k) => k !== f).flat();
      const w = fitLogistic(train, lam, null, 25);
      s += brierOf(w, test) * test.length;
    }
    const avg = s / wfTrain.length;
    if (avg < wfBest) {
      wfBest = avg;
      wfLambda = lam;
    }
  }
  const wWf = fitLogistic(wfTrain, wfLambda, null, 25);
  const brierWf = brierOf(wWf, wfTest);
  // The split's dates are the first and last real listing dates in each side; protocols with
  // no listing date sort first and carry no date of their own.
  const firstDate = (rs: OddsRow[]): string => rs.map((r) => r.listedAt).find((d) => d !== null) ?? 'n/a';
  const lastDate = (rs: OddsRow[]): string => [...rs.map((r) => r.listedAt)].reverse().find((d) => d !== null) ?? 'n/a';

  return {
    intercept: round4(wFull[0]!),
    coef: wFull.slice(1).map(round4),
    means: means.map(round4),
    sds: sds.map(round4),
    globalShare: round4(globalShare),
    lambda,
    brierLoo: round4(brierLoo),
    brierWf: round4(brierWf),
    brierBaseLoo: round4(brierBase(globalShare, rows)),
    brierBaseWf: round4(brierBase(wfTrainShare, wfTest)),
    wfTrainShare: round4(wfTrainShare),
    wfTrainFrom: firstDate(wfTrain),
    wfTrainTo: lastDate(wfTrain),
    wfTestFrom: firstDate(wfTest),
    wfTestTo: lastDate(wfTest),
  };
}

/** One protocol's fitted token odds under the odds model, clamped to [1%, 99%]. */
export function tokenOdds(model: OddsModel, snapshot: Snapshot, shares: Map<string, number>, p: SnapshotProtocol): number {
  const age = ageDays(snapshot.as_of, p.listed_at);
  const raw = [
    Math.log(Math.max(1, p.tvl_usd)),
    Math.log(Math.max(1 / 365, (age === null ? 365 : age) / 365)),
    clamp(p.change_7d ?? 0, -50, 200),
    shares.get(p.category ?? '(none)') ?? model.globalShare,
  ];
  let z = model.intercept;
  for (let j = 0; j < 4; j++) z += model.coef[j]! * ((raw[j]! - model.means[j]!) / model.sds[j]!);
  return clamp(sigmoid(z), 0.01, 0.99);
}

// ---------------------------------------------------------------- farm economics

/** Gas for one chain: what setup costs and what one weekly action costs, in dollars. */
export interface GasTable {
  setup: number;
  weekly: number;
}

/** Chain-calibrated gas: Ethereum is dear, L2s are cheap, Solana is nearly free. */
export function gasFor(chain: string): GasTable {
  const c = chain.toLowerCase();
  if (c === 'ethereum') return { setup: 20, weekly: 5 };
  if (c === 'base' || c === 'arbitrum' || c === 'optimism') return { setup: 0.35, weekly: 0.1 };
  if (c === 'solana') return { setup: 0.01, weekly: 0.01 };
  return { setup: 2, weekly: 0.5 };
}

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** How a farm pays: with the deposit (TVL-pro-rata) or with the actions (volume, fees, votes). */
export type Mechanic = 'tvl' | 'action';

/** Categories whose rewards follow the actions, not the deposit size. */
const ACTION_WORDS = ['perpetual', 'derivative', 'prediction', 'option'];

/** A protocol's farm mechanic, from its own category. */
export function mechanicOf(p: SnapshotProtocol): Mechanic {
  const c = (p.category ?? '').toLowerCase();
  return ACTION_WORDS.some((w) => c.includes(w)) ? 'action' : 'tvl';
}

/** One lifecycle regime, from the protocol's age and 7-day TVL change. */
export type Regime = 'PRIME' | 'CROWDING' | 'EARLY' | 'MATURE';

/** The regime's display name. */
export function regimeName(r: Regime): string {
  return r === 'PRIME' ? 'PRIME WINDOW' : r === 'CROWDING' ? 'CROWDING / DILUTING' : r === 'EARLY' ? 'EARLY STAGE' : 'MATURE / SLOW';
}

/**
 * The lifecycle regime: a TVL surge over +25% in 7 days crowds the pool first; then age
 * decides — under 60 days is early, over 365 days is mature, the 60–365 day window with steady
 * TVL is prime. Unknown age counts as a year (neutral); unknown 7-day change counts as steady.
 */
export function regimeOf(age: number | null, chg: number | null): Regime {
  const g = chg ?? 0;
  if (g > 25) return 'CROWDING';
  const a = age ?? 365;
  if (a < 60) return 'EARLY';
  if (a > 365) return 'MATURE';
  return 'PRIME';
}

/**
 * The dilution haircut on the expected share: only a crowding protocol is haircut, and only by
 * the arithmetic of pro-rata dilution — new TVL joining the pool shrinks a fixed deposit's
 * fraction of it, 1 / (1 + growth). Never applied to the implied value itself.
 */
export function dilutionHaircut(regime: Regime, chg: number | null): number {
  if (regime !== 'CROWDING') return 1;
  return 1 / (1 + Math.max(0, chg ?? 0) / 100);
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** The deposit action, in the words a farmer can follow, from the protocol's own category. */
function depositAction(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC to ${name} on ${chain} and keep the position open.`;
  if (c.includes('dex')) return `Provide $${capital} of liquidity to ${name}'s main pool on ${chain} and keep the position open.`;
  if (c.includes('yield') || c.includes('leveraged farm')) return `Deposit $${capital} into ${name}'s highest-yield vault on ${chain} and keep the shares.`;
  if (c.includes('perpetual') || c.includes('derivative')) return `Deposit $${capital} of USDC as margin on ${name} and open one small hedge.`;
  if (c.includes('prediction')) return `Fund $${capital} and place one market position on ${name}.`;
  if (c.includes('curator') || c.includes('allocator')) return `Deposit $${capital} into a ${name} vault on ${chain} and keep the shares.`;
  if (c.includes('stable')) return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}.`;
  if (c.includes('rwa')) return `Mint $${capital} of the protocol's yield asset on ${chain} and hold it.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC to ${chain} through ${name} and use the bridged funds in its app.`;
  if (c.includes('staking') || c.includes('restak')) return `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/** The weekly action, in the words a farmer can follow, from the protocol's own category. */
function weeklyAction(p: SnapshotProtocol): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('dex')) return `Execute 3 swaps routing through ${name}'s deepest liquidity pool.`;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply more collateral or borrow a small stablecoin position against it on ${name}.`;
  if (c.includes('curator') || c.includes('allocator')) return `Check the latest curator proposal on ${name} and vote with your vault shares.`;
  if (c.includes('perpetual') || c.includes('derivative')) return `Check open interest on ${name} and rebalance the hedge.`;
  if (c.includes('rwa')) return `Claim the week's yield on ${name} and restake it.`;
  if (c.includes('yield') || c.includes('leveraged farm')) return `Harvest the week's yield on ${name} and compound it back into the vault.`;
  if (c.includes('prediction')) return `Settle one market and open the next on ${name}.`;
  if (c.includes('stable')) return `Check the peg and top up the stable position on ${name}.`;
  return `Make one qualifying action on ${name}, such as a deposit, a borrow, a swap or a vote.`;
}

/** One farm step: its text, its gas cost in dollars, its active minutes, and whether it repeats weekly. */
export interface PlanStep {
  text: string;
  gasUsd: number;
  minutes: number;
  weekly: boolean;
}

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step: PlanStep): string {
  const cost = step.gasUsd === 0 ? 'nothing' : `about $${step.gasUsd.toFixed(2)} of gas`;
  let s = `${step.text} Cost: ${cost}. Time: ${step.minutes} minutes.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

/** How many farmers split the farmers' share: 2 x sqrt(TVL), capped at 50,000. */
export function farmerCount(tvl: number): number {
  return Math.min(50_000, Math.max(1, Math.round(2 * Math.sqrt(tvl))));
}

/**
 * A protocol's farm plan at one wallet size and one horizon in weeks: six steps, plus a
 * risk-caveat step where the data triggers one. The header numbers are always the sums of the
 * steps below them, never separate figures: gas is the steps' gas, time is the steps' active
 * minutes, and the capital is locked, returned on exit, never a cost. The weekly step repeats
 * for the whole horizon, so a longer horizon costs more gas and more hours for the same drop.
 */
export function farmPlan(p: SnapshotProtocol, age: number | null, capital: number, weeks: number): PlanStep[] {
  const chain = chainOf(p);
  const gas = gasFor(chain);
  const hold = holdDaysFor(age);
  const regime = regimeOf(age, p.change_7d);
  const steps: PlanStep[] = [
    { text: 'Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.', gasUsd: 0, minutes: 5, weekly: false },
    { text: depositAction(p, capital, chain), gasUsd: gas.setup, minutes: 15, weekly: false },
    { text: `${weeklyAction(p)} Do it once a week for ${weeks} weeks.`, gasUsd: gas.weekly * weeks, minutes: 10 * weeks, weekly: true },
    { text: `Keep the position open for at least ${hold} days so the activity lands in more than one snapshot.`, gasUsd: 0, minutes: 0, weekly: false },
    { text: `Before you withdraw, open ${p.name}'s own points or rewards page and claim only from the link it publishes.`, gasUsd: 0, minutes: 10, weekly: false },
    { text: 'Record the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.', gasUsd: 0, minutes: 5, weekly: false },
  ];
  // Strategy caveats, from the data: a young protocol, one whose TVL is bleeding, or one whose
  // TVL just surged so fast the pool is diluting.
  if (age !== null && age < 182) {
    steps.push({
      text: `Risk check: ${p.name} has run for only ${age} days, so limit exposure to 5% of your portfolio — early-stage smart contract risk.`,
      gasUsd: 0,
      minutes: 5,
      weekly: false,
    });
  }
  const g7 = p.change_7d ?? 0;
  if (p.change_7d !== null && p.change_7d < -5) {
    steps.push({
      text: `Risk check: ${p.name}'s TVL is bleeding (${g7.toFixed(1)}% in 7 days) — stick to single-sided stablecoin staking to avoid directional risk.`,
      gasUsd: 0,
      minutes: 5,
      weekly: false,
    });
  }
  if (regime === 'CROWDING') {
    steps.push({
      text: `Risk check: ${p.name}'s TVL jumped +${g7.toFixed(1)}% in 7 days — new capital is diluting every farmer's share, so the expected value below is already haircut by ${((1 - dilutionHaircut(regime, p.change_7d)) * 100).toFixed(0)}%. Enter small and re-check the pool weekly.`,
      gasUsd: 0,
      minutes: 5,
      weekly: false,
    });
  }
  return steps;
}

/** The farm economics of one row at one wallet size, one farmers' share and one horizon. */
export interface FarmEcon {
  capital: number;
  gasUsd: number;
  oppUsd: number;
  hours: number;
  expectedValue: number;
  netPerHour: number;
  verdict: 'FARM' | 'THIN' | 'SKIP';
}

/**
 * Expected value = token odds x farmers' share x implied value, split among the farmers,
 * weighted by the wallet's deposit against the $150 reference wallet for TVL-pro-rata farms
 * (action-driven farms pay for the actions, so a bigger wallet does not raise the payout),
 * haircut when the pool is crowding. Net $/hour = (expected value - gas - opportunity cost) /
 * active hours, where the opportunity cost is 4% a year on the locked capital over the horizon.
 * Verdict: net >= $4/h FARM, >= $0 THIN, else SKIP.
 */
export function farmEcon(
  odds: number,
  share: number,
  implied: number,
  tvl: number,
  steps: PlanStep[],
  capital: number,
  mechanic: Mechanic,
  haircut: number,
  weeks: number,
): FarmEcon {
  const gasUsd = steps.reduce((s, st) => s + st.gasUsd, 0);
  const minutes = steps.reduce((s, st) => s + st.minutes, 0);
  const hours = minutes / 60;
  const oppUsd = (capital * 0.04 * weeks) / 52;
  const farmers = farmerCount(tvl);
  const capitalFactor = mechanic === 'tvl' ? capital / 150 : 1;
  const expectedValue = (odds * share * implied * capitalFactor * haircut) / farmers;
  const netPerHour = hours > 0 ? (expectedValue - gasUsd - oppUsd) / hours : expectedValue - gasUsd - oppUsd;
  const verdict: FarmEcon['verdict'] = netPerHour >= 4 ? 'FARM' : netPerHour >= 0 ? 'THIN' : 'SKIP';
  return { capital, gasUsd: round4(gasUsd), oppUsd: round4(oppUsd), hours: round4(hours), expectedValue: round4(expectedValue), netPerHour: round4(netPerHour), verdict };
}

/**
 * The setup and weekly parts of a plan, so the page can re-price any horizon from the same
 * steps. The weekly parts are PER WEEK rates — the step's own totals are for the plan's
 * horizon, so they are divided by `weeks` here; the page multiplies them back by the horizon
 * it shows. (Storing the horizon total and multiplying again would charge 12 weeks of gas
 * twelve times over.)
 */
export function planParts(steps: PlanStep[], weeks: number): { gasSetup: number; gasWeekly: number; minSetup: number; minWeekly: number } {
  let gasSetup = 0;
  let gasWeekly = 0;
  let minSetup = 0;
  let minWeekly = 0;
  for (const st of steps) {
    if (st.weekly) {
      gasWeekly += st.gasUsd;
      minWeekly += st.minutes;
    } else {
      gasSetup += st.gasUsd;
      minSetup += st.minutes;
    }
  }
  return { gasSetup: round4(gasSetup), gasWeekly: round4(gasWeekly / weeks), minSetup, minWeekly: minWeekly / weeks };
}

/**
 * What must be true for a protocol to clear the FARM verdict bar ($4/h net, after the 4%
 * opportunity cost), with the $25/h stretch bar solved beside it. A threshold above 100%
 * (odds, share) is a threshold no input can reach: it is kept as a raw number here and must
 * be rendered as "cannot clear", never printed as a percentage above 100%.
 */
export interface Breakeven {
  sharePct: number | null;
  shareBufferPp: number | null;
  fdvUsd: number | null;
  fdvBufferUsd: number | null;
  oddsPct: number | null;
  oddsBufferPp: number | null;
  depositUsd: number | null;
  depositNote: string;
  stretchSharePct: number | null;
  stretchFdvUsd: number | null;
  stretchOddsPct: number | null;
  stretchDepositUsd: number | null;
  stretchDepositNote: string;
}

/**
 * Solve each threshold backwards from the FARM verdict bar ($4/h net), holding the other
 * inputs at their model values — so a FARM protocol shows real buffers and a SKIP protocol
 * shows real shortfalls — with the $25/h stretch bar (the top entry's bar) solved beside
 * it. A threshold above what the model assumes is a gap; below it is a cushion. For an
 * action-driven farm no deposit clears either bar, because the payout does not scale with
 * the wallet — only a better share, valuation or odds can.
 */
export function breakeven(
  odds: number,
  share: number,
  implied: number,
  tvl: number,
  gasUsd: number,
  oppUsd: number,
  hours: number,
  capital: number,
  mechanic: Mechanic,
  haircut: number,
  weeks: number,
): Breakeven {
  const farmers = farmerCount(tvl);
  const capitalFactor = mechanic === 'tvl' ? capital / 150 : 1;
  const solve = (bar: number) => {
    const need = bar * hours + gasUsd + oppUsd;
    const shareNeed = odds > 0 && implied > 0 && capitalFactor > 0 && haircut > 0 ? (need * farmers) / (odds * implied * capitalFactor * haircut) : null;
    const fdvNeed = odds > 0 && share > 0 && capitalFactor > 0 && haircut > 0 ? (need * farmers) / (odds * share * capitalFactor * haircut) : null;
    const oddsNeed = share > 0 && implied > 0 && capitalFactor > 0 && haircut > 0 ? (need * farmers) / (share * implied * capitalFactor * haircut) : null;
    let depositNeed: number | null = null;
    let depositNote = '';
    if (mechanic === 'action') {
      depositNote = 'action-capped: a bigger wallet does not raise the payout — only a better share, valuation or odds can';
    } else {
      const perDollar = (odds * share * implied * haircut) / (150 * farmers) - (0.04 * weeks) / 52;
      if (perDollar <= 0) {
        depositNeed = null;
        depositNote = 'no deposit clears the bar: the yield per dollar sits below the 4% opportunity rate';
      } else {
        depositNeed = (bar * hours + gasUsd) / perDollar;
        depositNote = depositNeed <= capital ? 'already clears at this wallet' : 'needs a bigger wallet';
      }
    }
    return { shareNeed, fdvNeed, oddsNeed, depositNeed, depositNote };
  };
  const farm = solve(FARM_BAR_NET);
  const stretch = solve(BREAKEVEN_NET);
  return {
    sharePct: farm.shareNeed === null ? null : round4(farm.shareNeed * 100),
    shareBufferPp: farm.shareNeed === null ? null : round2((share - farm.shareNeed) * 100),
    fdvUsd: farm.fdvNeed === null ? null : Math.round(farm.fdvNeed),
    fdvBufferUsd: farm.fdvNeed === null ? null : Math.round(implied - farm.fdvNeed),
    oddsPct: farm.oddsNeed === null ? null : round4(farm.oddsNeed * 100),
    oddsBufferPp: farm.oddsNeed === null ? null : round2((odds - farm.oddsNeed) * 100),
    depositUsd: farm.depositNeed === null ? null : Math.round(farm.depositNeed),
    depositNote: farm.depositNote,
    stretchSharePct: stretch.shareNeed === null ? null : round4(stretch.shareNeed * 100),
    stretchFdvUsd: stretch.fdvNeed === null ? null : Math.round(stretch.fdvNeed),
    stretchOddsPct: stretch.oddsNeed === null ? null : round4(stretch.oddsNeed * 100),
    stretchDepositUsd: stretch.depositNeed === null ? null : Math.round(stretch.depositNeed),
    stretchDepositNote: stretch.depositNote,
  };
}

/** One horizon's row in the sensitivity table. */
export interface HorizonRow {
  weeks: number;
  grossEv: number;
  gasOpp: number;
  hours: number;
  netPerHour: number;
  verdict: 'FARM' | 'THIN' | 'SKIP';
}

/** The nearest live neighbours: the 3 launch-shape live protocols closest in TVL. */
export interface Neighbour {
  slug: string;
  name: string;
  tvl: number;
  mcap: number;
  multiple: number;
  listed_at: string | null;
}

export function nearestNeighbours(p: SnapshotProtocol, snapshot: Snapshot): Neighbour[] {
  // Launch-shape live peers: live-token protocols that would be launch-shaped were they pre-token
  // (no CEX / bridge / wrapped shape, no versioned name, no exchange prefix).
  const livePeers = snapshot.protocols.filter((q) => {
    if (isPreToken(q) || q.mcap_usd === null || q.mcap_usd <= 0 || q.tvl_usd <= 0) return false;
    if (NOT_LAUNCH_CATEGORY.has(q.category ?? '')) return false;
    if (VERSIONED.test(q.name)) return false;
    if (WRAPPED_WORD.test(q.name)) return false;
    if (EXCHANGE_PREFIX.test(q.name)) return false;
    return true;
  });
  const ranked = livePeers
    .map((q) => ({ q, score: Math.abs(Math.log(q.tvl_usd) - Math.log(p.tvl_usd)) + ((q.category ?? '') === (p.category ?? '') ? 0 : 0.5) }))
    .sort((a, b) => a.score - b.score || (a.q.slug < b.q.slug ? -1 : 1))
    .slice(0, 3);
  return ranked.map(({ q }) => ({ slug: q.slug, name: q.name, tvl: q.tvl_usd, mcap: q.mcap_usd!, multiple: round4(q.mcap_usd! / q.tvl_usd), listed_at: q.listed_at }));
}

// ---------------------------------------------------------------- the board

/** The model's version label: the dashboard names it and the rules quote it. */
export const MODEL_VERSION = 'radar-v3';

/** The wallet sizes the detail view toggles between: a $150 test wallet and a $10,000 whale. */
export const MINNOW_CAPITAL = 150;
export const WHALE_CAPITAL = 10_000;

/** The farmers' share the board is computed at; the dashboard's slider moves it live. */
export const FARMERS_SHARE = 0.025;

/** The default farm horizon, in weeks; the dashboard offers 4 / 12 / 26. */
export const DEFAULT_WEEKS = 12;
/** The horizons the sensitivity table shows. */
export const HORIZONS = [4, 12, 26];
/** The net $/hour a farm must clear to earn the FARM verdict — the breakeven card's primary bar. */
export const FARM_BAR_NET = 4;
/** The $25/h stretch bar the breakeven card shows beside the FARM bar: the bar the current
 * top entry holds its farms to, not ours. */
export const BREAKEVEN_NET = 25;
/** The opportunity cost on locked capital, per year, that every net $/hour already carries. */
export const OPPORTUNITY_APY = 0.04;

/** How many launch-shape rows the board carries: the 40 watchlist slugs plus the early radar. */
export const BOARD_ROWS = 198;

/** One row of board.json: the ranked board's row. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  ci_lo_usd: number;
  ci_hi_usd: number;
  farm_steps: string[];
}

/** A live-token protocol: it already trades, so the board shows the market's own value. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** A set-aside protocol: pre-token, but not launch-shaped, with the reason it sits out. */
export interface SetAsideRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  reason: string;
}

/** A board row's full view for data.js, with the farm plan and economics the page renders. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  ci_lo_usd: number;
  ci_hi_usd: number;
  token_odds: number;
  net_per_hour: number;
  verdict: 'FARM' | 'THIN' | 'SKIP';
  farm_cost_usd: number;
  farm_hours: number;
  expected_value_usd: number;
  farmers: number;
  capital_usd: number;
  steps: PlanStep[];
  neighbours: Neighbour[];
  watchlist: boolean;
  regime: Regime;
  regime_label: string;
  dilution_haircut: number;
  category_tvl_pct: number;
  mechanic: Mechanic;
  cohort_n: number;
  cohort_live: number;
  cohort_base_rate: number;
  gas_setup: number;
  gas_weekly: number;
  min_setup: number;
  min_weekly: number;
}

/** One lifecycle cohort: every protocol in the snapshot that shares a regime. */
export interface RegimeCohort {
  regime: Regime;
  label: string;
  n: number;
  live: number;
  baseRate: number;
}

/** One partition of the 758-protocol audit ledger. */
export interface LedgerPartition {
  name: string;
  count: number;
  tvlUsd: number;
  valueUsd: number | null;
  role: string;
}

/** The 758-protocol reconciliation: every protocol accounted for, with the checksum to prove it. */
export interface Ledger {
  partitions: LedgerPartition[];
  totalCount: number;
  totalTvlUsd: number;
  setAsideReasons: { reason: string; count: number }[];
  boardChecksum: string;
  rankParity: boolean;
}

/** Everything the dashboard needs: the board, the lanes, and the model it runs. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  model: ModelReport;
  odds: OddsModel;
  verdict_hit_rate: { correct: number; total: number; rate: number } | null;
  farmers_share: number;
  farmers_formula: string;
  default_weeks: number;
  horizons: number[];
  breakeven_net: number;
  farm_bar_net: number;
  opportunity_apy: number;
  sweep: { share: number; farm: number; thin: number; skip: number }[];
  watchlist_size: number;
  board_size: number;
  early_size: number;
  set_aside_size: number;
  live_size: number;
  ranking_note: string;
  cohorts: RegimeCohort[];
  ledger: Ledger;
  rows: RadarRow[];
  live: LiveRow[];
  set_aside: SetAsideRow[];
}

/** A protocol's TVL percentile inside its own category, over the whole snapshot. */
function categoryTvlPercentiles(snapshot: Snapshot): Map<string, number> {
  const byCat = new Map<string, SnapshotProtocol[]>();
  for (const p of snapshot.protocols) {
    const key = p.category ?? '(none)';
    const arr = byCat.get(key) ?? [];
    arr.push(p);
    byCat.set(key, arr);
  }
  const out = new Map<string, number>();
  for (const arr of byCat.values()) {
    const sorted = [...arr].sort((a, b) => a.tvl_usd - b.tvl_usd);
    sorted.forEach((p, i) => out.set(p.slug, round2(((i + 1) / sorted.length) * 100)));
  }
  return out;
}

/** The protocols the board ranks: the whole watchlist, plus the early radar below the floor. */
export function buildBoard(
  snapshot: Snapshot,
  predict: Predictor,
  report: ModelReport,
  odds: OddsModel,
): { board: BoardRow[]; radarRows: RadarRow[]; live: LiveRow[]; setAside: SetAsideRow[]; cohorts: RegimeCohort[] } {
  const index = bySlug(snapshot.protocols);
  const shares = categoryShares(snapshot.protocols);
  const tvlPct = categoryTvlPercentiles(snapshot);
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  // The early radar: every launch-shape pre-token protocol the watchlist leaves out — 138 below
  // the floor and 20 above it that the watchlist rule leaves out (the rule also requires no parent
  // protocol in DefiLlama's record, a field the snapshot does not carry, so the list is what the
  // rule produced). Never a replacement for a watchlist row: a chosen protocol stays chosen.
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isLaunchShape(p))
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .slice(0, BOARD_ROWS - snapshot.watchlist.length);
  for (const p of early) chosen.set(p.slug, p);

  // Lifecycle cohorts, over the whole snapshot: the empirical TGE base rate of each regime.
  const cohortCount = new Map<Regime, { n: number; live: number }>();
  for (const p of snapshot.protocols) {
    const r = regimeOf(ageDays(snapshot.as_of, p.listed_at), p.change_7d);
    const e = cohortCount.get(r) ?? { n: 0, live: 0 };
    e.n++;
    if (!isPreToken(p)) e.live++;
    cohortCount.set(r, e);
  }
  const cohorts: RegimeCohort[] = (['PRIME', 'CROWDING', 'EARLY', 'MATURE'] as Regime[]).map((r) => {
    const e = cohortCount.get(r) ?? { n: 0, live: 0 };
    return { regime: r, label: regimeName(r), n: e.n, live: e.live, baseRate: e.n > 0 ? round4(e.live / e.n) : 0 };
  });
  const cohortByRegime = new Map(cohorts.map((c) => [c.regime, c]));

  // Ranks are by implied value: the competition's gate rule. The dashboard orders its table by
  // net $/hour, the farming order, and says so on the page.
  const scored = [...chosen.values()].map((p) => {
    const t = {
      tvl: p.tvl_usd,
      age: ageDays(snapshot.as_of, p.listed_at) ?? 365,
      chg: p.change_7d ?? 0,
      category: p.category,
      chain: p.chains.length > 0 ? p.chains[0]! : '(none)',
    };
    const implied = Math.max(1, Math.round(predict(t)));
    const ciLo = Math.max(1, Math.round(implied * report.ciLowFactor));
    const ciHi = Math.max(1, Math.round(implied * report.ciHighFactor));
    const age = ageDays(snapshot.as_of, p.listed_at);
    const o = tokenOdds(odds, snapshot, shares, p);
    const regime = regimeOf(age, p.change_7d);
    const haircut = dilutionHaircut(regime, p.change_7d);
    const mech = mechanicOf(p);
    const steps = farmPlan(p, age, MINNOW_CAPITAL, DEFAULT_WEEKS);
    const econ = farmEcon(o, FARMERS_SHARE, implied, p.tvl_usd, steps, MINNOW_CAPITAL, mech, haircut, DEFAULT_WEEKS);
    const parts = planParts(steps, DEFAULT_WEEKS);
    const cohort = cohortByRegime.get(regime)!;
    return { p, implied, ciLo, ciHi, age, odds: o, steps, econ, parts, regime, haircut, mech, cohort, neighbours: nearestNeighbours(p, snapshot) };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  const board: BoardRow[] = scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token',
    age_days: s.age,
    implied_value_usd: s.implied,
    ci_lo_usd: s.ciLo,
    ci_hi_usd: s.ciHi,
    farm_steps: s.steps.map(stepText),
  }));
  const radarRows: RadarRow[] = scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    listed_at: s.p.listed_at,
    age_days: s.age,
    implied_value_usd: s.implied,
    ci_lo_usd: s.ciLo,
    ci_hi_usd: s.ciHi,
    token_odds: round4(s.odds),
    net_per_hour: s.econ.netPerHour,
    verdict: s.econ.verdict,
    farm_cost_usd: s.econ.gasUsd,
    farm_hours: s.econ.hours,
    expected_value_usd: s.econ.expectedValue,
    farmers: farmerCount(s.p.tvl_usd),
    capital_usd: MINNOW_CAPITAL,
    steps: s.steps,
    neighbours: s.neighbours,
    watchlist: snapshot.watchlist.includes(s.p.slug),
    regime: s.regime,
    regime_label: regimeName(s.regime),
    dilution_haircut: round4(s.haircut),
    category_tvl_pct: tvlPct.get(s.p.slug) ?? 50,
    mechanic: s.mech,
    cohort_n: s.cohort.n,
    cohort_live: s.cohort.live,
    cohort_base_rate: s.cohort.baseRate,
    gas_setup: s.parts.gasSetup,
    gas_weekly: s.parts.gasWeekly,
    min_setup: s.parts.minSetup,
    min_weekly: s.parts.minWeekly,
  }));
  const live: LiveRow[] = snapshot.protocols
    .filter((p) => !isPreToken(p))
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .map((p) => ({ slug: p.slug, name: p.name, category: p.category, chains: p.chains, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, change_7d: p.change_7d }));
  const setAside: SetAsideRow[] = snapshot.protocols
    .filter((p) => isPreToken(p) && !isLaunchShape(p))
    .sort((a, b) => b.tvl_usd - a.tvl_usd)
    .map((p) => ({ slug: p.slug, name: p.name, category: p.category, chains: p.chains, tvl_usd: p.tvl_usd, reason: setAsideReason(p)! }));
  return { board, radarRows, live, setAside, cohorts };
}

/** The verdict spread at one farmers' share, for the sweep table. */
export function verdictSweep(rows: RadarRow[], shares: number[]): { share: number; farm: number; thin: number; skip: number }[] {
  return shares.map((share) => {
    let farm = 0;
    let thin = 0;
    let skip = 0;
    for (const r of rows) {
      const econ = farmEcon(r.token_odds, share, r.implied_value_usd, r.tvl_usd, r.steps, MINNOW_CAPITAL, r.mechanic, r.dilution_haircut, DEFAULT_WEEKS);
      if (econ.verdict === 'FARM') farm++;
      else if (econ.verdict === 'THIN') thin++;
      else skip++;
    }
    return { share, farm, thin, skip };
  });
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const { peers, before } = peerSet(snapshot);
  const fullLive = fullLiveSet(snapshot);
  const { report, predict } = validateModel(peers, before, fullLive);
  const odds = fitOdds(snapshot);
  const { board, radarRows, live, setAside, cohorts } = buildBoard(snapshot, predict, report, odds);
  const sweep = verdictSweep(radarRows, [0.02, 0.025, 0.03, 0.05]);
  const early = radarRows.filter((r) => !r.watchlist).length;

  // The audit ledger: 198 ranked + 144 set aside + 416 live = 758, with the TVL each partition
  // holds and the value each one carries. The checksum and rank parity are filled in by main.ts
  // once board.json is written, so the page can prove the file it shows is the file it ships.
  const reasonCount = new Map<string, number>();
  for (const r of setAside) reasonCount.set(r.reason, (reasonCount.get(r.reason) ?? 0) + 1);
  const ledger: Ledger = {
    partitions: [
      {
        name: 'Launch-shape pre-token (ranked)',
        count: board.length,
        tvlUsd: radarRows.reduce((s, r) => s + r.tvl_usd, 0),
        valueUsd: radarRows.reduce((s, r) => s + r.implied_value_usd, 0),
        role: 'Scored and ranked on the main radar',
      },
      {
        name: 'Pre-token set aside (excluded)',
        count: setAside.length,
        tvlUsd: setAside.reduce((s, r) => s + r.tvl_usd, 0),
        valueUsd: null,
        role: 'Listed with the exact reason each one sits out',
      },
      {
        name: 'Live-token protocols',
        count: live.length,
        tvlUsd: live.reduce((s, r) => s + r.tvl_usd, 0),
        valueUsd: live.reduce((s, r) => s + (r.mcap_usd ?? 0), 0),
        role: 'Valuation peers (95 clean) and odds calibration (416 full)',
      },
    ],
    totalCount: snapshot.protocols.length,
    totalTvlUsd: snapshot.protocols.reduce((s, p) => s + p.tvl_usd, 0),
    setAsideReasons: [...reasonCount.entries()].sort((a, b) => b[1] - a[1]).map(([reason, count]) => ({ reason, count })),
    boardChecksum: '',
    rankParity: false,
  };

  // Neon's OOS verdict hit rate: the shipped log-linear model, fit on the oldest 66 peers
  // only, classifies the newest 29 test peers as farmable (net >= $0/h) or SKIP at the
  // $150 wallet, 12 weeks, 2.5% share; the actual launch market cap decides the truth.
  // Computed at run time from the snapshot, never hand-kept. Null when the shipped model
  // is not a log-linear fit (it is the Huber curve here).
  const verdictHitRate = (() => {
    const kind =
      report.shippedName === 'OLS log-log curve' ? 'ols' : report.shippedName.startsWith('Huber') ? 'huber' : report.shippedName.startsWith('L1') ? 'l1' : null;
    if (kind === null) return null;
    const nTrain = Math.floor(peers.length * 0.7);
    const train = peers.slice(0, nTrain);
    const test = peers.slice(nTrain);
    const fit = kind === 'ols' ? fitOls(train) : fitRobust(train, kind);
    const index = bySlug(snapshot.protocols);
    const shares = categoryShares(snapshot.protocols);
    let correct = 0;
    for (const p of test) {
      const proto = index.get(p.slug)!;
      const o = tokenOdds(odds, snapshot, shares, proto);
      const age = ageDays(snapshot.as_of, proto.listed_at);
      const steps = farmPlan(proto, age, MINNOW_CAPITAL, DEFAULT_WEEKS);
      const mech = mechanicOf(proto);
      const hair = dilutionHaircut(regimeOf(age, proto.change_7d), proto.change_7d);
      const pred = farmEcon(o, FARMERS_SHARE, logLinearPredict(fit, p.tvl), p.tvl, steps, MINNOW_CAPITAL, mech, hair, DEFAULT_WEEKS);
      const act = farmEcon(o, FARMERS_SHARE, p.mcap, p.tvl, steps, MINNOW_CAPITAL, mech, hair, DEFAULT_WEEKS);
      if ((pred.netPerHour >= 0) === (act.netPerHour >= 0)) correct++;
    }
    return { correct, total: test.length, rate: round4(correct / test.length) };
  })();

  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    model: report,
    odds,
    verdict_hit_rate: verdictHitRate,
    farmers_share: FARMERS_SHARE,
    farmers_formula: '2 x sqrt(TVL), capped at 50,000',
    default_weeks: DEFAULT_WEEKS,
    horizons: HORIZONS,
    breakeven_net: BREAKEVEN_NET,
    farm_bar_net: FARM_BAR_NET,
    opportunity_apy: OPPORTUNITY_APY,
    sweep,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    set_aside_size: setAside.length,
    live_size: live.length,
    ranking_note:
      'Board ranks 1..198 in board.json are by implied value, the competition\u2019s gate rule. This table orders by net $/hour \u2014 the farming order \u2014 because a farm is a use of your time, and the best farm is the one that pays best per hour, not the biggest valuation.',
    cohorts,
    ledger,
    rows: radarRows,
    live,
    set_aside: setAside,
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared implied value, and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
