import { cities, type City, type Trip } from "./economy";
import { crest, icon } from "./art";

const position = {
  capital: [823, 557],
  forest: [320, 335],
  forge: [1334, 321],
  farm: [360, 760],
} as const;

// Roads follow the painted passes and bridge. Coordinates run towards the hub.
const roads = {
  forest: "M352 267 C455 323 311 373 447 392 S431 411 586 443 Q625 533 817 511",
  forge: "M1320 309 C1190 396 1322 354 1216 416 S1270 459 1083 508 Q1060 516 1061 541 L837 514",
  farm: "M452 649 C636 636 468 577 634 570 S704 520 812 515",
};
type Branch = keyof typeof roads;
function route(from: City, to: City): Branch[] {
  return [from, to].filter((c): c is Branch => c !== "capital");
}

export function paintMap(from: City, to: City, names: Record<City, string>, trips: Trip[], day: number, launched?: Trip) {
  const preview = route(from, to);
  const traffic = trips.flatMap(t => route(t.from, t.to));
  const svg = document.querySelector<SVGSVGElement>("#roads")!;
  svg.innerHTML = (Object.keys(roads) as Branch[]).map(id => {
    const active = traffic.includes(id);
    return `<g class="${active ? "moving" : preview.includes(id) ? "preview" : ""}">
      <path id="road-${id}" class="track" d="${roads[id]}"/>
      <path class="dashes" d="${roads[id]}"/>
    </g>`;
  }).join("");
  document.querySelector("#markers")!.innerHTML = cities.map(city => {
    const [x,y] = position[city];
    return `<button id="city-${city}" data-city="${city}" class="marker ${city}" aria-pressed="${from === city}"
      style="left:${100*x/1672}%;top:${100*y/941}%">
        <span class="seal">${icon(crest[city])}</span>${names[city]}
        ${city === to ? icon("flag") : ""}
      </button>`;
  }).join("");

  const wagons = document.querySelector("#wagons")!;
  wagons.replaceChildren();
  const used = new Map<string, number>();
  for (const trip of trips) {
    const path = route(trip.from, trip.to);
    // Each spoke takes its own travel time. A two-day mountain pass
    // occupies two day steps even when paired with a short road.
    const elapsed = day - trip.depart;
    const firstLeg = path[0] === "forge" ? 2 : 1;
    const index = elapsed < firstLeg ? 0 : 1;
    const branch = path[index]!;
    const road = svg.querySelector<SVGPathElement>("#road-" + branch)!;
    const fraction = (elapsed - index * firstLeg + 0.5) / (branch === "forge" ? 2 : 1);
    const count = used.get(branch) ?? 0;
    used.set(branch, count + 1);
    const wagon = document.createElement("span");
    wagon.className = "caravan";
    wagon.style.setProperty("--n", String(count));
    wagon.innerHTML = icon("wagon");
    wagons.append(wagon);
    const length = road.getTotalLength();
    function place(amount: number) {
      const progress = amount * fraction;
      const point = road.getPointAtLength(length * (branch === trip.from ? progress : 1 - progress));
      wagon.style.left = 100 * point.x / 1672 + "%";
      wagon.style.top = 100 * point.y / 941 + "%";
    }
    if (launched !== trip || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      place(1);
      continue;
    }
    // Only the just-committed order moves. Animation never advances the clock.
    const start = performance.now();
    function travel(time: number) {
      if (!wagon.isConnected) return;
      const progress = Math.min(1, (time - start) / 800);
      place(1 - (1 - progress) ** 2);
      if (progress < 1) requestAnimationFrame(travel);
    }
    travel(start);
  }
}

export const compass = `<svg class="compass" viewBox="-50 -50 100 100" aria-hidden="true">
  <circle r="30" fill="#16292c66" stroke="currentColor"/><circle r="26" fill="none" stroke="currentColor" stroke-dasharray="1 3.08" stroke-width="3"/>
  ${[0,90,180,270].map(deg => `<g transform="rotate(${deg})" stroke="currentColor">
      <path d="M0 -39 7 0 0 0Z M0 0 17 17 7 0" fill="#f3d9a2"/>
      <path d="M0 -39 -7 0H0Z M0 0 17 17 0 7" fill="#54452f"/></g>`).join("")}
  <circle r="4" fill="#213339" stroke="currentColor"/>
  <path d="M-3 -41v-7l6 7v-7" fill="none" stroke="currentColor" stroke-width="1.5"/>
</svg>`;

const atlas = document.querySelector<HTMLElement>("#atlas")!;
const land = document.querySelector<HTMLElement>("#land")!;
let zoom = 1;
let x = 0, y = 0;
let dragging: { x:number; y:number } | undefined;

export function zoomMap(amount: number) {
  zoom = amount ? Math.max(1, Math.min(2.5, zoom + amount)) : 1;
  fit();
}
function fit() {
  const dx = (zoom - 1) * atlas.clientWidth / 2;
  const dy = (zoom - 1) * atlas.clientHeight / 2;
  x = Math.max(-dx, Math.min(dx, x));
  y = Math.max(-dy, Math.min(dy, y));
  land.style.transform = `translate(${x}px, ${y}px) scale(${zoom})`;
  land.style.setProperty("--unzoom", String(1/zoom));
  land.classList.toggle("zoomed", zoom > 1);
  document.querySelector<HTMLButtonElement>("#zoom-in")!.disabled = zoom === 2.5;
  document.querySelector<HTMLButtonElement>("#zoom-out")!.disabled = zoom === 1;
}

land.addEventListener("pointerdown", e => {
  if (zoom === 1 || (e.target as Element).closest("button")) return;
  land.setPointerCapture(e.pointerId);
  dragging = { x: e.clientX - x, y: e.clientY - y };
});
land.addEventListener("pointermove", e => {
  if (!dragging || !land.hasPointerCapture(e.pointerId)) return;
  x = e.clientX - dragging.x;
  y = e.clientY - dragging.y;
  fit();
});
land.addEventListener("lostpointercapture", () => { dragging = undefined; });
window.addEventListener("resize", fit);
