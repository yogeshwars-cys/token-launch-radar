// Token launch radar: the model.
//
// Layer 0 decides who is in scope from the record. Layer 1 measures each category's robust centre and spread.
// Layer 2 runs two gates calibrated on protocols whose token already trades. Layer 3 encodes each protocol's
// deviation in 8 bits. Layer 4 values it with a curve fitted at runtime and two bounded corrections. Layer 5
// decides what each signal may change. Layer 6 writes a farm plan chosen by regime.
// Every constant below is a rule, never a name: no protocol is singled out anywhere in this file.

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
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

// ================================================================ Layer 0: scope from the record

const EXCLUDED_CATEGORIES = new Set(['CEX', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'Bridge', 'Canonical Bridge']);
const VERSION_MARK = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const DERIVATIVE_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)/;

export const recordsNoToken = (p: Protocol): boolean => p.gecko_id === null && p.symbol === null;
export const tokenTrades = (p: Protocol): boolean => (p.mcap_usd ?? 0) > 0 && p.tvl_usd > 0;

/** Why a protocol is left off the board, or null when it is a candidate. The watchlist's rules without its floor. */
export function scopeExclusion(p: Protocol): string | null {
  if (!recordsNoToken(p)) return 'records a token';
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return `category ${p.category}`;
  if (VERSION_MARK.test(p.name)) return 'versioned name';
  if (DERIVATIVE_WORD.test(p.name)) return 'wrapped or staked product';
  if (EXCHANGE_PREFIX.test(p.name)) return "an exchange's product";
  return null;
}

// ================================================================ small statistics

export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Linear-interpolated quantile (the common "type 7" definition). */
export function quantile(xs: number[], q: number): number {
  const s = [...xs].sort((a, b) => a - b);
  const h = (s.length - 1) * q;
  const lo = Math.floor(h);
  const hi = Math.min(lo + 1, s.length - 1);
  return s[lo]! + (h - lo) * (s[hi]! - s[lo]!);
}

const mean = (xs: number[]): number => xs.reduce((s, x) => s + x, 0) / xs.length;
const r2 = (x: number): number => Math.round(x * 100) / 100;
const r3 = (x: number): number => Math.round(x * 1000) / 1000;

// ================================================================ Layer 1: geometry

export const FEATURES = ['tvl', 'g7d', 'age', 'chains'] as const;
export type Feature = (typeof FEATURES)[number];
export type Vec = Record<Feature, number | null>;

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const d = Math.round((Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${listedAt}T00:00:00Z`)) / 86_400_000);
  return Number.isFinite(d) && d >= 0 ? d : null;
}

export function features(p: Protocol, asOf: string): Vec {
  return { tvl: p.tvl_usd > 0 ? Math.log10(p.tvl_usd) : null, g7d: p.change_7d, age: ageDays(asOf, p.listed_at), chains: p.chains.length };
}

interface Scale { centre: number; spread: number; degenerate: boolean }
const MIN_CATEGORY = 8;
const Z_CLIP = 6;

/** Median and MAD x 1.4826. When over half the values tie (MAD 0, as with one-chain protocols), the standard deviation stands in. */
function robustScale(xs: number[]): Scale {
  const centre = median(xs);
  let spread = 1.4826 * median(xs.map((x) => Math.abs(x - centre)));
  const degenerate = !(spread > 0);
  if (degenerate) spread = Math.sqrt(mean(xs.map((x) => (x - centre) ** 2)));
  return { centre, spread: spread > 0 ? spread : 1, degenerate };
}

export interface Geometry { scale: (p: Protocol, f: Feature) => Scale & { from: string }; categories: number }

/** Per category and feature, a robust centre and spread. Under 8 values, or no spread, falls back to all protocols. */
export function measureGeometry(all: { p: Protocol; v: Vec }[]): Geometry {
  const global = {} as Record<Feature, Scale>;
  const byCat = new Map<string, Partial<Record<Feature, Scale>>>();
  for (const f of FEATURES) {
    global[f] = robustScale(all.map((r) => r.v[f]).filter((x): x is number => x !== null));
    const groups = new Map<string, number[]>();
    for (const r of all) {
      const x = r.v[f];
      if (x === null || r.p.category === null) continue;
      if (!groups.has(r.p.category)) groups.set(r.p.category, []);
      groups.get(r.p.category)!.push(x);
    }
    for (const [cat, xs] of groups) {
      if (xs.length < MIN_CATEGORY) continue;
      const own = robustScale(xs);
      if (own.degenerate) continue;
      if (!byCat.has(cat)) byCat.set(cat, {});
      byCat.get(cat)![f] = own;
    }
  }
  return {
    scale: (p, f) => {
      const own = p.category === null ? undefined : byCat.get(p.category)?.[f];
      return own ? { ...own, from: p.category! } : { ...global[f], from: 'all protocols' };
    },
    categories: byCat.size,
  };
}

export function zScores(p: Protocol, v: Vec, g: Geometry): Vec {
  const z = {} as Vec;
  for (const f of FEATURES) {
    const x = v[f];
    if (x === null) { z[f] = null; continue; }
    const s = g.scale(p, f);
    z[f] = Math.max(-Z_CLIP, Math.min(Z_CLIP, (x - s.centre) / s.spread));
  }
  return z;
}

// ================================================================ Layer 2a: statistical gate

/** S: the mean of z squared over the features the record carries. */
export function unusualness(z: Vec): number {
  const zs = FEATURES.map((f) => z[f]).filter((x): x is number => x !== null);
  return zs.length ? mean(zs.map((x) => x * x)) : 0;
}

/** Trust in the 7-day move: an unusual protocol's one-week jump counts for less. */
export const trust = (s: number): number => 1 / (1 + Math.max(0, s - 1));

// ================================================================ Layer 2b: semantic gate

const GENERIC = new Set(['finance', 'protocol', 'capital', 'network', 'labs', 'dao', 'money', 'fi', 'market', 'markets', 'the']);

/** Character trigrams of the name with generic words dropped and the rest run together, padded by one space. */
export function nameGrams(name: string): Map<string, number> {
  const core = name.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !GENERIC.has(w)).join('');
  const s = ` ${core} `;
  const grams = new Map<string, number>();
  for (let i = 0; i + 3 <= s.length; i++) grams.set(s.slice(i, i + 3), (grams.get(s.slice(i, i + 3)) ?? 0) + 1);
  return grams;
}

export function cosine(a: Map<string, number>, b: Map<string, number>): number {
  let dot = 0, na = 0, nb = 0;
  for (const [k, x] of a) { na += x * x; dot += x * (b.get(k) ?? 0); }
  for (const x of b.values()) nb += x * x;
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

const tokenKey = (p: Protocol): string => (p.gecko_id ?? p.symbol ?? '').toLowerCase();

// ================================================================ Layer 3: deviation code

/** Two bit planes per feature: bit 2i is "z > 0", bit 2i+1 is "|z| > 1". A null feature sets neither. */
export function deviationCode(z: Vec): number {
  let code = 0;
  FEATURES.forEach((f, i) => {
    const x = z[f];
    if (x === null) return;
    if (x > 0) code |= 1 << (2 * i);
    if (Math.abs(x) > 1) code |= 1 << (2 * i + 1);
  });
  return code;
}

const bitOf = (code: number, i: number, plane: 0 | 1): boolean => ((code >> (2 * i + plane)) & 1) === 1;
/** -1, 0 or +1 for a feature: beyond one robust spread below, within, or above. */
export const level = (code: number, f: Feature): -1 | 0 | 1 => {
  const i = FEATURES.indexOf(f);
  return !bitOf(code, i, 1) ? 0 : bitOf(code, i, 0) ? 1 : -1;
};

export const hamming = (a: number, b: number): number => {
  let x = a ^ b, n = 0;
  while (x) { n += x & 1; x >>= 1; }
  return n;
};

/** The code in plain words: a size or age word, then the motion. A move only counts when its sign agrees with the week. */
export function archetype(code: number, g: number | null): string {
  const size = level(code, 'tvl'), age = level(code, 'age');
  const raw = level(code, 'g7d');
  const move = raw > 0 && (g ?? 0) > 0 ? 1 : raw < 0 && (g ?? 0) < 0 ? -1 : 0;
  const first = size > 0 ? 'large' : size < 0 ? 'small' : age > 0 ? 'old' : age < 0 ? 'new' : 'mid-size';
  const motion = move > 0 ? 'surging' : move < 0 ? 'shrinking' : 'steady';
  return `${first} and ${motion}`;
}

// ================================================================ Layer 4: value

export interface Fit { a: number; b: number; n: number; sd: number; p25: number; p75: number; residuals: number[] }

function ols(xs: number[], ys: number[]): { a: number; b: number } {
  const mx = mean(xs), my = mean(ys);
  let sxy = 0, sxx = 0;
  xs.forEach((x, i) => { sxy += (x - mx) * (ys[i]! - my); sxx += (x - mx) ** 2; });
  const b = sxy / sxx;
  return { a: my - b * mx, b };
}

const curveX = (p: Protocol): number => Math.log10(p.tvl_usd);
const curveY = (p: Protocol): number => Math.log(p.mcap_usd! / p.tvl_usd);

/** Ordinary least squares of ln(mcap/tvl) on log10(tvl) over the protocols whose token trades. */
export function fitCurve(ref: Protocol[]): Fit {
  const xs = ref.map(curveX), ys = ref.map(curveY);
  const { a, b } = ols(xs, ys);
  const residuals = ys.map((y, i) => y - (a + b * xs[i]!));
  const sd = Math.sqrt(mean(residuals.map((r) => r * r)));
  return { a, b, n: xs.length, sd, p25: quantile(residuals, 0.25), p75: quantile(residuals, 0.75), residuals };
}

export const curveValue = (fit: { a: number; b: number }, tvl: number): number => tvl * Math.exp(fit.a + fit.b * Math.log10(tvl));
export const momentum = (g: number | null, c: number): number => Math.exp(0.5 * c * Math.tanh((g ?? 0) / 15));
export const AGE_CAP_DAYS = 1095;
export const timeWithNoToken = (days: number | null): number => (days === null ? 1 : 1 + (0.35 * Math.min(days, AGE_CAP_DAYS)) / AGE_CAP_DAYS);

/**
 * Leave-one-out check of what was left out. For each traded protocol, refit without it and measure |log error| of
 * its multiple: the curve alone, the curve plus category offsets (shrunk toward 0 with k = 5), and the curve plus the
 * mean residual of its 3 code look-alikes. The page reports the medians, so the choice is measured, not asserted.
 */
export function leaveOneOut(ref: Protocol[], codes: number[]): { curve: number; category: number; lookalike: number } {
  const errs = { curve: [] as number[], category: [] as number[], lookalike: [] as number[] };
  ref.forEach((p, i) => {
    const rest = ref.filter((_, j) => j !== i);
    const restCodes = codes.filter((_, j) => j !== i);
    const f = ols(rest.map(curveX), rest.map(curveY));
    const res = rest.map((q) => curveY(q) - (f.a + f.b * curveX(q)));
    const e = curveY(p) - (f.a + f.b * curveX(p));
    errs.curve.push(Math.abs(e));
    const same = res.filter((_, j) => rest[j]!.category === p.category);
    const offset = same.reduce((s, r) => s + r, 0) / (same.length + 5);
    errs.category.push(Math.abs(e - offset));
    const near = rest.map((q, j) => ({ j, d: hamming(codes[i]!, restCodes[j]!), t: Math.abs(curveX(q) - curveX(p)) }))
      .sort((x, y) => x.d - y.d || x.t - y.t).slice(0, 3);
    errs.lookalike.push(Math.abs(e - mean(near.map((n) => res[n.j]!))));
  });
  return { curve: r3(median(errs.curve)), category: r3(median(errs.category)), lookalike: r3(median(errs.lookalike)) };
}

// ================================================================ Layer 6: farm plans by regime

interface ChainCost { chain: string; low: number; high: number; mid: number }
const COST_TIERS: [string[], number, number][] = [
  [['Ethereum'], 3, 15],
  [['Base', 'Arbitrum', 'Optimism', 'Unichain', 'Polygon'], 0.01, 0.1],
  [['Solana'], 0.001, 0.01],
  [['Binance', 'BSC', 'BNB Chain'], 0.05, 0.2],
  [['Avalanche'], 0.05, 0.3],
];

export function chainCost(chain: string): ChainCost {
  const tier = COST_TIERS.find(([names]) => names.includes(chain));
  const [low, high] = tier ? [tier[1], tier[2]] : [0.05, 0.5];
  return { chain, low, high, mid: (low + high) / 2 };
}

/** The cheapest chain the protocol lists, by estimated cost per transaction. */
export function cheapestChain(chains: string[]): ChainCost {
  const costs = (chains.length ? chains : ['Ethereum']).map(chainCost);
  return costs.reduce((best, c) => (c.mid < best.mid ? c : best));
}

type Action = 'vault' | 'liquidity' | 'lending' | 'rwa' | 'trading' | 'chain' | 'product';
const ACTION_OF: Record<string, Action> = {
  'Risk Curators': 'vault', 'Onchain Capital Allocator': 'vault', Yield: 'vault', 'Yield Aggregator': 'vault', 'Basis Trading': 'vault',
  Dexs: 'liquidity', 'Liquidity Manager': 'liquidity',
  Lending: 'lending', CDP: 'lending', 'Uncollateralized Lending': 'lending',
  RWA: 'rwa',
  Derivatives: 'trading', 'Prediction Market': 'trading',
  Chain: 'chain', 'Staking Pool': 'chain',
};
export function actionOf(category: string | null): Action {
  if (category === null) return 'product';
  return ACTION_OF[category] ?? (/BTC/.test(category) ? 'chain' : 'product');
}

/** Transactions: on entry, per week while holding, and on exit; and hands-on minutes for each. */
const ACTION_SHAPE: Record<Action, { entryTx: number; weeklyTx: number; exitTx: number; entryMin: number; weeklyMin: number }> = {
  vault: { entryTx: 2, weeklyTx: 0.5, exitTx: 1, entryMin: 20, weeklyMin: 5 },
  liquidity: { entryTx: 3, weeklyTx: 3, exitTx: 2, entryMin: 30, weeklyMin: 15 },
  lending: { entryTx: 3, weeklyTx: 0.5, exitTx: 2, entryMin: 30, weeklyMin: 10 },
  rwa: { entryTx: 2, weeklyTx: 0, exitTx: 1, entryMin: 60, weeklyMin: 5 },
  trading: { entryTx: 2, weeklyTx: 3, exitTx: 1, entryMin: 20, weeklyMin: 20 },
  chain: { entryTx: 3, weeklyTx: 2, exitTx: 2, entryMin: 40, weeklyMin: 15 },
  product: { entryTx: 2, weeklyTx: 1, exitTx: 1, entryMin: 20, weeklyMin: 10 },
};

export type Regime = 'surging' | 'shrinking' | 'steady';
export const regimeOf = (z: Vec, g: number | null): Regime =>
  (z.g7d ?? 0) > 1 && (g ?? 0) > 0 ? 'surging' : (z.g7d ?? 0) < -1 && (g ?? 0) < 0 ? 'shrinking' : 'steady';

/** The longer it has run with no token, the shorter the hold. Unknown age plans the middle hold. */
export const holdWeeks = (days: number | null): number => (days === null ? 8 : days < 183 ? 12 : days < 548 ? 8 : 6);
const POSITION: Record<Regime, number> = { surging: 250, steady: 1000, shrinking: 500 };

export function usd(x: number): string {
  if (x >= 1e9) return `$${(x / 1e9).toFixed(2)}B`;
  if (x >= 1e6) return `$${(x / 1e6).toFixed(1)}M`;
  if (x >= 1e4) return `$${Math.round(x / 1e3)}K`;
  if (x >= 100) return `$${Math.round(x).toLocaleString('en-US')}`;
  if (x >= 1) return `$${x.toFixed(2)}`;
  if (x >= 0.01) return `$${x.toFixed(2)}`;
  return 'under $0.01';
}
const txCost = (c: ChainCost): string => (c.high <= 0.01 ? 'under $0.01' : `$${c.low < 1 ? c.low.toFixed(2) : c.low}-${c.high < 1 ? c.high.toFixed(2) : c.high}`);
const hm = (min: number): string => (min < 60 ? `${Math.round(min)} min` : `${r2(min / 60)} h`);

export interface FarmStep { text: string; cost_usd: number; minutes: number; tag: string }
export interface FarmPlan { steps: FarmStep[]; cost_usd: number; hours: number; weeks: number; wait_weeks: number; chain: ChainCost; position_usd: number; action: Action; regime: Regime }

export function farmPlan(p: Protocol, days: number | null, z: Vec, flags: { outlier: boolean; link: Link | null }): FarmPlan {
  const regime = regimeOf(z, p.change_7d);
  const action = actionOf(p.category);
  const shape = ACTION_SHAPE[action];
  const chain = cheapestChain(p.chains);
  const weeks = holdWeeks(days);
  const wait = regime === 'shrinking' ? 2 : 0;
  const size = POSITION[regime];
  const per = chain.mid;
  const est = `est. ${txCost(chain)} a transaction on ${chain.chain}`;
  const steps: FarmStep[] = [];
  const add = (tag: string, cost: number, minutes: number, text: string): void => {
    steps.push({ tag, cost_usd: r2(cost), minutes, text: `${text} Cost: ${cost === 0 ? '$0' : cost < 0.01 ? `under $0.01 of gas (${est})` : `about ${usd(cost)} of gas (${est})`}. Time: ${hm(minutes)}.` });
  };

  if (flags.link) {
    add('lineage', 0, 15, `Check whether ${flags.link.name}'s token (${flags.link.symbol}) already covers this product: the names match closely, so a deposit here may only earn that existing token's rewards, not a new launch.`);
  }
  const moveNote = flags.outlier && p.change_7d !== null
    ? ` Its 7-day TVL move of ${p.change_7d > 0 ? '+' : ''}${Math.round(p.change_7d).toLocaleString('en-US')}% is far outside its category's range; confirm it is not one large deposit before acting.`
    : '';
  add('first', 0, 10, `Check ${p.name}'s official site and social accounts for a points programme and any token announcement. The snapshot records no token, which is not proof that none exists.${moveNote}`);

  if (wait) {
    add('wait', 0, 10, `Wait two weeks before entering: TVL fell ${Math.abs(p.change_7d ?? 0).toFixed(1)}% in 7 days, more than usual for its category (z ${(z.g7d ?? 0).toFixed(1)}). Enter only if TVL holds steady (within 5%) across both weekly checks; otherwise skip it.`);
  }

  const entryCost = shape.entryTx * per;
  const entryText: Record<Action, string> = {
    vault: `Bridge stablecoins to ${chain.chain} and deposit ${usd(size)} into ${p.name}'s main stablecoin vault (approve and deposit, ${shape.entryTx} transactions).`,
    liquidity: `Bridge to ${chain.chain} and provide ${usd(size)} of liquidity in ${p.name}'s deepest main pool, split across both assets (${shape.entryTx} transactions with approvals).`,
    lending: `Supply ${usd(size)} of a major stablecoin or ETH on ${p.name} (${chain.chain}), then borrow 20% of the limit so the position stays far from liquidation (${shape.entryTx} transactions).`,
    rwa: `Complete ${p.name}'s KYC or onboarding, which takes 1-5 days, then subscribe at the minimum the issuer allows on ${chain.chain}, at most ${usd(size)} if you choose (${shape.entryTx} transactions).`,
    trading: `Bridge ${usd(size)} to ${chain.chain}, deposit margin on ${p.name}, and place one small trade to confirm the account is tracked (${shape.entryTx} transactions).`,
    chain: `Bridge ${usd(size)} to ${chain.chain} through the official bridge, then use ${p.name}'s main app or delegate to a validator it lists (${shape.entryTx} transactions).`,
    product: `Bridge ${usd(size)} to ${chain.chain} and make a first real use of ${p.name}'s main product (${shape.entryTx} transactions).`,
  };
  add('entry', entryCost, action === 'rwa' ? shape.entryMin + 30 : shape.entryMin, entryText[action]);

  const weeklyTx = shape.weeklyTx * weeks;
  const recurring: Record<Action, string> = {
    vault: `Re-deposit or top up the vault every 2 weeks for ${weeks} weeks (${Math.round(weeklyTx)} transactions), so the position shows steady activity.`,
    liquidity: `Keep the position in range and make ${shape.weeklyTx} small swaps a week for ${weeks} weeks (${Math.round(weeklyTx)} transactions).`,
    lending: `Every 2 weeks for ${weeks} weeks, check the health factor and top up collateral or claim rewards (${Math.round(weeklyTx)} transactions).`,
    rwa: `Hold the subscription for ${weeks} weeks; check the position page monthly. No transactions while holding.`,
    trading: `Place ${shape.weeklyTx} small trades a week for ${weeks} weeks (${Math.round(weeklyTx)} transactions), sized well under your margin.`,
    chain: `Use the app ${shape.weeklyTx} times a week for ${weeks} weeks (${Math.round(weeklyTx)} transactions): swaps, deposits or claims on ${chain.chain}.`,
    product: `Use the product once a week for ${weeks} weeks (${Math.round(weeklyTx)} transactions).`,
  };
  add('recurring', weeklyTx * per, shape.weeklyMin * weeks, recurring[action]);

  const tvl = usd(p.tvl_usd);
  if (regime === 'surging') {
    add('review', 0, 5 * weeks, `Review weekly: TVL is rising faster than usual for its category (${tvl} now, +${(p.change_7d ?? 0).toFixed(1)}% in 7 days, z +${(z.g7d ?? 0).toFixed(1)}): keep the position at ${usd(size)} and stop topping up if TVL falls two weeks running.`);
  } else if (regime === 'shrinking') {
    add('review', 0, 5 * weeks, `Set an exit trigger: leave if TVL drops 20% below its level on your entry day (it is ${tvl} today). Check it weekly.`);
  } else {
    add('review', 0, 10 * Math.ceil(weeks / 4), `Once every 4 weeks, check the points page and TVL (${tvl} today). Keep a log of wallet, dates and transactions.`);
  }

  const exitCost = shape.exitTx * per;
  const exitText: Record<Action, string> = {
    vault: 'Withdraw from the vault',
    liquidity: 'Remove liquidity and swap back',
    lending: 'Repay the borrow in full, then withdraw the supply',
    rwa: 'Redeem at the issuer (redemption can take several days)',
    trading: 'Close positions and withdraw margin',
    chain: 'Undelegate or withdraw and bridge back',
    product: 'Withdraw what you deposited',
  };
  add('exit', exitCost, 20, `${exitText[action]} after week ${weeks}. Risks: smart-contract failure, withdrawal delays or queues, and a token that never launches. Size the position so losing it all is acceptable. Educational, not financial advice.`);

  const cost = r2(steps.reduce((s, x) => s + x.cost_usd, 0));
  const minutes = steps.reduce((s, x) => s + x.minutes, 0);
  return { steps, cost_usd: cost, hours: Math.round(minutes / 6) / 10, weeks, wait_weeks: wait, chain, position_usd: size, action, regime };
}

// ================================================================ the radar

export interface Link { slug: string; name: string; symbol: string; sim: number }

export interface Row {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  watchlist: boolean;
  implied_value_usd: number;
  value_low_usd: number;
  value_high_usd: number;
  value: { base: number; multiple: number; momentum: number; trust: number; time: number };
  z: Vec;
  scale_from: Record<Feature, string>;
  unusualness: number;
  outlier: boolean;
  link: Link | null;
  code: number;
  archetype: string;
  regime: Regime;
  lookalikes: { slug: string; name: string; symbol: string; distance: number; multiple: number }[];
  high_conviction: boolean;
  conviction_misses: string[];
  farm_steps: string[];
  farm: { cost_usd: number[]; minutes: number[]; tags: string[] };
  farm_cost_usd: number;
  farm_hours: number;
  farm_weeks: number;
  farm_wait_weeks: number;
  farm_chain: string;
  farm_tx_cost: string;
  farm_position_usd: number;
}

export interface Radar {
  rows: Row[];
  traded: { slug: string; name: string; symbol: string; category: string | null; tvl_usd: number; mcap_usd: number; code: number; archetype: string }[];
  stats: Record<string, unknown>;
}

export function buildRadar(snap: Snapshot): Radar {
  const all = snap.protocols.map((p) => ({ p, v: features(p, snap.as_of) }));
  const geo = measureGeometry(all);
  const withZ = all.map((r) => ({ ...r, z: zScores(r.p, r.v, geo) }));

  // Layer 0: candidates by rule; any watchlist slug the rule misses is added, never dropped
  const watch = new Set(snap.watchlist);
  const candidates = withZ.filter((r) => scopeExclusion(r.p) === null);
  const ruleCount = candidates.length;
  const added = snap.watchlist.filter((slug) => !candidates.some((r) => r.p.slug === slug));
  for (const slug of added) {
    const r = withZ.find((x) => x.p.slug === slug);
    if (r) candidates.push(r);
  }
  const reference = withZ.filter((r) => tokenTrades(r.p));

  // Layer 2a: the traded protocols' own 95th percentile is the threshold, a 5% false-alarm budget
  const sThreshold = quantile(reference.map((r) => unusualness(r.z)), 0.95);

  // Layer 2b: names compared with every protocol that records a token; threshold from chance matches across tokens
  const tokened = withZ.filter((r) => !recordsNoToken(r.p)).map((r) => ({ p: r.p, g: nameGrams(r.p.name), k: tokenKey(r.p) }));
  const chance = tokened.map((a) => tokened.reduce((m, b) => (b.k !== a.k ? Math.max(m, cosine(a.g, b.g)) : m), 0));
  const nameThreshold = quantile(chance, 0.95);

  // Layers 3 and 4
  const fit = fitCurve(reference.map((r) => r.p));
  const refCodes = reference.map((r) => deviationCode(r.z));
  const loo = leaveOneOut(reference.map((r) => r.p), refCodes);
  const lowFactor = Math.exp(fit.p25), highFactor = Math.exp(fit.p75);

  const rows = candidates.map((r) => {
    const s = unusualness(r.z);
    const c = trust(s);
    const outlier = s >= sThreshold;
    const g = nameGrams(r.p.name);
    let link: Link | null = null;
    for (const t of tokened) {
      const sim = cosine(g, t.g);
      if (sim >= nameThreshold && (link === null || sim > link.sim)) link = { slug: t.p.slug, name: t.p.name, symbol: t.p.symbol ?? t.p.gecko_id ?? '?', sim: r3(sim) };
    }
    const code = deviationCode(r.z);
    const lookalikes = reference.map((q, j) => ({ q, d: hamming(code, refCodes[j]!), t: Math.abs((r.v.tvl ?? 0) - (q.v.tvl ?? 0)) }))
      .sort((x, y) => x.d - y.d || x.t - y.t).slice(0, 3)
      .map(({ q, d }) => ({ slug: q.p.slug, name: q.p.name, symbol: q.p.symbol ?? '', distance: d, multiple: r3(q.p.mcap_usd! / q.p.tvl_usd) }));
    const base = curveValue(fit, r.p.tvl_usd);
    const m = momentum(r.p.change_7d, c);
    const A = timeWithNoToken(r.v.age);
    const implied = Math.max(1, Math.round(base * m * A));

    // Layer 5: high conviction needs independent signals to agree
    const misses: string[] = [];
    if (r.p.tvl_usd < snap.floor_usd) misses.push(`TVL under the ${usd(snap.floor_usd)} floor`);
    if (r.p.change_7d === null || r.p.change_7d < 0) misses.push(r.p.change_7d === null ? '7-day change unreported' : '7-day TVL falling');
    if (outlier) misses.push('statistical outlier');
    if (link) misses.push(`linked to ${link.symbol}`);
    if (r.v.age === null || r.v.age < 183) misses.push(r.v.age === null ? 'age unknown' : 'tracked under 6 months');

    const plan = farmPlan(r.p, r.v.age, r.z, { outlier, link });
    const scaleFrom = {} as Record<Feature, string>;
    for (const f of FEATURES) scaleFrom[f] = geo.scale(r.p, f).from;
    return {
      rank: 0, slug: r.p.slug, name: r.p.name, category: r.p.category, chains: r.p.chains, tvl_usd: r.p.tvl_usd,
      change_7d: r.p.change_7d, age_days: r.v.age, watchlist: watch.has(r.p.slug),
      implied_value_usd: implied, value_low_usd: Math.max(1, Math.round(implied * lowFactor)), value_high_usd: Math.max(1, Math.round(implied * highFactor)),
      value: { base: Math.round(base), multiple: r3(base / r.p.tvl_usd), momentum: r3(m), trust: Math.round(c * 1e6) / 1e6, time: r3(A) },
      z: Object.fromEntries(FEATURES.map((f) => [f, r.z[f] === null ? null : r2(r.z[f]!)])) as Vec,
      scale_from: scaleFrom, unusualness: r2(s), outlier, link, code, archetype: archetype(code, r.p.change_7d), regime: plan.regime, lookalikes,
      high_conviction: misses.length === 0, conviction_misses: misses,
      farm_steps: plan.steps.map((x) => x.text),
      farm: { cost_usd: plan.steps.map((x) => x.cost_usd), minutes: plan.steps.map((x) => x.minutes), tags: plan.steps.map((x) => x.tag) },
      farm_cost_usd: plan.cost_usd, farm_hours: plan.hours, farm_weeks: plan.weeks, farm_wait_weeks: plan.wait_weeks,
      farm_chain: plan.chain.chain, farm_tx_cost: txCost(plan.chain), farm_position_usd: plan.position_usd,
    } satisfies Row;
  });

  // Rank: value descending, ties by TVL, then slug
  rows.sort((x, y) => y.implied_value_usd - x.implied_value_usd || y.tvl_usd - x.tvl_usd || (x.slug < y.slug ? -1 : 1));
  rows.forEach((row, i) => { row.rank = i + 1; });

  const traded = reference.map((r, j) => ({
    slug: r.p.slug, name: r.p.name, symbol: r.p.symbol ?? r.p.gecko_id ?? '', category: r.p.category,
    tvl_usd: r.p.tvl_usd, mcap_usd: r.p.mcap_usd!, code: refCodes[j]!, archetype: archetype(refCodes[j]!, r.p.change_7d),
  }));

  const stats = {
    as_of: snap.as_of, source: snap.source, floor_usd: snap.floor_usd, protocols: snap.protocols.length,
    watchlist: snap.watchlist.length, rule_rows: ruleCount, added_from_watchlist: added, board_rows: rows.length,
    reference: reference.length, tokened: tokened.length, geometry_categories: geo.categories,
    fit: { a: fit.a, b: fit.b, n: fit.n, sd: r2(fit.sd), low: r2(lowFactor), high: r2(highFactor) },
    loo, s_threshold: r2(sThreshold), name_threshold: r3(nameThreshold),
    outliers: rows.filter((x) => x.outlier).length, links: rows.filter((x) => x.link).length,
    high_conviction: rows.filter((x) => x.high_conviction).length, age_unknown: rows.filter((x) => x.age_days === null).length,
    lowest_watch_rank: Math.max(...rows.filter((x) => x.watchlist).map((x) => x.rank)),
  };
  return { rows, traded, stats };
}

// ================================================================ the gate's shape, checked before anything is written

export function gateIssue(rows: Row[], snap: Snapshot): string | null {
  if (rows.length < 100 || rows.length > 4000) return `${rows.length} rows: the board holds 100 to 4,000`;
  const known = new Set(snap.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  for (const [i, r] of rows.entries()) {
    if (!known.has(r.slug)) return `${r.slug} is not in the snapshot`;
    if (seen.has(r.slug)) return `${r.slug} appears twice`;
    seen.add(r.slug);
    if (r.rank !== i + 1) return `rank ${r.rank} at position ${i + 1}`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd < 1 || r.implied_value_usd > 1e14) return `${r.slug}: implied value ${r.implied_value_usd}`;
    if (i > 0 && r.implied_value_usd > rows[i - 1]!.implied_value_usd) return `${r.slug}: value rises at rank ${r.rank}`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug}: ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) if (s.trim().length < 20 || s.trim().length > 600) return `${r.slug}: a ${s.trim().length}-character farm step`;
  }
  if (new Set(rows.map((r) => r.implied_value_usd)).size < 2) return 'every implied value is the same';
  const missing = snap.watchlist.filter((s) => !seen.has(s));
  return missing.length ? `watchlist not covered: ${missing.join(', ')}` : null;
}
