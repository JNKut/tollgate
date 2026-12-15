# Drift detector simulation

300 simulated streams per scenario · 200 canary runs each (2/day, 100 days) · baseline = first 20 runs · change at run 120 · a detection more than 20 days late counts as a miss.

Every detector's threshold is **calibrated** on no-change data to ≤ 1.11 false alarms per 100 days (≈ 1 per 90 days), then evaluated at that threshold.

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
| naive z-test per run | 3.09 | rate/none | 0.85 | — | — |
| naive z-test per run | 3.09 | rate/none-overdispersed | 2.57 | — | — |
| naive z-test per run | 3.09 | rate/small | 0.89 | 91% | 4.5 |
| naive z-test per run | 3.09 | rate/large | 0.79 | 100% | 0.5 |
| naive z-test per run | 3.09 | rate/low-traffic | 2.35 | 98% | 2.5 |
| naive z-test per run | 3.09 | rate/noisy-judge | 0.52 | 95% | 4.5 |
| naive z-test per run | 3.09 | rate/small-overdispersed | 2.49 | 96% | 3.5 |
| naive z-test per run | **1.96 (p<0.05, uncalibrated)** | rate/none | **8.05** | — | — |
| beta-binomial window=6 δ=0.02 | 0.9 | rate/none | 1.03 | — | — |
| beta-binomial window=6 δ=0.02 | 0.9 | rate/none-overdispersed | 1.94 | — | — |
| beta-binomial window=6 δ=0.02 | 0.9 | rate/small | 1.30 | 99% | 3.0 |
| beta-binomial window=6 δ=0.02 | 0.9 | rate/large | 0.85 | 100% | 1.0 |
| beta-binomial window=6 δ=0.02 | 0.9 | rate/low-traffic | 3.55 | 100% | 2.0 |
| beta-binomial window=6 δ=0.02 | 0.9 | rate/noisy-judge | 1.46 | 100% | 2.5 |
| beta-binomial window=6 δ=0.02 | 0.9 | rate/small-overdispersed | 1.85 | 100% | 3.0 |
| CUSUM k=0.5 | 5.5 | rate/none | 1.08 | — | — |
| CUSUM k=0.5 | 5.5 | rate/none-overdispersed | 1.27 | — | — |
| CUSUM k=0.5 | 5.5 | rate/small | 1.32 | 98% | 3.5 |
| CUSUM k=0.5 | 5.5 | rate/large | 0.99 | 100% | 1.0 |
| CUSUM k=0.5 | 5.5 | rate/low-traffic | 1.95 | 100% | 2.0 |
| CUSUM k=0.5 | 5.5 | rate/noisy-judge | 0.93 | 100% | 3.0 |
| CUSUM k=0.5 | 5.5 | rate/small-overdispersed | 1.23 | 96% | 3.5 |
| BOCPD | 0.05 | rate/none | 0.51 | — | — |
| BOCPD | 0.05 | rate/none-overdispersed | 1.63 | — | — |
| BOCPD | 0.05 | rate/small | 0.49 | 79% | 3.0 |
| BOCPD | 0.05 | rate/large | 0.50 | 99% | 0.5 |
| BOCPD | 0.05 | rate/low-traffic | 1.09 | 98% | 2.0 |
| BOCPD | 0.05 | rate/noisy-judge | 0.77 | 89% | 2.5 |
| BOCPD | 0.05 | rate/small-overdispersed | 1.77 | 90% | 3.0 |

## Continuous metrics (mean answer length)

| detector | threshold | scenario | false alarms / 100 days | detected | median delay (days) |
|---|---|---|---|---|---|
| naive z-test per run | 3.29 | length/none | 0.97 | — | — |
| naive z-test per run | 3.29 | length/0.5sd | 0.77 | 22% | 9.0 |
| naive z-test per run | 3.29 | length/1sd | 0.82 | 41% | 5.5 |
| naive z-test per run | 3.29 | length/2sd | 1.01 | 90% | 2.5 |
| naive z-test per run | **1.96 (p<0.05, uncalibrated)** | length/none | **14.03** | — | — |
| CUSUM k=0.5 | 6.5 | length/none | 1.03 | — | — |
| CUSUM k=0.5 | 6.5 | length/0.5sd | 0.92 | 51% | 8.0 |
| CUSUM k=0.5 | 6.5 | length/1sd | 0.89 | 93% | 5.5 |
| CUSUM k=0.5 | 6.5 | length/2sd | 0.97 | 100% | 2.0 |
| BOCPD | 0.1 | length/none | 0.59 | — | — |
| BOCPD | 0.1 | length/0.5sd | 0.49 | 24% | 6.0 |
| BOCPD | 0.1 | length/1sd | 0.46 | 41% | 2.5 |
| BOCPD | 0.1 | length/2sd | 0.49 | 92% | 1.5 |

_Generated in 62.9s by `npm run sim`._
