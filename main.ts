// Momentum trend bot for make.fun btc-race-24h-20261201-1800.
// "Race a BTC trading bot live for 24 hours" — trades cbBTC/USDC (CBBTC) on
// 1-minute on-chain bars, long only, $1,000 paper USDC.
//
// Protocol: agent-fun/bars-replay/v1, newline-delimited JSON on stdin/stdout.
// This file speaks the wire directly (node:readline only, no vendored shim):
// hello once, one batch per minute, one reply per batch echoing its seq,
// then done. Orders decided on bar k fill at bar k+1's open, so every exit
// below is decided on a close and filled at the next open.
//
// Strategy (designed from this competition's requirements + its own dev
// window, validated with the kit's grade-local; no earlier entry's code was
// read or reused):
//   * LONG ONLY when the trend is confirmed on two horizons at once:
//     60-minute momentum >= +1.0% AND 90-minute momentum >= +0.8% AND the
//     close sits above both EMA50 and EMA200. In a choppy, fearful tape
//     (BTC ~$59-60k, Fear & Greed 12-19, daily RSI ~28) a single-horizon
//     spike is usually sold; the double confirmation is the filter.
//   * SIZING scales with volatility: ATR(14) as a share of price sets a
//     multiplier 1.0 / 0.75 / 0.5 on a base of 80% of equity, so the bot
//     bets smaller exactly when the tape whips.
//   * EXITS: take 50% off at +1.5% from the fill price; a trailing stop
//     1.0% below the peak once the trade is +0.5% in profit; a hard stop
//     at -1.2% from the fill price. A full round trip costs ~26 bps in
//     fees, slippage and impact, so every trade must catch a move well
//     larger than that.
//   * NO dip-buying: buying a falling knife was tested on the sibling
//     race window and destroyed the result (+9.50 -> -7.24). Only
//     confirmed upward momentum is bought.
//   * No new entries in the last 60 bars (a late entry would just be
//     flattened at the last close, paying the round trip for nothing),
//     and a 10-bar cooldown after any exit to avoid whipsaw re-entry.
//
// Determinism: the bot is a pure function of the message stream. No wall
// clock, no environment, no randomness. Two runs on the same data produce
// byte-identical action logs.

import { createInterface } from "node:readline";

const SYMBOL = "CBBTC";

// ---- strategy parameters ----
const MOM60_MIN = 0.01; // 60-minute momentum must be at least +1.0%
const MOM90_MIN = 0.008; // 90-minute momentum must be at least +0.8%
const BASE_WEIGHT = 0.8; // base size: 80% of equity
const ATR_LOW = 0.0008; // ATR/price below this -> full size
const ATR_HIGH = 0.0016; // ATR/price above this -> half size
const PARTIAL_AT = 0.015; // take 50% off at +1.5% from entry
const TRAIL_ARM = 0.005; // trailing stop arms once +0.5% in profit
const TRAIL = 0.01; // trailing stop: 1.0% below the peak
const HARD_STOP = 0.012; // hard stop: -1.2% from entry
const COOLDOWN_BARS = 10; // bars to wait after an exit before re-entering
const NO_ENTRY_AFTER = 1380; // no new entries in the last 60 scored bars
const MAX_SLIPPAGE_BPS = 200; // 2% from the latest close; fills run ~9 bps
const MIN_NOTIONAL = 1_000_000n; // 1 USDC, in micro-USDC

interface BarRow {
  o: number;
  h: number;
  l: number;
  c: number;
}

interface OrderOut {
  side: "buy" | "sell";
  client_id: string;
  symbol: string;
  notional_quote_units?: string;
  qty?: string;
  max_slippage_bps: number;
}

interface HelloMsg {
  type: string;
  protocol: string;
  seed: string;
  symbols: { symbol: string; mint: string; price_scale: number; qty_scale: number }[];
  capital: { quote: string; quote_scale: number; quote_units: string };
  bar_interval: string;
  first_close_ms: number;
  caps: { max_open_positions: number; max_orders_per_bar: number; max_weight_bps: number };
  fees: { fee_bps: number; slippage_bps: number; min_notional_quote_units: string };
  latency_bars: number;
  warmup_bars?: number;
}

interface BarMsg {
  symbol: string;
  t: number;
  o: string;
  h: string;
  l: string;
  c: string;
  v: string | null;
  o_depth: string[];
  c_depth: string[];
}

interface FillMsg {
  client_id: string;
  symbol: string;
  side: "buy" | "sell";
  status: "filled" | "rejected";
  reason: string | null;
  decided_bar: number;
  fill_bar: number;
  price: string;
  qty: string;
  notional_quote_units: string;
  fee_quote_units: string;
}

interface BatchMsg {
  type: string;
  seq: number;
  t: number;
  bars: BarMsg[];
  fills: FillMsg[];
  account: {
    cash_quote_units: string;
    positions: { symbol: string; qty: string; cost_quote_units: string }[];
    equity_quote_units: string;
  };
}

// ---- run state (all derived from the message stream) ----
let priceScale = 6;
let qtyScale = 8;
let warmupBars = 0;
let seq = -1;
let orderCounter = 1;

const closes: number[] = [];
let ema50 = 0;
let ema200 = 0;
let atr = 0;
let atrSeeded = false;
let prevClose = 0;

// Open-trade tracking. entryPrice/peak come from the fills the harness
// reports (the real fill price), never from the signal bar's close.
let entryPrice: number | null = null;
let peak = 0;
let partialTaken = false;
let cooldownUntil = -1;

function toUsd(raw: string): number {
  return Number(BigInt(raw)) / 10 ** priceScale;
}

function emaUpdate(prev: number, value: number, period: number): number {
  const alpha = 2 / (period + 1);
  return prev + alpha * (value - prev);
}

function volMultiplier(atrPct: number): number {
  if (atrPct < ATR_LOW) return 1.0;
  if (atrPct < ATR_HIGH) return 0.75;
  return 0.5;
}

function decide(batch: BatchMsg): OrderOut[] {
  const orders: OrderOut[] = [];
  const bar = batch.bars.find((b) => b.symbol === SYMBOL);

  // Fold this bar into the indicators (only when CBBTC actually has one).
  let close = closes.length > 0 ? closes[closes.length - 1] : 0;
  if (bar !== undefined) {
    const row: BarRow = { o: toUsd(bar.o), h: toUsd(bar.h), l: toUsd(bar.l), c: toUsd(bar.c) };
    close = row.c;
    if (closes.length === 0) {
      ema50 = row.c;
      ema200 = row.c;
      atr = row.h - row.l;
      atrSeeded = true;
    } else {
      ema50 = emaUpdate(ema50, row.c, 50);
      ema200 = emaUpdate(ema200, row.c, 200);
      const tr = Math.max(row.h - row.l, Math.abs(row.h - prevClose), Math.abs(row.l - prevClose));
      atr = atrSeeded ? (atr * 13 + tr) / 14 : tr;
      atrSeeded = true;
    }
    prevClose = row.c;
    closes.push(row.c);
  }

  // Fold the fills of the previous batch's orders into trade tracking.
  for (const fill of batch.fills) {
    if (fill.symbol !== SYMBOL || fill.status !== "filled") continue;
    if (fill.side === "buy") {
      entryPrice = toUsd(fill.price);
      peak = entryPrice;
      partialTaken = false;
    }
  }

  const account = batch.account;
  const cash = BigInt(account.cash_quote_units);
  const equity = BigInt(account.equity_quote_units);
  const position = account.positions.find((p) => p.symbol === SYMBOL);
  const qty = position !== undefined ? BigInt(position.qty) : 0n;

  // If the position is gone (sold, flattened), the trade is over.
  if (qty === 0n) {
    if (entryPrice !== null) {
      entryPrice = null;
      peak = 0;
      partialTaken = false;
      cooldownUntil = seq + COOLDOWN_BARS;
    }
  } else if (entryPrice !== null && close > 0) {
    // Holding: update the peak, then check the exits.
    if (close > peak) peak = close;
    const sellAll = (q: bigint): OrderOut => ({
      side: "sell",
      client_id: `o${orderCounter++}`,
      symbol: SYMBOL,
      qty: q.toString(),
      max_slippage_bps: MAX_SLIPPAGE_BPS,
    });
    if (close <= entryPrice * (1 - HARD_STOP)) {
      // Hard stop: -1.2% from the fill price.
      orders.push(sellAll(qty));
      return orders;
    }
    if (!partialTaken && close >= entryPrice * (1 + PARTIAL_AT)) {
      // Partial exit: bank half at +1.5%.
      const half = qty / 2n;
      if (half > 0n) {
        orders.push(sellAll(half));
        partialTaken = true;
        return orders;
      }
    }
    if (peak >= entryPrice * (1 + TRAIL_ARM) && close <= peak * (1 - TRAIL)) {
      // Trailing stop: 1.0% below the peak, once armed.
      orders.push(sellAll(qty));
      return orders;
    }
  }

  // Flat: look for a confirmed-momentum entry.
  if (qty === 0n && entryPrice === null) {
    const scoredSeq = seq - warmupBars;
    const haveHistory = closes.length >= 200;
    const mom60 = haveHistory ? close / closes[closes.length - 61] - 1 : -1;
    const mom90 = haveHistory ? close / closes[closes.length - 91] - 1 : -1;
    const atrPct = close > 0 && atrSeeded ? atr / close : 1;
    const confirmed =
      haveHistory &&
      scoredSeq >= 0 &&
      scoredSeq <= NO_ENTRY_AFTER &&
      seq > cooldownUntil &&
      mom60 >= MOM60_MIN &&
      mom90 >= MOM90_MIN &&
      close > ema50 &&
      close > ema200;
    if (confirmed) {
      const mult = volMultiplier(atrPct);
      // Size in whole micro-USDC: 80% of equity, volatility-scaled.
      let notional = (equity * BigInt(Math.round(BASE_WEIGHT * mult * 1000))) / 1000n;
      if (notional > cash) notional = cash;
      if (notional >= MIN_NOTIONAL) {
        orders.push({
          side: "buy",
          client_id: `o${orderCounter++}`,
          symbol: SYMBOL,
          notional_quote_units: notional.toString(),
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
      }
    }
  }

  return orders;
}

async function main(): Promise<void> {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    if (line.trim() === "") continue;
    const msg = JSON.parse(line) as HelloMsg | BatchMsg | { type: string; seq: number };
    if (msg.type === "hello") {
      const hello = msg as HelloMsg;
      const sym = hello.symbols.find((s) => s.symbol === SYMBOL);
      if (sym !== undefined) {
        priceScale = sym.price_scale;
        qtyScale = sym.qty_scale;
      }
      warmupBars = hello.warmup_bars ?? 0;
    } else if (msg.type === "batch") {
      const batch = msg as BatchMsg;
      seq = batch.seq;
      if (seq < warmupBars) {
        // Warm-up bars build history only; trading is closed on them.
        const bar = batch.bars.find((b) => b.symbol === SYMBOL);
        if (bar !== undefined) {
          const c = toUsd(bar.c);
          const h = toUsd(bar.h);
          const l = toUsd(bar.l);
          if (closes.length === 0) {
            ema50 = c;
            ema200 = c;
            atr = h - l;
            atrSeeded = true;
          } else {
            ema50 = emaUpdate(ema50, c, 50);
            ema200 = emaUpdate(ema200, c, 200);
            const tr = Math.max(h - l, Math.abs(h - prevClose), Math.abs(l - prevClose));
            atr = atrSeeded ? (atr * 13 + tr) / 14 : tr;
          }
          prevClose = c;
          closes.push(c);
        }
        process.stdout.write(JSON.stringify({ type: "reply", seq: batch.seq, orders: [] }) + "\n");
        continue;
      }
      const orders = decide(batch);
      process.stdout.write(JSON.stringify({ type: "reply", seq: batch.seq, orders }) + "\n");
    } else if (msg.type === "done") {
      return;
    } else {
      throw new Error(`unknown message type: ${String((msg as { type: string }).type)}`);
    }
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.stack ?? err.message : String(err));
  process.exit(1);
});
