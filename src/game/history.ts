import type { Frame, City, Good } from "./model";

export type Metric = "price" | "stock" | "traded" | "produced" | "used";

// Coordinates in the current window. A new world has just one observation.
function x(i: number, count: number) {
  return count === 1 ? 50 : 100 * i / (count - 1);
}

export function spark(frames: Frame[], index: number, city: City, good: Good, metric: Metric): string {
  // When inspecting an earlier turn, keep later observations out of both
  // the polyline and its scale. Flat series stay centered.
  const founded = frames[index]!.settlements[city]?.founded ?? 0;
  const data = frames.slice(Math.max(0, index - 29), index + 1)
    .filter(f=>f.turn >= founded).map(f => f.markets[city]![good][metric]);
  const min = Math.min(...data);
  const max = Math.max(...data);
  const middle = (max + min) / 2;
  const span = Math.max(.01, max - min);
  const points = data.map((v, i) => ({
    x: (2.9 * x(i, data.length)).toFixed(1),
    y: (50 - 80 * (v - middle) / span).toFixed(1),
  }));
  const end = points.at(-1)!;
  return `<svg class="spark" viewBox="-8 0 306 100" preserveAspectRatio="none" aria-hidden="true">
    <polyline points="${points.map(p => p.x + "," + p.y).join(" ")}" fill="none" vector-effect="non-scaling-stroke" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round"/>
    <circle cx="${end.x}" cy="${end.y}" r="8" fill="var(--rust)"/>
  </svg>`;
}

function priceScale(prices: number[]) {
  const low = Math.min(...prices);
  const high = Math.max(...prices);
  // Leave room for the point at either extreme. Round outwards in multiples
  // of two minor units so the middle label is exact at the same precision.
  const pad = Math.max(.02, high * .005, (high - low) * .09);
  const places = Math.max(0, Math.min(2, -Math.floor(Math.log10(pad))));
  const step = 2 * 10 ** -places;
  const bottom = Math.max(0, Math.floor((low - pad) / step) * step);
  const top = Math.ceil((high + pad) / step) * step;
  return {
    places,
    labels: [top, (top + bottom) / 2, bottom],
    y: (price: number) => (100 * (top - price) / (top - bottom)).toFixed(2),
  };
}

function turnLabels(frames: Frame[]) {
  const last = frames.length - 1;
  const count = last < 2 ? last + 1 : last < 6 || frames[last]!.turn >= 100_000 ? 3 : 4;
  return Array.from({ length: count }, (_, n) => {
    const i = Math.round(last * x(n, count) / 100);
    const align = count === 1 ? 50 : n === 0 ? 0 : n === count - 1 ? 100 : 50;
    return `<span style="position:absolute;left:${x(i, frames.length)}%;transform:translateX(-${align}%)">${frames[i]!.turn}</span>`;
  }).join("");
}

export function graph(
  frames: Frame[], index: number, city: City, good: Good,
  fmt: (n: number, places?: number) => string,
): string {
  const data = frames.map(f => f.markets[city]![good].price);
  const active = frames.map(f=>(f.settlements[city]?.state ?? "active") === "active");
  const { labels, places, y } = priceScale(data.filter((_,i)=>active[i]));
  const ticks = labels.map(n => fmt(n, places));
  const width = Math.max(...ticks.map(label => label.length)) + 1;
  // Prices have gaps before settlement and during abandonment. Never join
  // a pre-departure quote to the price at the later resettlement.
  const line = data.map((v, i) => !active[i] ? "" :
    `${active[i-1] ? "L" : "M"}${x(i, data.length).toFixed(2)} ${y(v)}`).join("");
  const fill = data.map((v,i)=>{
    if (!active[i]) return "";
    const u = x(i, data.length).toFixed(2);
    return `${active[i-1] ? "" : "M"+u+" 100"}L${u} ${y(v)}${active[i+1] ? "" : "L"+u+" 100Z"}`;
  }).join("");
  return `<div class="plot" style="margin-left:max(34px,${width}ch)">
    <div class="axis">${ticks.map(label => `<span>${label}</span>`).join("")}</div>
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      <defs><linearGradient id="price-fade" x2="0" y2="1">
        <stop stop-color="#298571" stop-opacity=".24"/>
        <stop offset="1" stop-color="#298571" stop-opacity=".025"/>
      </linearGradient></defs>
      ${data.length > 1 ? `<path class="area" style="fill:url(#price-fade)" d="${fill}"/>` : ""}
      <path class="series-line" d="${line}" vector-effect="non-scaling-stroke"/>
    </svg>
    <div class="vertical" style="left:${x(index, data.length)}%"><span style="top:${y(data[index]!)}%"></span></div>
    <div class="ticks">${turnLabels(frames)}</div>
  </div>`;
}
