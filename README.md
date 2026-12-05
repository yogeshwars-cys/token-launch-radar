# token-launch-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/yogeshwars-cys/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/yogeshwars-cys/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar for DeFi protocols that record no token. It reads a sealed DefiLlama snapshot, ranks all 198
pre-token protocols in scope (all 40 watchlist protocols plus the smaller ones the floor leaves out) by an implied
token value derived only from each protocol's own TVL, 7-day growth and time tracked with no token, and gives every
row a farm plan whose steps each state their cost and time. A static dashboard (no network, no libraries) shows the
sortable, filterable board, a detail view per protocol, the traded reference population and the method.

How it works, in `lib/model.ts`:

- **Scope.** Protocols with no CoinGecko id and no symbol, with the watchlist's exclusions but not its $50M floor.
  Only this step adds or removes rows.
- **Geometry.** Robust z-scores (median and MAD) per category for log TVL, 7-day change, days tracked and chain
  count, clipped at ±6.
- **Two gates, calibrated on the 128 protocols whose token trades.** A statistical gate (mean z² above the traded
  95th percentile flags an outlier and damps its weekly move) and a semantic gate (trigram name similarity above the
  chance level links a protocol to a traded token, such as SuperEarn to AVL).
- **Value.** A least-squares curve of ln(mcap/TVL) on log10 TVL, fitted at runtime (a = 6.965, b = -1.100), times
  two bounded corrections: momentum (×0.61 to ×1.65) and time with no token (up to +35%). The range shown is the
  curve's interquartile residual band. Category offsets and look-alike pricing were measured by leave-one-out and
  left out because they made the error worse. No protocol name appears in the model.
- **Governance.** Recorded figures alone move a value; inferred flags only add badges, sentences, a first plan step
  and exclusion from "High conviction".
- **Farm plans by regime.** Surging, steady or shrinking plans with the cheapest listed chain's gas estimate, a
  computed gas budget, hands-on hours and a holding period.

Implied values are this radar's own claim from the record, not a forecast that a token will launch. Farm plans are
educational, not financial advice.

## Run it

```sh
mkdir out
MAKEFUN_OUTPUT_DIR=out node main.ts --input path/to/snapshot.json
# then open out/dashboard/index.html in a browser
```

Node 22.18 or newer runs the TypeScript directly; nothing to install. In the grader's container the program reads
`/input/snapshot.json` and writes `/output`.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
