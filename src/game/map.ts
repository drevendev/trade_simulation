import type { City, Good, Frame } from "./model";
import type { Geography } from "./geography";
import { relationships } from "./platform/relationships";
import { paintTerrain } from "./terrain";
import { specialty, village } from "./settlement";
import { icon } from "./art";

export type Layer = "trade" | "prices" | "resources" | "geography" | "prosperity" | "production" | "population" | "infrastructure";
const roads = document.querySelector<SVGSVGElement>("#roads")!;
const markers = document.querySelector<HTMLElement>("#markers")!;
const viewport = document.querySelector<HTMLElement>("#viewport")!;
const land = document.querySelector<HTMLElement>("#land")!;
let world: Geography;
let selected: City;
let layout = "";
let zoom = 1;
let x = 0, y = 0;
let dragging: { x:number; y:number } | undefined;

export function drawWorld(geo: Geography) {
  world = geo;
  selected = geo.towns[0]!.id;
  layout = "";
  paintTerrain(document.querySelector<HTMLCanvasElement>("canvas.valley")!, world);
  markers.innerHTML = geo.towns.map(t => `<button id="city-${t.id}" data-city="${t.id}" class="pin"
    style="left:${100*t.x/geo.width}%;top:${100*t.y/geo.height}%">
    <i class="settlement"></i><span class="label"><b></b><small></small></span></button>`).join("");
  roads.innerHTML = geo.roads.map((road,i) => {
    const d = road.points.map(({x,y},n) => (n ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(1)).join("");
    const k = Math.floor(road.points.length/2);
    const p = road.points[k]!, q = road.points[k+1]!;
    const angle = Math.atan2(q.y-p.y, q.x-p.x)*180/Math.PI;
    return `<g id="flow-${i}">
      <path d="${d}" class="underlay"/><path d="${d}" class="ribbon"/><path d="${d}" class="motion"/>
      <g transform="translate(${p.x} ${p.y}) rotate(${angle})">
        <path d="M-14 -12 12 0 -14 12 -9 0Z" class="direction"/>
      </g></g>`;
  }).join("");
  zoomMap(0);
}

export function paintMap(frame: Frame, city: City, good: Good, layer: Layer,
  names: Record<string,string>, items: Record<Good,string>, fmt:(n:number,p?:number)=>string) {
  if (selected !== city && zoom > 1) {
    centerOn(city);
    fit();
  }
  selected = city;
  const shipments = frame.cargo.filter(c => c.good === good);
  land.dataset.layer = layer;
  world.roads.forEach(({from,to},i) => {
    const group = roads.querySelector<SVGGElement>("#flow-" + i)!;
    const cargo = shipments.find(c => (from === c.from && to === c.to) || (to === c.from && from === c.to));
    const active = layer === "trade" && !!cargo;
    const infrastructure = layer === "infrastructure";
    group.style.display = active || infrastructure ? "" : "none";
    group.classList.toggle("active", active);
    if (!active && !infrastructure) return;
    group.dataset.from = cargo?.from ?? from;
    group.dataset.to = cargo?.to ?? to;
    group.classList.toggle("reverse", cargo?.from === to);
    group.classList.toggle("outgoing", cargo?.from === city);
    group.classList.toggle("secondary", from !== city && to !== city);
    group.style.setProperty("--weight", String(infrastructure ? (frame.roadCapacity[i]! - 10) * .94
      : 5 + 2.8 * (cargo?.quantity ?? 0)));
  });

  const readings = world.towns.map(t => {
    const summary = frame.settlements[t.id]!;
    const market = frame.markets[t.id]![good];
    switch (layer) {
      case "population": return summary.population;
      case "prosperity": return summary.prosperity * 100;
      case "infrastructure": return summary.works * 100;
      case "production": return market.produced;
      default: return market.price;
    }
  });
  const min = Math.min(...readings), max = Math.max(...readings);
  world.towns.forEach((town,i) => {
    const pin = document.getElementById("city-" + town.id)!;
    const summary = frame.settlements[town.id]!;
    if (pin.dataset.stage !== String(summary.stage)) {
      pin.dataset.stage = String(summary.stage);
      pin.querySelector(".settlement")!.innerHTML = village(town,summary.stage);
    }
    const value = readings[i]!;
    const relative = (value-min)/Math.max(.0001,max-min);
    const g = specialty(town);
    const label = layer === "geography" ? "" : layer === "resources" ? icon(g) :
      layer === "population" ? String(value) : layer === "prosperity" || layer === "infrastructure" ?
      fmt(value,0)+"%" : fmt(value,layer === "production" ? 1 : 2);
    const info = layer === "resources" ? items[g] : label;
    const detail = names[town.id] + (info ? " · " + info : "");
    pin.title = detail;
    pin.setAttribute("aria-label", detail);
    pin.setAttribute("aria-pressed", String(town.id === city));
    pin.style.setProperty("--intensity", String(.2 + .75 * relative));
    const name = pin.querySelector("b")!;
    if (name.textContent !== names[town.id]) name.textContent = names[town.id]!;
    const badge = pin.querySelector("small")!;
    if (layer === "resources") badge.innerHTML = label;
    else badge.textContent = label;
  });
  const key = city + layer + good + names[city] + zoom;
  if (layout !== key) {
    layout = key;
    placeLabels();
  }
  return relationships({ nodes: world.towns.map(t=>t.id), edges: shipments }, city);
}

// Position labels in screen space. Keep the selected town legible first,
// then try each neighbour above, below or beside its illustration.
function placeLabels() {
  if (!world) return;
  const w = land.clientWidth, h = land.clientHeight;
  const small = w < 600;
  markers.querySelectorAll(".abbreviated").forEach(pin => pin.classList.remove("abbreviated"));
  const pins = world.towns.map(t => {
    const node = document.getElementById("city-" + t.id)!;
    const label = node.querySelector<HTMLElement>(".label")!;
    return {node, label, active: t.id === selected,
      cx: (t.x/world.width-.5)*w*zoom + w/2+x, cy: (t.y/world.height-.5)*h*zoom + h/2+y,
      width: label.offsetWidth, height: label.offsetHeight };
  }).sort((a,b) => Number(b.active)-Number(a.active));
  const mask = viewport.getBoundingClientRect();
  const boxes = ["layers","calendar","key","zoom"].map(id => {
    const r = document.getElementById(id)!.getBoundingClientRect();
    return {l:r.left-mask.left,t:r.top-mask.top,r:r.right-mask.left,b:r.bottom-mask.top};
  });
  for (const {cx,cy} of pins) {
    const radius = (small ? 12 : 19) * Math.sqrt(zoom);
    boxes.push({ l:cx-radius,r:cx+radius,t:cy-radius,b:cy+radius*.6 });
  }
  for (const {node,label,cx,cy,active,width,height} of pins) {
    const gap = (small ? 14 : 21) * Math.sqrt(zoom);
    function place(size: number) {
      const choices = [[0,gap], [0,-height-1.6*gap], [size/2+gap*1.35,-height/2],[-size/2-gap*1.35,-height/2]];
      for (const [dx,dy] of choices) {
        const l = Math.max(4,Math.min(w-size-4,cx-size/2+dx!)), t = cy+dy!;
        if (cx < 0 || cx > w || t < 2 || t+height > h-2 ||
          boxes.some(box => box.r+3 > l && box.l < l+size+3 && box.b+3 > t && box.t < t+height+3)) continue;
        label.style.transform = `translate(${l-cx}px,${t-cy}px)`;
        boxes.push({l,t,r:l+size,b:t+height});
        return true;
      }
      return false;
    }
    let placed = place(width);
    if (!placed && !active && land.dataset.layer !== "geography") {
      node.classList.add("abbreviated");
      placed = place(label.offsetWidth);
    }
    if (!placed) label.style.transform = `translate(-50%,${gap}px)`;
    node.classList.toggle("compact", !placed && !active);
  }
}

function centerOn(id: City) {
  const town = world.towns.find(t => t.id === id)!;
  x = (.5 - town.x / world.width) * land.clientWidth * zoom;
  y = (.5 - town.y / world.height) * land.clientHeight * zoom;
}

export function zoomMap(amount: number) {
  const prior = zoom;
  zoom = amount ? Math.max(1, Math.min(3, zoom + amount)) : 1;
  if (world && prior === 1 && zoom > prior) {
    centerOn(selected);
  } else {
    x *= zoom/prior;
    y *= zoom/prior;
  }
  fit();
}
function fit() {
  const dx = (zoom - 1) * land.clientWidth / 2;
  const dy = (zoom - 1) * land.clientHeight / 2;
  x = Math.max(-dx, Math.min(dx, x));
  y = Math.max(-dy, Math.min(dy, y));
  land.style.transform = `translate(${x}px, ${y}px) scale(${zoom})`;
  land.style.setProperty("--unzoom", String(1/zoom));
  land.classList.toggle("zoomed", zoom > 1);
  document.querySelector<HTMLButtonElement>("#zoom-in")!.disabled = zoom === 3;
  document.querySelector<HTMLButtonElement>("#zoom-out")!.disabled = zoom === 1;
  land.style.setProperty("--scale-art", String(Math.sqrt(zoom)));
  placeLabels();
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


document.fonts.ready.then(placeLabels);
