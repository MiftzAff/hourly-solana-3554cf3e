// Hourly Solana trading bot — deterministic, long-only, bars-replay/v1.
//
// Design (validated cold-start on the dev kit window, see README):
//  1. Seed phase (bars 0-17): hold only the two most liquid majors,
//     SOL and WETH, ~20.8% each. The final window starts with no
//     history, so early momentum scores are noise; a defensive seed
//     avoids concentrating on that noise while staying invested.
//  2. Rotation (from bar 18, every 12 bars): rank all seven symbols
//     by a slow momentum score — log-momentum over 3/8/24 bars plus
//     an EMA(6)/EMA(18) trend term, divided by sqrt(realised vol) —
//     and hold the top 4 with a positive score (top 2 when breadth
//     is weak: at most two symbols scoring positive).
//  3. Breadth governor on exposure: target invested fraction is
//     98% when >=5 symbols score positive, 85% at 3-4, 55% below.
//  4. A 9% trailing stop from each position's peak close, checked
//     every bar after the seed phase.
//  5. No new buys in bars 69-71 of the 72-bar final window: a fill
//     there pays fees for at most two bars of exposure.
//
// Everything is a pure function of the bars received: no clock, no
// randomness, no network, so two runs produce identical action logs.

import { runBars, type BarsState, type Batch, type OrderInput } from "./vendor/makefun-bars.ts";

const SEED_SYMBOLS = ["SOL", "WETH"];
const SEED_WEIGHT = 0.20825; // per seed symbol, fraction of equity
const SEED_UNTIL = 18; // first rotation bar (tradable index)
const REBALANCE_EVERY = 12;
const TOP_K = 4;
const TRAILING_STOP = 0.09;
const MAX_WEIGHT = 0.235; // buffer under the 25% cap for fill-time drift
const MIN_BUY_USDC = 50;
const MAX_SLIPPAGE_BPS = 10_000;
const LATE_START = 69; // final window is 72 hourly bars
const LATE_END = 71;

const closes = new Map<string, number[]>();
const peakClose = new Map<string, number>();
let seeded = false;

function score(symbol: string): number {
  const h = closes.get(symbol) ?? [];
  const i = h.length - 1;
  if (i < 2) return -9;
  const c = h[i]!;
  const mom = (k: number) => {
    const kk = Math.min(k, i);
    return Math.log(c / h[i - kk]!) / Math.sqrt(kk);
  };
  let ema6 = h[0]!;
  let ema18 = h[0]!;
  for (let j = 1; j <= i; j++) {
    ema6 += (2 / 7) * (h[j]! - ema6);
    ema18 += (2 / 19) * (h[j]! - ema18);
  }
  const rets: number[] = [];
  for (let j = Math.max(1, i - 23); j <= i; j++) rets.push(Math.log(h[j]! / h[j - 1]!));
  let vol = 0.01;
  if (rets.length > 2) {
    const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
    vol = Math.sqrt(rets.reduce((a, r) => a + (r - mean) ** 2, 0) / rets.length);
  }
  vol = Math.max(vol, 0.002);
  const raw = 0.5 * mom(3) + 1.0 * mom(8) + 1.2 * mom(24) + 1.5 * (Math.log(ema6 / ema18) / 3);
  return raw / Math.sqrt(vol);
}

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  for (const bar of batch.bars) {
    const list = closes.get(bar.symbol) ?? [];
    list.push(Number(BigInt(bar.c)));
    closes.set(bar.symbol, list);
  }
  if (state.warmingUp) return [];
  const idx = state.seq - state.warmupBars;
  const symbols = state.hello.symbols.map((s) => s.symbol);
  const equity = Number(state.equity); // quote units (micro-USDC)
  const orders: OrderInput[] = [];

  if (!seeded) {
    seeded = true;
    for (const symbol of SEED_SYMBOLS) {
      if (!symbols.includes(symbol) || state.close(symbol) === null) continue;
      const notional = BigInt(Math.floor(equity * SEED_WEIGHT));
      orders.push({ side: "buy", symbol, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS });
    }
    return orders;
  }

  // Trailing stops (after the seed phase).
  const selling = new Set<string>();
  for (const [symbol, pos] of state.positions) {
    const close = state.close(symbol);
    if (close === null) continue;
    const c = Number(close);
    const peak = Math.max(peakClose.get(symbol) ?? c, c);
    peakClose.set(symbol, peak);
    if (idx >= SEED_UNTIL && c / peak - 1 <= -TRAILING_STOP) {
      orders.push({ side: "sell", symbol, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      selling.add(symbol);
      peakClose.delete(symbol);
    }
  }
  for (const symbol of [...peakClose.keys()]) {
    if (!state.positions.has(symbol)) peakClose.delete(symbol);
  }

  const isRebalance =
    idx >= SEED_UNTIL &&
    (idx === SEED_UNTIL || idx % REBALANCE_EVERY === 0) &&
    !(idx >= LATE_START && idx <= LATE_END);
  if (!isRebalance) return orders;

  const scores = new Map(symbols.map((s) => [s, score(s)]));
  const ranked = [...symbols].sort((a, b) => scores.get(b)! - scores.get(a)!);
  const breadth = symbols.filter((s) => scores.get(s)! > 0).length;
  const k = breadth <= 2 ? Math.max(1, TOP_K - 2) : TOP_K;
  const want = ranked.filter((s) => scores.get(s)! > 0).slice(0, k);

  for (const [symbol, pos] of state.positions) {
    if (!want.includes(symbol) && !selling.has(symbol)) {
      orders.push({ side: "sell", symbol, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      selling.add(symbol);
      peakClose.delete(symbol);
    }
  }

  const invest = breadth >= 5 ? 0.98 : breadth >= 3 ? 0.85 : 0.55;
  let held = 0;
  for (const [symbol, pos] of state.positions) {
    if (!selling.has(symbol)) held += Number(state.value(symbol, pos.qty));
  }
  let sellValue = 0;
  for (const [symbol, pos] of state.positions) {
    if (selling.has(symbol)) sellValue += Number(state.value(symbol, pos.qty));
  }
  // Buys fill after this reply's sells, but prices move: keep a cash buffer.
  const budget = Math.max(
    0,
    Math.min(equity * invest - held, (Number(state.cash) + sellValue) * 0.98),
  );
  const targets = want.filter((s) => state.close(s) !== null);
  if (budget > 0 && targets.length > 0) {
    const raw = new Map(targets.map((s) => [s, Math.max(scores.get(s)!, 0.01)]));
    const total = [...raw.values()].reduce((a, b) => a + b, 0);
    for (const symbol of targets) {
      const pos = state.positions.get(symbol);
      const current = pos && !selling.has(symbol) ? Number(state.value(symbol, pos.qty)) : 0;
      const room = equity * MAX_WEIGHT - current;
      const amount = Math.min((budget * raw.get(symbol)!) / total, room, Number(state.cash));
      if (amount >= MIN_BUY_USDC * 1_000_000) {
        orders.push({
          side: "buy",
          symbol,
          notional_quote_units: BigInt(Math.floor(amount)),
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
      }
    }
  }
  return orders.slice(0, state.hello.caps.max_orders_per_bar);
}

await runBars({ onBatch });
