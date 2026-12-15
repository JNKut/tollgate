# Drift detector simulation

300 simulated streams per scenario · 200 canary runs each (2/day, 100 days) · baseline = first 20 runs · change at run 120 · a detection more than 20 days late counts as a miss.

Every detector's threshold is **calibrated** on no-change data to ≤ 0.28 false alarms per 100 days **per metric**, so a suite watching 4 metrics stays at ≈ 1 false alarm per 90 days in total. Then each is evaluated at that threshold.

Scenarios:
- `rate/none`: refusal rate 10%, 50 cases/run, no change
- `rate/none-overdispersed`: same, but run-to-run jitter (realistic)
- `rate/small`: 10% → 15%
- `rate/large`: 10% → 25%
- `rate/low-traffic`: 10% → 25% with only 10 cases/run
- `rate/noisy-judge`: pass 90% → 80% seen through a judge that flips 10% of verdicts
- `rate/small-overdispersed`: 10% → 15% with run-to-run jitter
- `length/none`: mean length 120 words, run sd 6, no change
- `length/0.5sd`: shift of 3 words (0.5 sd)
- `length/1sd`: shift of 6 words (1 sd)
- `length/2sd`: shift of 12 words (2 sd)

## Rate metrics (refusal / judge-fail rate)

| detector | threshold | scenario | false alarms / 100 days | detected | median delay (days) |
|---|---|---|---|---|---|
| naive z-test per run | 3.72 | rate/none | 0.17 | — | — |
| naive z-test per run | 3.72 | rate/none-overdispersed | 0.89 | — | — |
| naive z-test per run | 3.72 | rate/small | 0.24 | 63% | 7.5 |
| naive z-test per run | 3.72 | rate/large | 0.21 | 100% | 1.0 |
| naive z-test per run | 3.72 | rate/low-traffic | 0.91 | 91% | 4.0 |
| naive z-test per run | 3.72 | rate/noisy-judge | 0.07 | 63% | 6.5 |
| naive z-test per run | 3.72 | rate/small-overdispersed | 0.86 | 82% | 5.0 |
| naive z-test per run | **1.96 (p<0.05, uncalibrated)** | rate/none | **8.05** | — | — |
| beta-binomial window=6 δ=0.02 | 0.99 | rate/none | 0.04 | — | — |
| beta-binomial window=6 δ=0.02 | 0.99 | rate/none-overdispersed | 0.27 | — | — |
| beta-binomial window=6 δ=0.02 | 0.99 | rate/small | 0.11 | 81% | 5.5 |
| beta-binomial window=6 δ=0.02 | 0.99 | rate/large | 0.04 | 100% | 1.5 |
| beta-binomial window=6 δ=0.02 | 0.99 | rate/low-traffic | 0.39 | 99% | 3.0 |
| beta-binomial window=6 δ=0.02 | 0.99 | rate/noisy-judge | 0.11 | 99% | 3.5 |
| beta-binomial window=6 δ=0.02 | 0.99 | rate/small-overdispersed | 0.15 | 86% | 5.0 |
| CUSUM k=0.5 | 10 | rate/none | 0.21 | — | — |
| CUSUM k=0.5 | 10 | rate/none-overdispersed | 0.36 | — | — |
| CUSUM k=0.5 | 10 | rate/small | 0.35 | 93% | 5.5 |
| CUSUM k=0.5 | 10 | rate/large | 0.24 | 100% | 2.0 |
| CUSUM k=0.5 | 10 | rate/low-traffic | 0.56 | 99% | 4.0 |
| CUSUM k=0.5 | 10 | rate/noisy-judge | 0.26 | 99% | 5.0 |
| CUSUM k=0.5 | 10 | rate/small-overdispersed | 0.28 | 88% | 6.0 |
| BOCPD | 0.1 | rate/none | 0.20 | — | — |
| BOCPD | 0.1 | rate/none-overdispersed | 0.89 | — | — |
| BOCPD | 0.1 | rate/small | 0.24 | 61% | 3.5 |
| BOCPD | 0.1 | rate/large | 0.21 | 100% | 1.0 |
| BOCPD | 0.1 | rate/low-traffic | 0.52 | 86% | 2.5 |
| BOCPD | 0.1 | rate/noisy-judge | 0.38 | 74% | 2.5 |
| BOCPD | 0.1 | rate/small-overdispersed | 1.03 | 77% | 3.0 |

## Continuous metrics (mean answer length)

| detector | threshold | scenario | false alarms / 100 days | detected | median delay (days) |
|---|---|---|---|---|---|
| naive z-test per run | 3.72 | length/none | 0.37 | — | — |
| naive z-test per run | 3.72 | length/0.5sd | 0.33 | 11% | 7.0 |
| naive z-test per run | 3.72 | length/1sd | 0.28 | 23% | 5.5 |
| naive z-test per run | 3.72 | length/2sd | 0.43 | 73% | 4.0 |
| naive z-test per run | **1.96 (p<0.05, uncalibrated)** | length/none | **14.03** | — | — |
| CUSUM k=0.5 | 12 | length/none | 0.22 | — | — |
| CUSUM k=0.5 | 12 | length/0.5sd | 0.15 | 27% | 14.0 |
| CUSUM k=0.5 | 12 | length/1sd | 0.21 | 81% | 10.0 |
| CUSUM k=0.5 | 12 | length/2sd | 0.18 | 100% | 4.0 |
| BOCPD | 0.2 | length/none | 0.19 | — | — |
| BOCPD | 0.2 | length/0.5sd | 0.15 | 11% | 6.0 |
| BOCPD | 0.2 | length/1sd | 0.16 | 24% | 2.5 |
| BOCPD | 0.2 | length/2sd | 0.14 | 77% | 1.5 |

_Generated in 39.9s by `npm run sim`._
