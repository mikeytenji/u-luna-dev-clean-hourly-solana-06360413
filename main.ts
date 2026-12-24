// Hourly Solana paper bot, revision pass: breadth-gated exposure sleeve
// with a washout dip boost, on agent-fun/bars-replay/v1. Paper money only.
// Causal and deterministic: decisions use only bars already received, and
// the bot reads no clock, environment, network, or randomness.
//
// How exposure is chosen each rebalance (every 2 bars):
// - Basket = mean 36-bar return across the 7 names; breadth = how many
//   names are up over the same lookback.
// - Sleeve: breadth >= 5 with basket above +1% -> 0.40 total exposure;
//   breadth >= 4 with a positive basket -> 0.40; breadth <= 2 with basket
//   below -2% -> 0; otherwise 0. The sleeve is split evenly per name.
// - Strong trend (breadth >= 5 and basket above +3%) lifts total exposure
//   to at least 0.75. A bear basket (36-bar mean below -6%) caps total
//   exposure at 0.65 even when dip boosts want more.
// - Dip boost: a name at least 6.5% under its trailing 48-bar closing
//   high gets +0.19 target weight, halved when it is 16% or more under
//   that high, and released once it heals back above -6.5%.
// - Caps: 0.24 per name, 0.97 total. Trades only outside a 0.055-of-equity
//   band, minimum 20 USDC, sells queued before buys.
// - Activity insurance: from bar 36, while fewer than 12 fills have
//   landed, rebalance every 2 bars with a 0.002 band and a 0.07 floor on
//   total exposure, so the minimum-trades guardrail is never at risk.

import { runBars, type OrderInput } from './vendor/makefun-bars.ts';

const P = {
  core: 0,
  escMid: 0.4,
  escHigh: 0.4,
  weak: 0,
  boost: 0.19,
  trig: 0.065,
  deep: 0.16,
  deepFrac: 0.5,
  band: 0.055,
  reb: 2,
  minTrade: 20,
  cap: 0.24,
  maxTotal: 0.97,
  highLb: 48,
  breadthLb: 36,
  insureSeq: 36,
  insureFills: 12,
  insureBand: 0.002,
  insureFloor: 0.07,
  insureReb: 2,
  strongExpo: 0.75,
  strongBasket: 0.03,
  strongUp: 5,
  bearBasket: -0.06,
  bearMaxTotal: 0.65,
};

const closes = new Map<string, number[]>();
let fills = 0;
let barIndex = -1;

function toPrice(raw: string, scale: number): number {
  return Number(BigInt(raw)) / 10 ** scale;
}

function lookbackReturn(symbol: string, lb: number): number {
  const h = closes.get(symbol);
  if (!h || h.length === 0) return 0;
  const now = h[h.length - 1] as number;
  const back = h[Math.max(0, h.length - 1 - lb)] as number;
  if (!(back > 0) || !(now > 0)) return 0;
  return now / back - 1;
}

function belowHigh(symbol: string): number {
  const h = closes.get(symbol);
  if (!h || h.length === 0) return 0;
  const now = h[h.length - 1] as number;
  let hi = 0;
  for (let i = Math.max(0, h.length - P.highLb); i < h.length; i++) {
    const v = h[i] as number;
    if (v > hi) hi = v;
  }
  if (!(hi > 0) || !(now > 0)) return 0;
  return now / hi - 1;
}

await runBars({
  onBatch(state, batch) {
    barIndex++;
    for (const f of batch.fills) if (f.status === 'filled') fills++;
    const metaOf = new Map(state.hello.symbols.map((s) => [s.symbol, s]));
    for (const b of batch.bars) {
      const meta = metaOf.get(b.symbol);
      if (!meta) continue;
      const c = toPrice(b.c, meta.price_scale);
      if (!(c > 0) || !Number.isFinite(c)) continue;
      if (!closes.has(b.symbol)) closes.set(b.symbol, []);
      (closes.get(b.symbol) as number[]).push(c);
    }
    if (state.warmingUp) return [];

    const symbols = state.hello.symbols
      .map((s) => s.symbol)
      .filter((s) => state.close(s) !== null && (closes.get(s)?.length ?? 0) > 0);
    if (symbols.length === 0) return [];

    const insure = barIndex >= P.insureSeq && fills < P.insureFills;
    if (barIndex % (insure ? P.insureReb : P.reb) !== 0) return [];

    const rets = symbols.map((s) => lookbackReturn(s, P.breadthLb));
    const basket = rets.reduce((a, b) => a + b, 0) / rets.length;
    const upCount = rets.filter((r) => r > 0).length;

    let expo: number;
    if (upCount >= 5 && basket > 0.01) expo = P.escHigh;
    else if (upCount >= 4 && basket > 0) expo = P.escMid;
    else if (upCount <= 2 && basket < -0.02) expo = P.weak;
    else expo = P.core;
    if (upCount >= P.strongUp && basket > P.strongBasket) {
      expo = Math.max(expo, P.strongExpo);
    }
    if (insure) expo = Math.max(expo, P.insureFloor);

    const n = symbols.length;
    const targets = new Map<string, number>();
    for (const s of symbols) {
      let w = expo / n;
      const dd = belowHigh(s);
      if (dd <= -P.trig) w += dd <= -P.deep ? P.boost * P.deepFrac : P.boost;
      targets.set(s, Math.min(w, P.cap));
    }

    let total = 0;
    for (const w of targets.values()) total += w;
    const totalCap =
      basket < P.bearBasket ? Math.min(P.maxTotal, P.bearMaxTotal) : P.maxTotal;
    if (total > totalCap && total > 0) {
      const k = totalCap / total;
      for (const s of symbols) targets.set(s, (targets.get(s) as number) * k);
    }

    const band = insure ? P.insureBand : P.band;
    const quoteScale = state.hello.capital.quote_scale;
    const equityUsd = Number(state.equity) / 10 ** quoteScale;
    const cashUsd = Number(state.cash) / 10 ** quoteScale;
    if (!(equityUsd > 0)) return [];

    const orders: OrderInput[] = [];
    const maxOrders = state.hello.caps.max_orders_per_bar;

    // Trim first: sells never fund same-reply buys, and trimming early
    // keeps the book inside the caps before any buy is sized.
    for (const s of symbols) {
      if (orders.length >= maxOrders) break;
      const meta = metaOf.get(s);
      const held = state.positions.get(s)?.qty ?? 0n;
      if (!meta || held <= 0n) continue;
      const heldUsd = Number(state.value(s, held)) / 10 ** quoteScale;
      const excess = heldUsd - (targets.get(s) as number) * equityUsd;
      if (excess <= band * equityUsd || excess < P.minTrade) continue;
      const hist = closes.get(s) as number[];
      const px = hist[hist.length - 1] as number;
      if (!(px > 0)) continue;
      let qty = BigInt(Math.floor((excess / px) * 10 ** meta.qty_scale));
      if (qty > held) qty = held;
      if (qty <= 0n) continue;
      orders.push({ side: 'sell', symbol: s, qty, max_slippage_bps: 10000 });
    }

    let cashLeft = cashUsd;
    for (const s of symbols) {
      if (orders.length >= maxOrders) break;
      const held = state.positions.get(s)?.qty ?? 0n;
      const heldUsd = Number(state.value(s, held)) / 10 ** quoteScale;
      const deficit = (targets.get(s) as number) * equityUsd - heldUsd;
      if (deficit <= band * equityUsd || deficit < P.minTrade) continue;
      const roomUsd = Number(state.weightRoom(s)) / 10 ** quoteScale;
      const spend = Math.min(deficit, roomUsd, cashLeft);
      if (spend < P.minTrade) continue;
      const notional = BigInt(Math.floor(spend * 10 ** quoteScale));
      if (notional <= 0n) continue;
      if (notional < BigInt(state.hello.fees.min_notional_quote_units)) continue;
      orders.push({
        side: 'buy',
        symbol: s,
        notional_quote_units: notional,
        max_slippage_bps: 10000,
      });
      cashLeft -= spend;
    }

    return orders;
  },
});
