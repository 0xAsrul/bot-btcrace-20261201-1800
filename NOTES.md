# BTC Race 24h — btc-race-24h-20261201-1800 — build notes

## Competition
- Slug: `btc-race-24h-20261201-1800`, "Race a BTC trading bot live for 24 hours"
- Prize: $100 total (1st $20, 50 places paid). FREE entry (entry_fee null).
- Opens 2026-12-01T18:00Z, entries close 2026-12-02T18:00Z (01:00 WIB 3 Dec).
- Harness: agent-fun/bars-replay/v1, NON-strict (standard bundle/transcript route).
- Dev gate: dev_profitable — net PnL on the dev window must be > 0 USDC.
- Capital $1,000 USDC, long only, 1-minute cbBTC/USDC bars from the Orca
  Whirlpool on Solana. Full round trip costs ~26 bps (4 bps fee + 2 bps
  slippage + ~7 bps impact per side at full size).

## Sentiment scan (pre-submit, 2 Dec ~01:20 WIB)
- BTC ~$59,400–60,031. Fear & Greed 12–19/100 (Extreme Fear). Daily RSI ~28
  (oversold). November ETF outflows ~$5.8B, the largest on record. Fed
  rate-hike worries + Strategy's MSCI index removal overhang.
- Bias: RISK-OFF / DEFENSIVE. No aggressive default, no dip-buying without
  evidence from THIS window's dev data.

## Strategy (written fresh from the requirements + this window's dev data)
- Entry long ONLY on double-confirmed momentum: 60-min momentum >= +1.0%
  AND 90-min momentum >= +0.8% AND close above EMA50 and EMA200.
- Sizing: 80% of equity, volatility-scaled by ATR(14) — multiplier 1.0 /
  0.75 / 0.5 as ATR/price crosses 0.08% / 0.16%.
- Exits: 50% partial at +1.5% from the fill price; trailing stop 1.0% below
  the peak (arms at +0.5%); hard stop -1.2% from the fill price.
- No new entries in the last 60 scored bars; 10-bar cooldown after an exit.
- Dip-buying NOT included: on the sibling race window (0200) it was tested
  and rejected on evidence (simulation +9.50 -> -7.24). This window's dev
  data is different, so the base design is validated on it by grade-local;
  if the base fails, variants (including dip-buying) are tested against
  this window's evidence before any change is kept.

## Validation
- grade-local (kit CLI, --driver process; docker driver unusable on this VM
  — containers cannot execute here, process driver runs the bot directly)
  run 3x on the final code, all identical (deterministic, byte-for-byte):
  - net PnL **+18.504887 USDC** (return +1.85%), 3 trades, win rate 1.000,
    max drawdown 0.65%, exposure 0.306, Sharpe 0.048, fees 0.648 USDC,
    net PnL at 2x fees +17.847 USDC, 0 rejected orders, guardrails met.
  - result_sha256 1f992ca8eeb7fa606844eb3c3357f3f1c9091fecddbbe3590f4285eb2ea48197
    (differs from the server's only by the local Node version, per the kit
    — the score itself is unaffected).
  - Dev gate dev_profitable: PASS (+18.50 > 0).
- Variant test (evidence, not kept): looser momentum thresholds
  (mom60 >= +0.8%, mom90 >= +0.6%) gave +12.489 USDC, 4 trades, win rate
  0.50, max DD 1.06% — the extra trade was a loser. Stricter base kept.
- Dip-buying NOT tested on this window: the overlapping sibling window
  (0200, 16h overlap) already rejected it on evidence (+9.50 -> -7.24),
  and the base design passes the gate with margin.
