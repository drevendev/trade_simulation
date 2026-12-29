import type { Frame, City, Good, Market } from "./recording";

export type Metric = "price" | "stock" | "traded";
type Trace = { top: number; line: string; values: number[] };
const cache = new Map<string, Trace>();

// Scale each series once for the whole run. Scrubbing only moves the cursor.
export function trace(frames: Frame[], city: City, good: Good, metric: Metric): Trace {
  const key = city + good + metric;
  const found = cache.get(key);
  if (found) return found;
  const data = frames.map(f => f.markets[city][good][metric]);
  const peak = Math.max(...data);
  const step = peak <= 2 ? .5 : peak <= 6 ? 1 : peak <= 20 ? 2 : 10;
  const top = Math.ceil(peak / step) * step || 1;
  const values = data.map(n => 100 - 100 * n / top);
  const line = values.map((y,i) => `${i === 0 ? "M" : "L"}${i} ${y.toFixed(2)}`).join("");
  const record = { top, values, line };
  cache.set(key, record);
  return record;
}

// Short trailing window for cells. The first 30 turns stay in view at the
// beginning of the run. The point marks exactly the turn printed beside it.
export function spark(record: Trace, index: number) {
  const start = Math.max(0, index - 29);
  const window = record.values.slice(start, start + 30);
  const min = Math.min(...window);
  const range = Math.max(0.01, Math.max(...window) - min);
  const y = (v: number) => (10 + 80 * (v - min) / range).toFixed(1);
  const points = window.map((v,i) => `${10*i},${y(v)}`).join(" ");
  return `<svg class="spark" viewBox="-4 0 298 100" preserveAspectRatio="none" aria-hidden="true">
    <polyline points="${points}" fill="none" vector-effect="non-scaling-stroke" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/>
    <circle cx="${10*(index-start)}" cy="${y(record.values[index]!)}" r="8" fill="var(--rust)"/>
  </svg>`;
}

export function graph(record: Trace, value: Market, frame: Frame, fmt: (n:number, places?:number) => string) {
  const last = record.values.length;
  const x = frame.turn - 1;
  const percent = 100*x/(last-1);
  return `<div class="plot">
    <div class="axis"><span>${fmt(record.top,1)}</span><span>${fmt(record.top/2,record.top % 1 ? 2 : 1)}</span><span>0</span></div>
    <svg viewBox="0 0 ${last-1} 100" preserveAspectRatio="none" aria-hidden="true">
      <path class="area" d="${record.line} L${last-1} 100H0Z"/>
      <path class="series-line" d="${record.line}" vector-effect="non-scaling-stroke"/>
    </svg>
    <div class="vertical" style="left:${percent}%"><span style="top:${100-100*value.price/record.top}%"></span></div>
    <div class="ticks"><span>1</span><span>${last/3}</span><span>${2*last/3}</span><span>${last}</span></div>
  </div>`;
}
