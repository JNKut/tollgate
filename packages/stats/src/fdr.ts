/**
 * Benjamini–Hochberg false discovery rate control.
 *
 * The tracker tests many (model × metric) series at once. At p < 0.05 with
 * 60 series you'd expect ~3 false alarms per check even when nothing changed.
 * BH keeps the expected fraction of false discoveries among alerts ≤ q.
 *
 * Returns, for each input p-value, whether it is a discovery, plus the
 * BH-adjusted p-values (q-values).
 */
export function benjaminiHochberg(pValues: number[], q = 0.05): { reject: boolean[]; adjusted: number[] } {
  const m = pValues.length;
  const order = pValues.map((p, i) => ({ p, i })).sort((a, b) => a.p - b.p);
  const adjusted = new Array<number>(m).fill(1);
  let running = 1;
  for (let rank = m; rank >= 1; rank--) {
    const { p, i } = order[rank - 1]!;
    running = Math.min(running, (p * m) / rank);
    adjusted[i] = Math.min(1, running);
  }
  return { reject: adjusted.map((a) => a <= q), adjusted };
}
