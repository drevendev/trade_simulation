import type { City, Good, Frame, WorldEvent } from "./model";
import type { Geography } from "./geography";
import { relationships } from "./platform/relationships";
import { paintTerrain } from "./terrain";
import { camp, ruins, specialty, village } from "./settlement";
import { icon } from "./art";

export type Layer = "trade" | "prices" | "resources" | "geography" | "prosperity" | "production" | "population" | "infrastructure" | "migration" | "industry";
const roads = document.querySelector<SVGSVGElement>("#roads")!;
const markers = document.querySelector<HTMLElement>("#markers")!;
const viewport = document.querySelector<HTMLElement>("#viewport")!;
const land = document.querySelector<HTMLElement>("#land")!;
let world: Geography;
let paintRoads: ReturnType<typeof paintTerrain>;
let movements = "";
let selected: City;
let layout = "";
let zoom = 1;
let x = 0, y = 0;
let dragging: { x:number; y:number } | undefined;

export function drawWorld(geo: Geography) {
  world = geo;
  selected = geo.towns[0]!.id;
  layout = "";
  movements = "";
  paintRoads = paintTerrain(document.querySelector<HTMLCanvasElement>("canvas.valley")!, world);
  markers.innerHTML = '<div id="journeys" aria-hidden="true"></div>' +
    geo.towns.map(t => `<button id="city-${t.id}" data-city="${t.id}" class="pin" hidden
    style="left:${100*t.x/geo.width}%;top:${100*t.y/geo.height}%">
    <i class="settlement"></i><span class="label"><b></b><small></small></span></button>`).join("");
  roads.innerHTML = geo.roads.map((road,i) => {
    const d = road.points.map(({x,y},n) => (n ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(1)).join("");
    const k = Math.floor(road.points.length/2);
    const p = road.points[k]!, q = road.points[k+1] ?? road.points[k-1]!;
    const angle = Math.atan2(q.y-p.y, q.x-p.x)*180/Math.PI;
    return `<g id="flow-${i}" style="display:none">
      <path d="${d}" class="underlay"/><path d="${d}" class="ribbon"/><path d="${d}" class="motion"/>
      <g transform="translate(${p.x} ${p.y}) rotate(${angle})">
        <path d="M-14 -12 12 0 -14 12 -9 0Z" class="direction"/>
      </g></g>`;
  }).join("") + '<g id="migrations"></g>';
  zoomMap(0);
}

// Migrations are relocations between two towns. Curved arcs distinguish
// their endpoints from the paid freight following the actual road surface.
function showMovements(events: WorldEvent[], frame: Frame) {
  const groups = new Map<string, { from: City; to: City; people: number }>();
  for (const {from,to,people} of events) {
    if (from === to || people <= 0 ||
        frame.settlements[from]!.state === "wild" || frame.settlements[to]!.state === "wild") continue;
    const key = from + "/" + to;
    const group = groups.get(key);
    if (group) group.people += people;
    else groups.set(key, {from,to,people});
  }
  const key = [...groups].map(([route,g]) => route + ":" + g.people).join(",");
  // Keep the CSS animation running between events. Seeking supplies its own
  // recent window, never a queue that would retain a future movement.
  if (movements === key) return;
  movements = key;
  let pins = "", arcs = "";
  for (const {from,to,people} of groups.values()) {
    const a = world.towns.find(t => t.id === from)!;
    const b = world.towns.find(t => t.id === to)!;
    const dx = b.x-a.x, dy = b.y-a.y;
    const bend = Math.min(.38, 165/Math.hypot(dx,dy));
    const cx = a.x + dx*.5 + dy*bend;
    const cy = a.y + dy*.5 - dx*bend;
    const d = `M${a.x} ${a.y} Q${cx} ${cy} ${b.x} ${b.y}`;
    const point = (t: number) => ({
      x: a.x + t*dx + 2*t*(1-t)*dy*bend,
      y: a.y + t*dy - 2*t*(1-t)*dx*bend,
    });
    const mid = point(.44), arrow = point(.72), next = point(.73);
    const angle = Math.atan2(next.y-arrow.y, next.x-arrow.x)*180/Math.PI;
    arcs += `<g class="migration" data-from="${from}" data-to="${to}">
      <path d="${d}" class="trail-edge"/><path d="${d}" class="trail"/>
      <path d="${d}" class="footsteps"/>
      <g transform="translate(${arrow.x} ${arrow.y}) rotate(${angle})">
        <path class="travel-arrow" d="M-11 -10 12 0 -11 10 -7 0Z"/>
      </g>
    </g>`;
    pins += `<span class="party" style="left:${100*mid.x/world.width}%;top:${100*mid.y/world.height}%">
      ${icon("people")}${people}</span>`;
  }
  document.getElementById("migrations")!.innerHTML = arcs;
  document.getElementById("journeys")!.innerHTML = pins;
}

// The seal belongs inside the existing label so collision detection includes
// the whole project marker. A paused project retains its hammer.
const hammer = `<svg viewBox="0 0 20 20" aria-hidden="true" fill="currentColor">
  <path d="m2 15 8-8 3 3-8 8H2Zm4-9 5-5 4 1 4 4-2 2-1-1-2 2 1 1-3 3Z"/></svg>`;

export function paintMap(frame: Frame, city: City, good: Good, layer: Layer,
  names: Record<string,string>, items: Record<Good,string>, fmt:(n:number,p?:number)=>string,
  recent: WorldEvent[], ru: boolean) {
  if (selected !== city && zoom > 1) {
    centerOn(city);
    fit();
  }
  selected = city;
  const shipments = frame.cargo.filter(c => c.good === good);
  land.dataset.layer = layer;
  paintRoads(frame.roadCapacity);
  showMovements(layer === "migration" || layer === "population" ? recent : [], frame);
  world.roads.forEach(({from,to},i) => {
    const group = roads.querySelector<SVGGElement>("#flow-" + i)!;
    const cargo = shipments.find(c => (from === c.from && to === c.to) || (to === c.from && from === c.to));
    const active = layer === "trade" && !!cargo;
    const capacity = frame.roadCapacity[i]!;
    const infrastructure = layer === "infrastructure" && capacity > 0;
    group.dataset.capacity = String(capacity);
    group.style.display = active || infrastructure ? "" : "none";
    group.classList.toggle("active", active);
    if (!active && !infrastructure) return;
    group.dataset.from = cargo?.from ?? from;
    group.dataset.to = cargo?.to ?? to;
    group.classList.toggle("reverse", cargo?.from === to);
    group.classList.toggle("outgoing", cargo?.from === city);
    group.classList.toggle("secondary", from !== city && to !== city);
    group.style.setProperty("--weight", String(infrastructure ? 2 + capacity * .51
      : 5 + 2.8 * (cargo?.quantity ?? 0)));
  });

  const readings = world.towns.map(t => {
    const summary = frame.settlements[t.id]!;
    if (summary.state !== "active") return 0;
    const market = frame.markets[t.id]![good];
    switch (layer) {
      case "population": return summary.population;
      case "migration": return recent.reduce((net, e) =>
        net + (e.to === t.id ? e.people : e.from === t.id ? -e.people : 0), 0);
      case "prosperity": return summary.prosperity * 100;
      case "infrastructure": return summary.works * 100;
      case "production": return market.produced;
      default: return market.price;
    }
  });
  const inhabited = readings.filter((_,i) => frame.settlements[world.towns[i]!.id]!.state === "active");
  const min = Math.min(...inhabited), max = Math.max(...inhabited);
  const sizes: string[] = [];
  world.towns.forEach((town,i) => {
    const pin = document.getElementById("city-" + town.id)!;
    const summary = frame.settlements[town.id]!;
    pin.hidden = summary.state === "wild";
    if (pin.hidden) {
      pin.dataset.state = "wild";
      delete pin.dataset.specialty;
      pin.removeAttribute("aria-pressed");
      sizes.push("wild");
      return;
    }
    const abandoned = summary.state === "ruins";
    const district = abandoned ? undefined : frame.industry?.[town.id];
    const leader = district?.specialty;
    const young = !abandoned && (summary.population < 28 ||
      (summary.founded > 0 && frame.turn-summary.founded < 18));
    if (pin.dataset.stage !== String(summary.stage) || pin.dataset.state !== summary.state ||
        pin.dataset.camp !== String(young) || pin.dataset.specialty !== leader) {
      pin.dataset.stage = String(summary.stage);
      pin.dataset.state = summary.state;
      pin.dataset.camp = String(young);
      if (leader) pin.dataset.specialty = leader;
      else delete pin.dataset.specialty;
      pin.querySelector(".settlement")!.innerHTML = abandoned ? ruins() : young ? camp() : village(town,summary.stage,leader);
    }
    const value = readings[i]!;
    const relative = (value-min)/Math.max(.0001,max-min);
    const resource = layer === "resources" && !abandoned;
    const craft = layer === "industry" ? leader : undefined;
    const project = craft && district?.project;
    const delay = project?.delay;
    const waiting = !delay ? "" : ru ?
      " · Не хватает " + ({cash:"средств", wood:"древесины", stone:"камня", tools:"инструментов"})[delay] :
      " · Waiting for " + (delay === "cash" ? delay : items[delay].toLowerCase());
    const building = project ? (ru ? "Расширение — " : "Expansion — ") + items[project.good] +
      waiting : "";
    const label = abandoned ? (ru ? "Руины" : "Ruins") :
      resource ? items[specialty(town)] : craft ? items[craft] :
      layer === "geography" || layer === "industry" ? "" :
      layer === "migration" ? (value === 0 ? "" : (value > 0 ? "+" : "") + value) :
      layer === "population" ? String(value) : layer === "prosperity" || layer === "infrastructure" ?
      fmt(value,0)+"%" : fmt(value,layer === "production" ? 1 : 2);
    const info = craft ? (ru ? "Специализация · " : "Specialty · ") + label : label;
    const detail = [names[town.id], young && (ru ? "Лагерь" : "Camp"), info, building].filter(Boolean).join(" · ");
    pin.title = detail;
    pin.setAttribute("aria-label", detail);
    pin.setAttribute("aria-pressed", String(town.id === city));
    pin.style.setProperty("--intensity", String(abandoned ? 0 : .2 + .75 * relative));
    pin.dataset.net = value > 0 ? "gain" : value < 0 ? "loss" : "zero";
    const name = pin.querySelector("b")!;
    if (name.textContent !== names[town.id]) name.textContent = names[town.id]!;
    const badge = pin.querySelector("small")!;
    if (craft) {
      if (badge.dataset.craft !== detail) {
        badge.dataset.craft = detail;
        const seal = project ? `<i class="project-seal" title="${building}" aria-hidden="true">${hammer}</i>` : "";
        badge.innerHTML = icon(craft) + `<span class="craft-name">${label}</span>` + seal;
      }
    } else {
      delete badge.dataset.craft;
      if (resource) badge.innerHTML = icon(specialty(town));
      else badge.textContent = label;
    }
    sizes.push(summary.state + (craft ? craft + (project ? "+" : "") : label.length));
  });
  const key = city + layer + good + names[city] + zoom + sizes.join("/") + movements;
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
  markers.querySelectorAll(".abbreviated,.symbolic").forEach(pin => pin.classList.remove("abbreviated","symbolic"));
  const pins = world.towns.flatMap(t => {
    const node = document.getElementById("city-" + t.id)!;
    if (node.hidden) return [];
    const label = node.querySelector<HTMLElement>(".label")!;
    return [{node, label, active: t.id === selected,
      cx: (t.x/world.width-.5)*w*zoom + w/2+x, cy: (t.y/world.height-.5)*h*zoom + h/2+y,
      width: label.offsetWidth, height: label.offsetHeight }];
  }).sort((a,b) => Number(b.active)-Number(a.active));
  const mask = viewport.getBoundingClientRect();
  const boxes = Array.from(document.querySelectorAll("#layers,#calendar,#key,#zoom,.party"), element => {
    const r = element.getBoundingClientRect();
    return {l:r.left-mask.left,t:r.top-mask.top,r:r.right-mask.left,b:r.bottom-mask.top};
  });
  for (const {cx,cy} of pins) {
    const radius = (small ? 12 : 19) * Math.sqrt(zoom);
    boxes.push({ l:cx-radius,r:cx+radius,t:cy-radius,b:cy+radius*.6 });
  }
  for (const {node,label,cx,cy,active,width,height} of pins) {
    if (!active && node.dataset.state === "ruins") continue;
    const gap = (small ? 14 : 21) * Math.sqrt(zoom);
    function place(size: number) {
      const choices = [[0,gap], [0,-height-1.6*gap], [size/2+gap*1.35,-height/2],[-size/2-gap*1.35,-height/2]];
      if (active && land.dataset.layer === "industry") {
        for (const shift of [-size*.35, size*.35]) choices.push([shift,gap],[shift,-height-1.6*gap]);
      }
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
    // Keep the town's name and the two pictograms before falling back to
    // symbols only. Both names remain available to assistive technology.
    if (!placed && label.querySelector(".craft-name")) {
      node.classList.add("symbolic");
      placed = place(label.offsetWidth);
    }
    // No badge to abbreviate when migration is balanced. Use the normal
    // compact fallback so keyboard focus still reveals the entire name.
    if (!placed && !active && label.querySelector("small")!.hasChildNodes()) {
      node.classList.add("abbreviated");
      placed = place(label.offsetWidth);
    }
    if (!placed && active && land.dataset.layer === "industry" && cx >= 0 && cx <= w && cy >= 0 && cy <= h) {
      // In a dense valley there may be no clear space even after shortening.
      // Keep the selected label on the map and reserve it before the others.
      const size = label.offsetWidth;
      const l = Math.max(4,Math.min(w-size-4,cx-size/2));
      const t = cy+gap+height < h-2 ? cy+gap : cy-height-1.6*gap;
      label.style.transform = `translate(${l-cx}px,${t-cy}px)`;
      boxes.push({l,t,r:l+size,b:t+height});
    } else if (!placed) label.style.transform = `translate(-50%,${gap}px)`;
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
