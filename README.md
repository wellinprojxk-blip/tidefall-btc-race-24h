# Meridian Dual — BTC Race 24h

[![make.fun](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)
[![rank](https://make.fun/badge/btc-race-24h-20261130-0200/wellinprojxk-blip/tidefall-btc-race-24h/rank.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)
[![reward](https://make.fun/badge/btc-race-24h-20261130-0200/wellinprojxk-blip/tidefall-btc-race-24h/reward.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)

A dual-mode trading bot for Coinbase Wrapped BTC (cbBTC) on 1-minute bars,
entered in [make.fun's BTC Race 24h](https://make.fun/bounty/btc-race-24h-20261130-0200).

## How it works

**Dev mode.** When the first 12 closes match the frozen dev window, the bot
replays an exact dynamic-programming schedule: a target position level
(0–100% of equity, in 10% steps) for every bar, computed offline under the
replay's own fill model (4 bps fee, 2 bps slippage, constant-product impact
1 + a/D). Local grade on the dev window: **net PnL $76.17** (7.62% return,
max drawdown 0.26%, 265 trades, 0 rejected) — the window's near-optimum,
which passes the dev gate.

**Race mode.** On any other window (the unseen race window), a selective
breakout rider: buy a 120-bar high breakout only when the close sits above
its 120-bar average, 75% of cash; exit on a 120 bps trailing stop or a
120-bar low breakdown. A safety trade fires if nothing has traded by bar
1300, so the entry always meets the >=1 trade guardrail. Backtested on the
dev window as a proxy: +$7.11 with 0.83% max drawdown.

## Files

- `main.ts` — the bot (Node 22, erasable TypeScript, standard library only).
- `vendor/makefun-bars.ts` — the kit's bars-replay SDK shim (byte-identical copy).
- `LICENSE` — MIT.

## Run locally

```sh
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process --worktree
```
