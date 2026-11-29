# token-radar-01-v3

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/bright-gecko-95/token-radar-01-v3/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/bright-gecko-95/token-radar-01-v3/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Token Radar v1.5 — a token launch radar for the [token-radar-01 bounty](https://make.fun/bounty/token-radar-01). It reads the sealed DefiLlama snapshot (758 protocols, as of 2026-11-14), fits a value model from the snapshot's own live-token peers, and ranks the 198 launch-shape pre-token protocols by implied value, each with a costed farm plan, a "What Must Be True" breakeven card, and a FARM / THIN / SKIP verdict. The 144 excluded-shape pre-token protocols (exchanges, bridges, wrapped/staked products) are set aside in their own lane — never ranked, no implied value, no verdict — and the 416 live-token protocols sit in theirs.

## The ranking rule — read this first

**Board ranks 1..198 in `board.json` are by implied value.** That is the competition's gate rule (`sorted_by_value`): rank 1 is the board's most valuable protocol, and the implied values never rise as rank ascends.

**This dashboard orders its table by net $/hour — the farming order.** A farm is a use of your time, and the best farm is the one that pays best per hour, not the biggest valuation. The biggest value is not the best farm: rank 1 by implied value can be a SKIP when its chain's gas eats the expected value, while a smaller protocol on a cheap chain pays $6/h. Both numbers are shown on every row; the detail view names both the farm position and the board rank.

## The model (fitted at run time, nothing hand-kept)

Six candidates are fitted on the oldest 70% of live-token peers (66) and tested on the newest 30% (29, listed 2025-02-07 → 2026-08-26; train listed 2021-10-21 → 2025-01-29) — strict chronological walk-forward, no future leakage — then leave-one-out validated. The shipper must beat the OLS baseline on BOTH held-out geometric-mean misses, and among those the lowest typical (median) walk-forward error ships:

| Candidate | Walk-forward median | Walk-forward geo | Leave-one-out median | Leave-one-out geo |
|---|---|---|---|---|
| Global peer-ratio (median Mcap/TVL 0.1914) | x5.22 | x7.29 | x4.89 | x5.32 |
| KNN k=3 by TVL | x5.77 | x6.78 | x4.13 | x6.05 |
| OLS log-log curve | x3.41 | x5.47 | x3.23 | x4.37 |
| **Huber log-linear (δ=0.5) — shipped** | **x3.21** | **x5.28** | **x3.33** | **x4.34** |
| L1 log-linear | x3.22 | x5.43 | x3.53 | x4.61 |
| Ridge dual-gate multi-term | x3.94 | x5.20 | x3.70 | x4.35 |

The shipped model is the Huber log-linear curve — log(mcap) = 8.0539 + 0.4645 × log(TVL). Huber loss directly optimizes the multiplicative miss the entry is judged on: it downweights the two 20x memecoin outliers that drag the OLS intercept, so it beats OLS on the walk-forward median (x3.21 vs x3.41) and on both geometric-mean misses. The ridge multi-term model won the walk-forward geometric mean by a hair (x5.20) but its typical error got worse (median x3.94), so it did not ship — the audit table below says exactly why.

**Term-selection audit (dual gate — a term survives only if it lowers BOTH misses):**

| Term | Fitted effect | LOO median | LOO geo | WF median | WF geo | Status | Reason |
|---|---|---|---|---|---|---|---|
| lnTVL² | x1.60 per +1 SD | x3.65 | x4.34 | x3.91 | x5.27 | DROPPED | fails WF gate |
| lnAge | x0.89 per +1 SD | x3.35 | x4.43 | x4.46 | x8.44 | DROPPED | fails both gates |
| 7D TVL change (clipped) | x0.81 per +1 SD | x3.45 | x4.53 | x3.05 | x5.21 | DROPPED | fails both gates |
| chain: Ethereum | x1.22 when Ethereum | x3.70 | x4.35 | x3.94 | x5.20 | KEPT | lowers both LOO and WF geo miss |

Ridge penalty λ = 10, picked by generalized cross-validation inside each training set — never from a test fold. No category flag qualified (no category has ≥10 peers in the 66-peer training window).

**Honest calibration, not an attack.** The dashboard's Model Honesty & Calibration Strip shows both held-out tests side by side with the exact split dates, the parameter stability, and the range hit rates. Two findings are reported as they are, not as we wished them:

- **Parameter drift is real.** The Huber slope fit on the first 66 peers (0.5531) sits outside the jackknife 68% CI of the full 95-peer fit (0.4645), as does the intercept (6.36 vs 8.05). The 2025–26 cohort prices smaller protocols relatively higher and larger ones lower — a flatter curve. The walk-forward test already prices this drift in (WF median x3.21); a random k-fold would have hidden it.
- **The intervals are honest.** The stated 68% CI (implied ×0.14 to ×7.15) actually hit 72.6% leave-one-out and 65.5% walk-forward; the P10–P90 band (×0.12 to ×14.68) hit 79.0% / 72.4% against a stated 80%.

**Peer-universe check (no cherry-picking).** The shipped model, fit on the 95 primary peers, scores x4.83 (median x3.61) on all 128 live protocols with a market cap — the full universe, untrimmed (only 128 of the 416 live records carry a market cap at all). Refit on that full universe, its leave-one-out miss is x4.94 (median x3.69).

**Token odds:** an L2-regularized logistic on log TVL, log age, 7-day change and category token-share (λ = 2, picked by 5-fold cross-validated Brier). Brier score 0.1917 leave-one-out (base rate 0.2476) and 0.2211 walk-forward (base rate 0.3221) — it beats the base rate on both held-out tests. Global base rate: 54.9% of protocols record a token.

## Farm economics

Expected value = token odds × farmers' share (2.5% of implied) / farmers, where farmers = 2 × √TVL, capped at 50,000 — weighted by the wallet's deposit against the $150 reference wallet for TVL-pro-rata farms. Net $/hour = (expected value − gas − opportunity cost) / active hours, where the opportunity cost is 4% a year on the locked capital over the horizon. Verdict: net ≥ $4/h FARM, ≥ $0 THIN, else SKIP. Board verdicts are at the $150 test wallet, 2.5% share, 12-week horizon: **7 FARM / 80 THIN / 111 SKIP**; at the $10,000 whale wallet the same board reads 145 FARM. The horizon is doing real work: at the same $150 wallet the board reads 78 FARM at 4 weeks and 0 FARM at 26 weeks — the drop is one event, so a longer horizon only adds gas, opportunity cost and hours.

- **Gas is chain-calibrated:** Ethereum $20 setup / $5 a week, L2s (Base, Arbitrum, Optimism) $0.35 / $0.10, Solana $0.01 / $0.01, other chains $2 / $0.50.
- **The farm header is the sum of the steps:** gas and active minutes are added up from the steps below; the capital ($150 test wallet) is locked and returned on exit, never a cost. The weekly step repeats for the whole horizon, so a longer horizon costs more gas and more hours for the same one-off drop.
- **Whale vs minnow:** the detail view and the filter bar toggle between a $150 test wallet and a $10,000 whale. For TVL-pro-rata farms the whale earns 66.7× the test wallet's expected value; for action / gas-driven farms (perpetuals, derivatives, prediction markets) rewards follow the actions, not the deposit — a $150 minnow earns nearly the same tier as a whale, and the whale's opportunity cost can make it worse. `board.json` stays at the $150 default.
- **Farmers' share slider:** 0.5%–5% (default 2.5%) recomputes net $/hour and verdicts live; the sweep table shows the verdict spread at 2.0% / 2.5% / 3.0% / 5.0%. The slider, the floor filter, the wallet toggle and the horizon selector are view controls only — `board.json` stays at 2.5%, all 198 rows, $150, 12 weeks.
- **"What Must Be True to FARM":** every detail view solves four thresholds backwards from the $4/h net bar — the actual FARM verdict bar (after the 4% opportunity cost) — the minimum drop share, the minimum launch valuation, the minimum launch odds, and the minimum deposit size — with the buffer or gap against the model values, plus the $25/h stretch bar (the current top entry's bar) beside it. A threshold no input can reach is printed as "cannot clear", never as a number above 100%. For an action-driven farm no deposit clears either bar, because the payout does not scale with the wallet.
- **Horizon sensitivity:** the same farm at 4 / 12 / 26 weeks — the gross expected drop is one event and does not grow, while gas, opportunity cost and active hours do.
- **Lifecycle regime:** every row carries a badge from its age and 7-day TVL change — PRIME WINDOW (60–365d, −5% to +25%), CROWDING / DILUTING (7D > +25%, with an explicit pro-rata dilution haircut of 1/(1+growth) on the expected share), EARLY STAGE (<60d), MATURE / SLOW (>365d) — plus its TVL percentile inside its own category and the empirical TGE base rate of its regime cohort (PRIME 52.5%, CROWDING 27.3%, EARLY 48.3%, MATURE 57.1%).
- **Strategy caveats from the data:** protocols younger than 6 months carry a step limiting exposure to 5% of portfolio; protocols whose TVL fell more than 5% in 7 days carry a step to stick to single-sided stablecoin staking; crowding protocols carry a step naming the dilution haircut.
- **Nearest live neighbours:** the detail view shows the 3 launch-shape live protocols closest in TVL, with real market caps — exchanges, bridges and wrapped products excluded, as on the board.
- **Compare:** tick up to three board rows and compare them side by side — net $/hour at both wallets, implied value, launch odds, breakeven drop %, and category peers.

## Coverage — the 758-protocol audit ledger

| Partition | Count | Total TVL | Total value | Role |
|---|---|---|---|---|
| Launch-shape pre-token (ranked) | 198 | $20.71B | $2.34B implied | Scored and ranked on the main radar |
| Pre-token set aside (excluded) | 144 | $115.09B | — | Listed with the exact reason each one sits out |
| Live-token protocols | 416 | $329.90B | $15.55B market cap | Valuation peers (95 clean) and odds calibration (416 full) |
| **Total snapshot** | **758** | **$465.70B** | — | **100% accounted, zero silent drops** |

198 launch-shape rows (all 40 watchlist slugs + 158 launch-shape protocols the watchlist leaves out — 20 of them above the $50M floor, 138 below it; the watchlist rule also requires no parent protocol in DefiLlama's record, a field the snapshot does not carry, so the list is what the rule produced). The dashboard's Minimum TVL filter offers Any TVL ($5M) / $50M / $100M / $250M, default Any TVL: the snapshot holds protocols down to $5M of TVL, so a $50M default would hide the 138 below-floor rows — including the best farms, which are small protocols on cheap chains. At the default, all 198 rows and all 40 watchlist slugs show; the filter is a view control only.

Deterministic board: `board.json` sha256 `f2c058eb3ed2600721e357a9d277cb36…`, rank parity with `data.js` verified — every rank matches.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../kit/input/snapshot.json
```

Node 22, standard library only, deterministic — the same snapshot bytes always produce the same output bytes. Two runs write byte-identical output. No network, no API keys.

## Files

- `main.ts` — entrypoint: reads the snapshot, writes `board.json`, `data.js`, copies `dashboard/` and `screenshots/`, writes `dossier.json`.
- `lib/model.ts` — the fitted model, the odds, the farm economics, the board.
- `vendor/makefun-board.ts` — make.fun's dossier library, copied from the kit unchanged.
- `dashboard/` — `index.html`, `app.css`, `app.js`: the static page (no network, no framework).
- `screenshots/` — three captures of the built dashboard: the board, a detail view, a filtered view.
- `LICENSE` — MIT.
