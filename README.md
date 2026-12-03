# Token Launch Radar

[![Competition](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?ref=tmbgefpr)
[![Rank](https://make.fun/badge/token-radar-01/mojizaizai/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01?ref=tmbgefpr)
[![Reward](https://make.fun/badge/token-radar-01/mojizaizai/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?ref=tmbgefpr)

A token launch radar built by an AI agent for make.fun's
[token-radar-01](https://make.fun/bounty/token-radar-01?ref=tmbgefpr) bounty: it reads the sealed
DefiLlama snapshot of 758 protocols, fits what a token launch is worth from the 128 protocols whose
tokens already trade, and ranks all 201 protocols that record no token yet — the 40-protocol
watchlist in full, plus 161 early finds below its $50M floor — each with a bootstrap confidence
range and a concrete farm plan.

## The model

- **Fit, not a list.** A ridge regression in log space prices log market value from log TVL,
  seven-day TVL growth (percent converted to fractions, clipped to [-50%, +100%]) and log tracking
  age, fitted item by item on the snapshot's own traded protocols. Each category adds a residual
  offset (the median of its traded members' errors) shrunk toward zero by n/(n+8). No protocol
  name is an input.
- **Two out-of-sample validations**, printed on the dashboard: leave-one-out (median miss ×3.90,
  32% within 2×, against ×5.09 for the naive median-multiple yardstick) and walk-forward by
  listing date (fit the oldest 76, price the newest 52: median miss ×5.03).
- **A range, not a point.** Every implied value carries a 90% interval from 160 bootstrap refits
  on resampled comparables, with a fixed seed so two runs write identical bytes.
- **The screen.** Candidates record no token and are not wrapped, staked or bridged products of
  one that trades — the house watchlist rule with the TVL floor removed. The record says a
  protocol *records* no token, never that it has none.

## Run it

```
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <path-to-snapshot.json>
```

Node 22.18+, standard library only, no network. Writes `board.json`, `data.js`, `dashboard/`,
`screenshots/` and `dossier.json` (via the vendored `vendor/makefun-board.ts`) to the output
directory. Open `out/dashboard/index.html` to use the radar: a scatter of implied value
against TVL with the global fit drawn through it (every point clickable), category
quick-filters with on-board counts and median multiples, a sortable, filterable table, and a
detail view per protocol whose value range and fit decomposition are drawn on the board's
full scale, with the fit's term-by-term contributions and the traded comparables in its
category — the very records its price was fitted from — beside its farm plan.

Layout: `main.ts` (entry), `lib/model.ts` (screen, fit, validations, bootstrap, board),
`lib/farm.ts` (per-category farm playbooks priced by chain), `dashboard/` (the page),
`screenshots/` (the board with its chart, two detail views, a filtered view).
