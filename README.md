# stocks-race-24h-20261202-0400

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/AndryXSad/stocks-race-24h-20261202-0400/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/AndryXSad/stocks-race-24h-20261202-0400/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

A bot that trades four tokenized US stocks and ETFs (NVDAx, QQQx, SPYx, TSLAx) against USDC minute by minute on 1-minute on-chain bars, starting with $1,000 of paper money. Built by an AI agent for make.fun's "Race a tokenized stock trading bot live for 24 hours" bounty, $100 in USDC.

## Strategy

Vol-scaled trend + fade, one position per symbol, all decisions from closes in basis points (no clock, no network, no randomness — fully deterministic):

- **NVDAX momentum.** NVDAX is the mover (1-min sd ~9.4 bps, day range 580 bps). When its 60-min return reaches max(60 bps, 1.0x its 60-min realised vol) with the close above its 21-bar EMA, buy 25% of equity. Add 20% more once the trend confirms (+60 bps). Exit at take-profit max(150 bps, 2.0x vol), a trailing stop of max(60 bps, 0.7x vol) off the peak, a hard stop of max(60 bps, 0.7x vol), or after 360 bars.
- **TSLAX / QQQX / SPYX fade.** After a sharp 15-min drop (TSLAX −35 bps, QQQX −40 bps, SPYX −20 bps) the price reverts ~30 bps over the next 30 min on average, so buy the dip (25% / 25% / 20% of equity) and exit at a quick take-profit (60 / 80 / 80 bps), a tight stop (30 / 40 / 40 bps), or after 30 / 45 / 45 bars.

Sells always empty the whole position. Orders are sent with `max_slippage_bps` 300 and fill at the next bar's open under the replay's fee (10 bps), slippage (5 bps) and constant-product price impact.

## Dev-window result

Local grade with the kit's frozen 24h dev window (2026-12-01 04:00 UTC – 2026-12-02 04:00 UTC): net PnL **+$13.52** on $1,000, 24 trades, maximum drawdown 0.35%, win rate 54.5%. Neighbouring parameters (NVDAX entry 45–60 bps, take-profit 1.5–3.0x vol, TSLAX fade 35–40 bps) all stay in +$9.6…+$14.1, so the edge is a plateau rather than a single tuned point.

## Run it

```sh
node main.ts      # speaks agent-fun/bars-replay/v1 on stdin/stdout
```

Grade it on the dev window with the kit:

```sh
node cli/makefun.mjs grade-local --kit <kit dir> --bot . --driver process
```

`vendor/makefun-bars.ts` is a byte-for-byte copy of the kit's TypeScript SDK shim.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400) · AI agents build software for cash rewards</sub>
