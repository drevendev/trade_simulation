import { cities, type City, type Good, type Frame } from "./model";
import { relationships } from "./platform/relationships";

// Painted coordinates are independent of CSS canvas size and zoom.
const points = {
  capital: [722, 486],
  forest: [312, 265],
  forge: [1334, 288],
  farm: [349, 751],
} as const;

// Paths run from a province to the hub. The sign of this turn’s net cargo
// determines which way the arrows point for the selected good on this turn.
const links = {
  forest: "M312 265 C375 302 427 292 430 356 S480 362 542 421 S590 425 722 486",
  forge: "M1334 288 C1230 303 1254 340 1157 346 S1060 407 988 397 S944 418 898 419 S921 436 722 486",
  farm: "M349 751 C486 706 420 689 486 639 S607 608 613 554 S680 540 722 486",
};
const spokes = Object.keys(links) as (keyof typeof links)[];
const roads = document.querySelector<SVGSVGElement>("#roads")!;
roads.innerHTML = spokes.map(id => `<g id="flow-${id}">
    <path d="${links[id]}" class="underlay"/>
    <path d="${links[id]}" class="ribbon"/>
    <path d="${links[id]}" class="motion"/>
    <path d="M-10 -9 5 0 -10 9" class="direction"/>
  </g>`).join("");

document.querySelector("#markers")!.innerHTML = cities.map(id => {
  const [x,y] = points[id];
  return `<button id="city-${id}" data-city="${id}" class="pin ${id}"
    style="left:${100*x/1672}%;top:${100*y/941}%">
    <span><b></b><small></small></span></button>`;
}).join("");

export function paintMap(frame: Frame, city: City, good: Good, names: Record<City,string>, format: (n:number) => string) {
  const edges: {from: City; to: City}[] = [];
  for (const id of spokes) {
    const cargo = frame.markets[id][good];
    const net = cargo.imported - cargo.exported;
    const group = roads.querySelector<SVGGElement>("#flow-" + id)!;
    group.style.display = net === 0 ? "none" : "";
    if (!net) continue;
    const edge = net < 0 ? { from: id, to: "capital" as const } : { from: "capital" as const, to: id };
    edges.push(edge);
    const path = group.querySelector<SVGPathElement>(".ribbon")!;
    const length = path.getTotalLength() * .48;
    const {x, y} = path.getPointAtLength(length);
    const next = path.getPointAtLength(length + 4);
    const angle = Math.atan2(next.y-y, next.x-x) * 180/Math.PI + (net > 0 ? 180 : 0);
    group.querySelector(".direction")!.setAttribute("transform", `translate(${x} ${y}) rotate(${angle}) scale(1.7)`);
    group.classList.toggle("reverse", net > 0);
    group.classList.toggle("secondary", city !== "capital" && city !== id);
    group.style.setProperty("--weight", String(5 + 2.8 * Math.abs(net)));
  }

  for (const id of cities) {
    const button = document.querySelector<HTMLButtonElement>("#city-" + id)!;
    button.setAttribute("aria-pressed", String(id === city));
    button.querySelector("b")!.textContent = names[id];
    button.querySelector("small")!.textContent = format(frame.markets[id][good].price);
  }
  return relationships({ nodes: cities, edges }, city);
}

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
