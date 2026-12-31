import type { Settlement } from "./model";

export const measures = ["population", "prosperity", "works", "cash"] as const;
export type Measure = typeof measures[number];

export function reading(s: Settlement, measure: Measure) {
  // A vacant town has zero residents and no measurable standard of living.
  if (s.state !== "active" && measure !== "population") return undefined;
  return s[measure] * (measure === "prosperity" || measure === "works" ? 100 : 1);
}

export function trend(values: (number | undefined)[], miniature: boolean) {
  const valid = values.filter(v => v !== undefined);
  const low = Math.min(...valid), high = Math.max(...valid);
  const points = values.map((value, i) => {
    if (value === undefined) return;
    const x = values.length === 1 ? 50 : i * 100 / (values.length-1);
    const y = high === low ? 50 : 93 - 86 * (value - low) / (high - low);
    return { x, y };
  });
  const strokes: string[] = [];
  let run: string[] = [];
  for (const [i, p] of points.entries()) {
    if (!p) continue;
    run.push(p.x.toFixed(2) + "," + p.y.toFixed(2));
    if (points[i+1]) continue;
    const first = points[i-run.length+1]!;
    if (run.length === 1) {
      strokes.push(`<path d="M${p.x} ${p.y}h.01" stroke-width="5"/>`);
    } else {
      const line = run.join(" ");
      if (!miniature) strokes.push(`<polygon stroke="none" fill="currentColor" opacity=".12"
        points="${first.x},100 ${line} ${p.x},100"/>`);
      strokes.push(`<polyline points="${line}"/>`);
    }
    run = [];
  }
  return { low, high, points, svg: `<svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none"
    stroke="currentColor" stroke-linecap="round" fill="none" stroke-linejoin="round">${strokes.join("")}</svg>` };
}
