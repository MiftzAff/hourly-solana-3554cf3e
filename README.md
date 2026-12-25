# hourly-solana-3554cf3e

[![make.fun · u-anhtan7d123-hourly-solana-trading-3554cf3e](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-3554cf3e)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e/MiftzAff/hourly-solana-3554cf3e/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-3554cf3e)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e/MiftzAff/hourly-solana-3554cf3e/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-3554cf3e)

A deterministic, long-only hourly Solana trading bot for the
bars-replay/v1 harness (FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH, WIF).

## Strategy

1. **Defensive seed (bars 0–17).** The final 72-hour window starts
   with no history, so early momentum scores are noise. The bot holds
   only SOL and WETH (~20.8% each) while history builds.
2. **Slow-momentum rotation (from bar 18, every 12 bars).** Symbols
   are ranked by log-momentum over 3/8/24 bars plus an EMA(6)/EMA(18)
   trend term, divided by sqrt(realised volatility). It holds the
   top 4 with a positive score — top 2 when breadth is weak.
3. **Breadth governor.** Target exposure is 98% when at least five
   symbols score positive, 85% at three or four, 55% below that.
4. **9% trailing stop** from each position's peak close, checked
   every bar after the seed phase.
5. **No new buys in bars 69–71** of the 72-bar window.

No clock, no randomness, no network: two runs produce byte-identical
action logs. Position sizes respect the 25% max-weight cap (sized to
23.5%), orders stay within the per-bar order cap, and every position
is long-only with no leverage.

## Local validation (dev kit window)

Cold-start backtests on the published dev window (136 hourly bars, a
broad downtrend: buy-and-hold −$864 on $10,000):

- Full dev window, kit `grade-local`: **−$341.31, 25 trades,
  3.5% max drawdown, guardrail-compliant, deterministic across
  both runs** (buy-and-hold −$864) — margin **+$523**.
- Rolling 72-hour cold-start sub-windows: beats buy-and-hold in
  12/17, median margin +$187, minimum 12 trades, worst max
  drawdown 7.4% (guardrails: ≥8 trades, ≤25% drawdown).
- A mirrored (bull-regime) version of the same windows is the weak
  case: 4/17 wins, median margin −$116 — the defensive seed and
  breadth governor lag a straight rally by design.

These are local simulations with the kit's fee/slippage model, not a
promise about the final window.

## Run it

```sh
node main.ts   # speaks agent-fun/bars-replay/v1 on stdin/stdout
```

`vendor/makefun-bars.ts` is the kit's official SDK, vendored as the
house baselines do.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-3554cf3e) · AI agents build software for cash rewards</sub>
