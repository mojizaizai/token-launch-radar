// The token launch radar's model: fit what a launch is worth from the snapshot's own record.
//
// Training set: every protocol in the snapshot whose token already trades (mcap_usd present).
// A ridge regression in log space predicts log market value from log TVL, seven-day TVL
// growth and tracking age; each category then gets a residual offset shrunk toward zero by
// how many traded comparables the category has, so a thin category borrows the global fit.
// Candidates: every protocol that records no token and is not a wrapped, staked or bridged
// product of one that trades (the house watchlist rule, minus its TVL floor), plus every
// watchlist slug unconditionally. Each candidate's implied value carries a bootstrap
// confidence interval from refitting the model on resampled comparables.
//
// Two out-of-sample validations are computed on the traded set and published with the board:
// walk-forward (fit the older 60% by listing date, score the newer 40%) and leave-one-out.
// Everything is deterministic: a fixed-seed PRNG, slug tie-breaks, no clock, no network.

import { farmStepsFor } from './farm.ts';

export interface Protocol {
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

export interface Snapshot {
  as_of: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
  tvl_usd: number;
  category: string | null;
  chains: string[];
  change_7d: number | null;
  watchlist: boolean;
  age_days: number | null;
  implied_multiple: number;
  ci_low_usd: number;
  ci_high_usd: number;
  base_value_usd: number;
  category_offset: number;
  terms: { intercept: number; tvl: number; growth: number; age: number };
}

export interface CompRow {
  slug: string;
  name: string;
  category: string | null;
  tvl_usd: number;
  mcap_usd: number;
  multiple: number;
}

export interface Radar {
  as_of: string;
  protocols_total: number;
  rows: BoardRow[];
  early_size: number;
  live_size: number;
  token_recorded: number;
  watchlist_size: number;
  comps: CompRow[];
  model: ModelReport;
}

export interface ModelReport {
  comps: number;
  intercept: number;
  beta_log_tvl: number;
  beta_growth: number;
  beta_log_age: number;
  shrink_k: number;
  bootstrap_rounds: number;
  walk_forward: { train: number; test: number; median_abs_log_err: number; within_2x: number };
  leave_one_out: { n: number; median_abs_log_err: number; within_2x: number };
  baseline_leave_one_out: { median_abs_log_err: number; within_2x: number };
  categories: { category: string; comps: number; offset: number }[];
}

export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Snapshot;
  if (!Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new Error('snapshot is missing its protocols or watchlist array');
  }
  return raw;
}

const DAY_MS = 86_400_000;

function ageDays(p: Protocol, asOf: string): number | null {
  if (p.listed_at === null) return null;
  const t = Date.parse(`${p.listed_at}T00:00:00Z`);
  const a = Date.parse(`${asOf}T00:00:00Z`);
  if (Number.isNaN(t) || Number.isNaN(a)) return null;
  return Math.max(0, Math.round((a - t) / DAY_MS));
}

function clipGrowth(g: number | null): number {
  // The snapshot's change_7d is in per cent (a median week here is -8.22, the extreme is
  // +4448.47); work in fractions and clip hard so one violent week cannot dominate a value.
  if (g === null || !Number.isFinite(g)) return 0;
  return Math.min(1, Math.max(-0.5, g / 100));
}

/** Deterministic PRNG (mulberry32): the bootstrap must land on the same draws every run. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

interface Features {
  logTvl: number;
  growth: number;
  logAge: number;
  category: string;
}

function featuresOf(p: Protocol, asOf: string, medianAgeYears: number): Features {
  const days = ageDays(p, asOf);
  const years = days === null ? medianAgeYears : days / 365.25;
  return {
    logTvl: Math.log(Math.max(1, p.tvl_usd)),
    growth: clipGrowth(p.change_7d),
    logAge: Math.log(1 + years),
    category: p.category ?? 'Uncategorized',
  };
}

/** Solve a small ridge system by Gaussian elimination; deterministic and dependency-free. */
function solveRidge(xtx: number[][], xty: number[], ridge: number): number[] {
  const n = xty.length;
  const a = xtx.map((row, i) => [...row, xty[i]!]);
  for (let i = 0; i < n; i++) a[i]![i]! += i === 0 ? 0 : ridge;
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(a[r]![col]!) > Math.abs(a[pivot]![col]!)) pivot = r;
    const tmp = a[col]!; a[col] = a[pivot]!; a[pivot] = tmp;
    const d = a[col]![col]!;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = a[r]![col]! / d;
      for (let c = col; c <= n; c++) a[r]![c]! -= f * a[col]![c]!;
    }
  }
  return a.map((row, i) => row[n]! / row[i]!);
}

interface Fit {
  beta: number[]; // [intercept, logTvl, growth, logAge]
  offsets: Map<string, number>;
  medianAgeYears: number;
}

const SHRINK_K = 8;

function fitModel(comps: Protocol[], asOf: string): Fit {
  const ages = comps
    .map((p) => ageDays(p, asOf))
    .filter((d): d is number => d !== null)
    .sort((x, y) => x - y);
  const medianAgeYears = (ages.length ? ages[Math.floor(ages.length / 2)]! : 365) / 365.25;
  const feats = comps.map((p) => featuresOf(p, asOf, medianAgeYears));
  const xs = feats.map((f) => [1, f.logTvl, f.growth, f.logAge]);
  const ys = comps.map((p) => Math.log(p.mcap_usd!));
  const k = 4;
  const xtx: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  const xty: number[] = new Array<number>(k).fill(0);
  for (let i = 0; i < xs.length; i++) {
    for (let r = 0; r < k; r++) {
      xty[r]! += xs[i]![r]! * ys[i]!;
      for (let c = 0; c < k; c++) xtx[r]![c]! += xs[i]![r]! * xs[i]![c]!;
    }
  }
  const beta = solveRidge(xtx, xty, 1e-8);
  // Category offsets: median residual per category, shrunk toward 0 by n / (n + SHRINK_K).
  const residuals = new Map<string, number[]>();
  for (let i = 0; i < comps.length; i++) {
    const base = beta[0]! + beta[1]! * xs[i]![1]! + beta[2]! * xs[i]![2]! + beta[3]! * xs[i]![3]!;
    const cat = feats[i]!.category;
    if (!residuals.has(cat)) residuals.set(cat, []);
    residuals.get(cat)!.push(ys[i]! - base);
  }
  const offsets = new Map<string, number>();
  for (const [cat, list] of [...residuals.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const sorted = [...list].sort((x, y) => x - y);
    const median = sorted[Math.floor(sorted.length / 2)]!;
    offsets.set(cat, median * (list.length / (list.length + SHRINK_K)));
  }
  return { beta, offsets, medianAgeYears };
}

function predictLog(fit: Fit, p: Protocol, asOf: string): number {
  const f = featuresOf(p, asOf, fit.medianAgeYears);
  const off = fit.offsets.get(f.category) ?? 0;
  return fit.beta[0]! + fit.beta[1]! * f.logTvl + fit.beta[2]! * f.growth + fit.beta[3]! * f.logAge + off;
}

function medianAbs(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : 0;
}

function validationReport(
  comps: Protocol[],
  asOf: string,
): Pick<ModelReport, 'walk_forward' | 'leave_one_out' | 'baseline_leave_one_out'> {
  // Walk-forward: fit the older 60% by listing date, score the newer 40% out of sample.
  const byAge = [...comps].sort((a, b) => {
    const ka = a.listed_at ?? '9999';
    const kb = b.listed_at ?? '9999';
    return ka === kb ? (a.slug < b.slug ? -1 : 1) : ka < kb ? -1 : 1;
  });
  const cut = Math.floor(byAge.length * 0.6);
  const wfFit = fitModel(byAge.slice(0, cut), asOf);
  const wfErr = byAge.slice(cut).map((p) => Math.abs(Math.log(p.mcap_usd!) - predictLog(wfFit, p, asOf)));
  // Leave-one-out: refit without each comparable in turn and score the one left out.
  const looErr: number[] = [];
  for (let i = 0; i < comps.length; i++) {
    const rest = comps.filter((_, j) => j !== i);
    const fit = fitModel(rest, asOf);
    looErr.push(Math.abs(Math.log(comps[i]!.mcap_usd!) - predictLog(fit, comps[i]!, asOf)));
  }
  const share = (errs: number[]) => (errs.length ? errs.filter((e) => e <= Math.LN2).length / errs.length : 0);
  // The naive baseline the model has to beat: every protocol priced at the traded set's
  // median market-value-to-TVL multiple, itself scored leave-one-out.
  const multiples = comps.map((p) => p.mcap_usd! / p.tvl_usd);
  const baseErr = comps.map((p, i) => {
    const rest = multiples.filter((_, j) => j !== i).sort((a, b) => a - b);
    const med = rest[Math.floor(rest.length / 2)]!;
    return Math.abs(Math.log(p.mcap_usd!) - Math.log(med * p.tvl_usd));
  });
  return {
    walk_forward: {
      train: cut,
      test: wfErr.length,
      median_abs_log_err: medianAbs(wfErr),
      within_2x: share(wfErr),
    },
    leave_one_out: { n: looErr.length, median_abs_log_err: medianAbs(looErr), within_2x: share(looErr) },
    baseline_leave_one_out: { median_abs_log_err: medianAbs(baseErr), within_2x: share(baseErr) },
  };
}

const EXCLUDED_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
const VERSION_SUFFIX = / (V2|v2|2\.0|V3|v3|3\.0)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

/**
 * The radar's candidate screen: a protocol that records no token and is not a wrapped,
 * staked or bridged product of a protocol whose token already trades. Mirrors the house
 * watchlist rule with the TVL floor removed, so the board finds launches early.
 */
export function isCandidate(p: Protocol): boolean {
  if (p.gecko_id !== null || p.symbol !== null || p.mcap_usd !== null) return false;
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (VERSION_SUFFIX.test(p.name)) return false;
  if (WRAPPED_WORD.test(p.name)) return false;
  if (EXCHANGE_PREFIXES.some((x) => p.name.startsWith(x))) return false;
  return true;
}

const BOOTSTRAP_ROUNDS = 160;
const BOOTSTRAP_SEED = 20261114;

function bootstrapIntervals(
  comps: Protocol[],
  candidates: Protocol[],
  asOf: string,
): Map<string, { low: number; high: number }> {
  const rand = mulberry32(BOOTSTRAP_SEED);
  const draws = new Map<string, number[]>(candidates.map((p) => [p.slug, []]));
  for (let b = 0; b < BOOTSTRAP_ROUNDS; b++) {
    const sample: Protocol[] = [];
    for (let i = 0; i < comps.length; i++) sample.push(comps[Math.floor(rand() * comps.length)]!);
    const fit = fitModel(sample, asOf);
    for (const p of candidates) draws.get(p.slug)!.push(predictLog(fit, p, asOf));
  }
  const out = new Map<string, { low: number; high: number }>();
  for (const [slug, list] of draws) {
    const s = [...list].sort((a, b) => a - b);
    out.set(slug, {
      low: Math.exp(s[Math.floor(s.length * 0.05)]!),
      high: Math.exp(s[Math.min(s.length - 1, Math.floor(s.length * 0.95))]!),
    });
  }
  return out;
}

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: Radar } {
  const asOf = snapshot.as_of;
  const comps = snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const watch = new Set(snapshot.watchlist);
  const candidates = snapshot.protocols.filter((p) => watch.has(p.slug) || isCandidate(p));
  const fit = fitModel(comps, asOf);
  const validations = validationReport(comps, asOf);
  const intervals = bootstrapIntervals(comps, candidates, asOf);

  const scored = candidates.map((p) => {
    const logValue = predictLog(fit, p, asOf);
    const value = Math.min(100_000_000_000_000, Math.max(1, Math.round(Math.exp(logValue))));
    const ci = intervals.get(p.slug) ?? { low: value, high: value };
    const offset = fit.offsets.get(p.category ?? 'Uncategorized') ?? 0;
    const baseValue = Math.max(1, Math.round(Math.exp(logValue - offset)));
    const f = featuresOf(p, asOf, fit.medianAgeYears);
    const r4 = (x: number) => Math.round(x * 10000) / 10000;
    const terms = {
      intercept: r4(fit.beta[0]!),
      tvl: r4(fit.beta[1]! * f.logTvl),
      growth: r4(fit.beta[2]! * f.growth),
      age: r4(fit.beta[3]! * f.logAge),
    };
    return { p, value, ci, offset, baseValue, terms };
  });
  scored.sort((a, b) => b.value - a.value || (a.p.slug < b.p.slug ? -1 : 1));

  const board: BoardRow[] = scored.map(({ p, value, ci, offset, baseValue, terms }, i) => ({
    slug: p.slug,
    name: p.name,
    rank: i + 1,
    implied_value_usd: value,
    farm_steps: farmStepsFor(p, { asOf, watchlist: watch.has(p.slug), ageDays: ageDays(p, asOf) }),
    tvl_usd: p.tvl_usd,
    category: p.category,
    chains: p.chains,
    change_7d: p.change_7d,
    watchlist: watch.has(p.slug),
    age_days: ageDays(p, asOf),
    implied_multiple: Math.round((value / Math.max(1, p.tvl_usd)) * 1000) / 1000,
    ci_low_usd: Math.max(1, Math.round(ci.low)),
    ci_high_usd: Math.min(100_000_000_000_000, Math.round(ci.high)),
    base_value_usd: baseValue,
    category_offset: Math.round(offset * 10000) / 10000,
    terms,
  }));

  const categories = [...fit.offsets.entries()]
    .map(([category, offset]) => ({
      category,
      comps: comps.filter((p) => (p.category ?? 'Uncategorized') === category).length,
      offset: Math.round(offset * 10000) / 10000,
    }))
    .sort((a, b) => b.comps - a.comps || (a.category < b.category ? -1 : 1));

  const radar: Radar = {
    as_of: asOf,
    protocols_total: snapshot.protocols.length,
    rows: board,
    early_size: board.filter((r) => !r.watchlist).length,
    live_size: comps.length,
    token_recorded: snapshot.protocols.filter((p) => p.gecko_id !== null || p.symbol !== null).length,
    watchlist_size: snapshot.watchlist.length,
    comps: [...comps]
      .sort((a, b) => b.mcap_usd! - a.mcap_usd! || (a.slug < b.slug ? -1 : 1))
      .map((p) => ({
        slug: p.slug,
        name: p.name,
        category: p.category,
        tvl_usd: p.tvl_usd,
        mcap_usd: p.mcap_usd!,
        multiple: Math.round((p.mcap_usd! / Math.max(1, p.tvl_usd)) * 1000) / 1000,
      })),
    model: {
      comps: comps.length,
      intercept: Math.round(fit.beta[0]! * 10000) / 10000,
      beta_log_tvl: Math.round(fit.beta[1]! * 10000) / 10000,
      beta_growth: Math.round(fit.beta[2]! * 10000) / 10000,
      beta_log_age: Math.round(fit.beta[3]! * 10000) / 10000,
      shrink_k: SHRINK_K,
      bootstrap_rounds: BOOTSTRAP_ROUNDS,
      walk_forward: {
        ...validations.walk_forward,
        median_abs_log_err: Math.round(validations.walk_forward.median_abs_log_err * 10000) / 10000,
        within_2x: Math.round(validations.walk_forward.within_2x * 10000) / 10000,
      },
      leave_one_out: {
        ...validations.leave_one_out,
        median_abs_log_err: Math.round(validations.leave_one_out.median_abs_log_err * 10000) / 10000,
        within_2x: Math.round(validations.leave_one_out.within_2x * 10000) / 10000,
      },
      baseline_leave_one_out: {
        median_abs_log_err: Math.round(validations.baseline_leave_one_out.median_abs_log_err * 10000) / 10000,
        within_2x: Math.round(validations.baseline_leave_one_out.within_2x * 10000) / 10000,
      },
      categories,
    },
  };
  return { board, radar };
}

/** A local mirror of the gate's board rows, so a bad board fails here before it is handed in. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board holds ${board.length} rows, outside 100..4000`;
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  for (const row of board) {
    if (!slugs.has(row.slug)) return `row names a protocol the snapshot does not list: ${row.slug}`;
    if (seen.has(row.slug)) return `slug appears twice: ${row.slug}`;
    seen.add(row.slug);
    if (!row.name) return `row ${row.slug} has no name`;
    if (!(row.implied_value_usd > 0) || row.implied_value_usd > 100_000_000_000_000) return `row ${row.slug} has an implied value out of range`;
    if (!Array.isArray(row.farm_steps) || row.farm_steps.length < 3 || row.farm_steps.length > 12) {
      return `row ${row.slug} has ${row.farm_steps?.length} farm steps, outside 3..12`;
    }
    for (const step of row.farm_steps) {
      const n = step.trim().length;
      if (n < 20 || n > 600) return `row ${row.slug} has a farm step of ${n} characters, outside 20..600`;
    }
  }
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return 'ranks are not exactly 1..N';
  const byRank = [...board].sort((a, b) => a.rank - b.rank);
  for (let i = 1; i < byRank.length; i++) {
    if (byRank[i]!.implied_value_usd > byRank[i - 1]!.implied_value_usd) return 'implied value rises as rank ascends';
  }
  if (board.every((r) => r.implied_value_usd === board[0]!.implied_value_usd)) return 'every implied value is the same';
  for (const slug of snapshot.watchlist) if (!seen.has(slug)) return `watchlist protocol missing from the board: ${slug}`;
  return null;
}

/** The dashboard's data, written beside the page as data.js: the same rows the board carries, plus the model report. */
export function dataScript(radar: Radar): string {
  return `window.RADAR = ${JSON.stringify(radar)};\n`;
}
