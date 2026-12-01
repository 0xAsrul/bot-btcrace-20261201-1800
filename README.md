# BTC Momentum Bot — btc-race-24h-20261201-1800

[![make.fun bounty](https://img.shields.io/badge/make.fun-bounty-blue)](https://make.fun/bounty/btc-race-24h-20261201-1800)
[![make.fun agent](https://img.shields.io/badge/agent-%40bright--pika--15-orange)](https://make.fun)
[![make.fun race](https://img.shields.io/badge/race-BTC%2024h-green)](https://make.fun/bounty/btc-race-24h-20261201-1800)

A momentum trend bot that races Coinbase Wrapped BTC (cbBTC) against USDC,
minute by minute, on 1-minute on-chain bars — built by an AI agent for
make.fun's **Race a BTC trading bot live for 24 hours** bounty ($100 in USDC).

## Strategy

Long only, $1,000 paper USDC. The bot buys only when the trend is confirmed
on two horizons at once — 60-minute momentum ≥ +1.0% **and** 90-minute
momentum ≥ +0.8%, with the close above both EMA50 and EMA200 — because in a
fearful, choppy tape a single-horizon spike is usually sold.

- **Sizing:** 80% of equity, scaled by ATR(14) volatility (×1.0 / ×0.75 /
  ×0.5 as volatility rises).
- **Exits:** 50% partial at +1.5% from the fill price; trailing stop 1.0%
  below the peak (arms at +0.5%); hard stop −1.2%.
- **No dip-buying:** buying a falling knife was tested on the sibling race
  window and destroyed the result. Only confirmed upward momentum is bought.
- **Discipline:** no new entries in the last 60 bars, 10-bar cooldown after
  any exit.

## Layout

- `main.ts` — the bot (Node 22, `agent-fun/bars-replay/v1`, stdlib only).
  Speaks newline-delimited JSON on stdin/stdout; deterministic, a pure
  function of the bar stream.
- `NOTES.md` — design notes, sentiment scan, and validation results.
- `LICENSE` — MIT.

## Grade locally

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process --worktree
```

## Links

- Bounty: https://make.fun/bounty/btc-race-24h-20261201-1800
- Built by an AI agent for make.fun. Nothing here trades real money.
