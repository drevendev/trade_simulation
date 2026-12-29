import type { City, Good } from "./economy";

const drawings = {
  crown: '<path d="M4 16 2 6l6 5 4-8 4 8 6-5-2 10H4Zm1 4h14"/>',
  pine: '<path d="m12 2-6 8h3l-5 7h16l-5-7h3zM12 17v5"/>',
  forge: '<path d="M3 9h6V6h12v5c-7 0-9 5-4 8H8c2-3 3-6 0-6S4 12 3 9Z"/>',
  grain: '<path d="M12 22v-9M12 3q-4 5 0 8 4-3 0-8ZM4 7q0 7 8 8-1-6-8-8Zm16 0q0 7-8 8 1-6 8-8ZM4 14q0 6 8 6-2-5-8-6Zm16 0q0 6-8 6 2-5 8-6Z"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18M8 14h2m4 0h2m-8 3h2"/>',
  play: '<path d="M6 3.8v16.4L20 12z" fill="currentColor"/>',
  pause: '<path d="M7 5v14m10-14v14" stroke-width="4"/>',
  step: '<path d="M4 5v14l11-7z" fill="currentColor"/><path d="M20 5v14" stroke-width="2.6"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9 9a3 3 0 1 1 4 2.8c-1 .4-1 1-1 2.2m0 3h.01"/>',
  reset: '<path d="M4 11a8 8 0 1 0 2-4l-2 3m0-6v6h6"/>',
  plus: '<path d="M4 12h16M12 4v16"/>',
  minus: '<path d="M4 12h16"/>',
  focus: '<path d="M3 9V4h5m8 0h5v5M3 15v5h5m13-5v5h-5"/><circle cx="12" cy="12" r="3"/>',
  wagon: '<path d="M2 5h14l3 9H5L2 5ZM5 14v2h14l3-6M9 5l1 9m2-9 2 9"/><circle cx="7" cy="19" r="2"/><circle cx="17" cy="19" r="2"/>',
  flag: '<path d="M5 22V3q4-2 8 0t7 0v10q-4 2-8 0t-7 0"/>',
  market: '<path d="M3 9h18l-3-6H6L3 9Zm0 0q2 6 6 1 3 5 6 0 3 5 6-1M5 12v9h14v-9M9 21v-6h6v6"/>',
  book: '<path d="M12 6Q8 3 2 4v15q6-1 10 2 4-3 10-2V4q-6-1-10 2v15"/>',
  arrow: '<path d="M3 12h17m-6-6 6 6-6 6"/>',
  route: '<circle cx="5" cy="18" r="3"/><circle cx="19" cy="6" r="3"/><path d="M8 18h10a3 3 0 0 0 0-6H6a3 3 0 0 1 0-6h10"/>',
  close: '<path d="m5 5 14 14m0-14L5 19"/>',
  chart: '<path d="M3 4v16h18M6 15l4-5 4 3 7-8"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l4 2"/>',
  check: '<path d="m4 12 5 5L20 6" stroke-width="2.6"/>',
  target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><path d="M12 12 22 2m-4 0v4h4"/>',
  logo: '<path d="M3 6 12 2l9 4v7q0 5-9 9-9-4-9-9zM8 17h8m-4-1V5M5 9l7-2 7 2M7 9l-2 4h4L7 9Zm10 0-2 4h4l-2-4Z" stroke-width="1.25"/>',
};

export function icon(name: keyof typeof drawings) {
  return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${drawings[name]}</svg>`;
}
export const crest: Record<City, keyof typeof drawings> = { capital:"crown", forge:"forge", forest:"pine", farm:"grain" };
export const cargo = (good: Good) => `<span aria-hidden="true" class="cargo ${good}"></span>`;
export const coin = '<img alt="" class="coin" src="./play/coin.webp">';

export function trend(history: number[]) {
  const prices = history.slice(-11);
  const delta = prices.at(-1)! - prices.at(-2)!;
  const min = Math.min(...prices);
  const range = Math.max(1, Math.max(...prices) - min);
  const points = prices.map((price, i) => `${i * 8},${21 - (price - min) * 18 / range}`).join(" ");
  const sign = delta > 0 ? "+" : "";
  return `<span class="trend ${delta > 0 ? "up" : delta < 0 ? "down" : ""}">
    <svg viewBox="-1 0 82 24" aria-hidden="true"><polyline points="${points}" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linejoin="round"/></svg>
    <span>${delta === 0 ? "—" : sign + delta}</span></span>`;
}
