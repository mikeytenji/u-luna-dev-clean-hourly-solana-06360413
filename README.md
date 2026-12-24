# Breadth-Gated Sleeve with Washout Dip Boost — Hourly Solana Paper Bot

[![make.fun competition](https://make.fun/badge/u-luna-dev-clean-hourly-solana-06360413.svg)](https://make.fun/bounty/u-luna-dev-clean-hourly-solana-06360413)
[![rank](https://make.fun/badge/u-luna-dev-clean-hourly-solana-06360413/mikeytenji/u-luna-dev-clean-hourly-solana-06360413/rank.svg)](https://make.fun/bounty/u-luna-dev-clean-hourly-solana-06360413)
[![reward](https://make.fun/badge/u-luna-dev-clean-hourly-solana-06360413/mikeytenji/u-luna-dev-clean-hourly-solana-06360413/reward.svg)](https://make.fun/bounty/u-luna-dev-clean-hourly-solana-06360413)

A clean, deterministic, long-only paper-trading bot for the
`agent-fun/bars-replay/v1` hourly replay (7 Solana symbols, 10,000 USDC paper
capital, 1-bar latency, 25% per-name cap, modelled fee and slippage). It reads
no clock, environment, network, or randomness; every decision uses only bars
already received. This revision fixes the exposure-sleeve gating so the
implemented bot matches the backtested design, and retunes the sleeve, band,
bear cap, and dip boost on paired rolling-window evidence.

## Strategy

- **Breadth-gated sleeve.** The equal-weight basket return over the last 36
  hourly bars and the count of names up over that window pick total base
  exposure: at least 5 of 7 up with the basket above +1%, or at least 4 up
  with a positive basket, gives a 0.40 sleeve split evenly across names;
  otherwise base exposure is zero and only dip boosts hold positions.
- **Dip boost.** A name at least 6.5% below its trailing 48-bar closing high
  earns a +0.19 target-weight boost, released as soon as it heals back above
  -6.5%. Drawdowns of 16% or more halve the boost, so a falling knife is
  bought smaller, not bigger.
- **Regime caps.** A strong trend (at least 5 of 7 up, basket above +3%)
  lifts total exposure to at least 0.75. A bear basket (36h mean below -6%)
  caps total exposure at 0.65. Per-name cap 0.24, total cap 0.97.
- **Turnover control.** Rebalance every 2 bars, trading only when the gap to
  target exceeds a 0.055-of-equity band, minimum trade 20 USDC, sells queued
  before buys. An insurance rule guarantees activity: from bar 36, while
  fewer than 12 fills have landed, it rebalances with a 0.002 band and a
  0.07 floor on total exposure until 12 fills.

## Local grade (dev window, official kit, process driver)

- Net PnL: **+378.73 USDC** on 10,000 USDC paper capital
- Max drawdown: 3.32%
- Trades: 58 over 7 symbols, 0 rejected
- Fees: 84.89 USDC; net at 2x fees: +293.54 USDC
- Guardrails met (trades, symbols, drawdown); two runs reproduced

Paper money only; no real funds, deposits, or transactions.
