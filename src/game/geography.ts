import { deriveKeyedRandom } from "../config/rng";

export interface Point { x: number; y: number }
export interface Town extends Point {
  id: string;
  name: { en: string; ru: string };
  resources: Record<"grain" | "wood" | "stone" | "iron" | "copper", number>;
  // Reference size for local employment and land. Frontier sites start unoccupied.
  population: number;
  frontier: boolean;
}
export interface Road { from: string; to: string; points: Point[]; distance: number }
interface Terrain { elevation: number; forest: number; fertility: number; ore: number }
export interface Geography {
  width: 1672;
  height: 941;
  seed: number;
  towns: Town[];
  roads: Road[];
  rivers: Point[][];
  terrain: (x: number, y: number) => Terrain;
}

const width = 1672, height = 941;
const clamp = (n: number) => Math.min(1, Math.max(0, n));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
type Draw = (key: string) => number;

// Each field has its own keyed lattice. Neither sampling order nor the number
// of points the renderer chooses can change the economic geography.
function field(draw: Draw, key: string, scale: number) {
  const cols = Math.ceil(width / scale) + 2;
  const data = Float32Array.from({ length: cols * (Math.ceil(height / scale) + 2) },
    (_, i) => 2 * draw(key + i) - 1);
  const ease = (t: number) => t * t * (3 - 2 * t);
  return (x: number, y: number) => {
    const u = x / scale, v = y / scale, i = Math.floor(v) * cols + Math.floor(u);
    const t = ease(u % 1);
    return lerp(lerp(data[i]!, data[i + 1]!, t),
      lerp(data[i + cols]!, data[i + cols + 1]!, t), ease(v % 1));
  };
}

// Rivers are laid out in watershed coordinates, from source to estuary.
// Each tributary shares its final vertex with the main channel.
function watershed(draw: Draw, east: boolean) {
  const a = 6.28 * draw("bend"), b = 6.28 * draw("delta"), c = 6.28 * draw("source");
  const channel = (u: number) => height * (.5 + .135 * Math.sin(6 * u + a)
    + .087 * Math.sin(13 * u + b) + .043 * Math.sin(28 * u + c)
    + .017 * Math.sin(67 * u + b) + .007 * Math.sin(137 * u + a));
  const main = Array.from({ length: 210 }, (_, i) => ({
    x: east ? 8 * i : width - 8 * i, y: channel(i / 209),
  }));
  const rivers = [main];
  for (let n = 0; n < 6; n++) {
    const junction = main[Math.floor(33 + 24 * n + 15 * draw("mouth" + n))]!;
    const edge = n % 2 ? height : 0;
    const angle = 6.28 * draw("meander" + n);
    const reach = 95 + 135 * draw("reach" + n);
    const steps = Math.ceil(distance(junction, { x: junction.x + reach, y: edge }) / 8);
    const branch = Array.from({ length: steps }, (_, i) => {
      const t = 1 - i / steps;
      const bend = Math.sin(t * Math.PI) * (37 * Math.sin(10 * t + angle)
        + 14 * Math.sin(23 * t + b) + 5 * Math.sin(46 * t + a));
      const x = junction.x + (east ? -1 : 1) * (reach * t + bend);
      return { x, y: lerp(channel(east ? x / width : 1 - x / width), edge, t) };
    });
    rivers.push([...branch, junction]);
  }
  return rivers;
}

function landscape(draw: Draw, east: boolean, rivers: Point[][]) {
  const step = 6, cols = Math.ceil(width / step) + 1, rows = Math.ceil(height / step) + 1;
  const water = new Float32Array(cols * rows);
  for (const river of rivers) for (const point of river) {
    const cx = point.x / step, cy = point.y / step;
    for (let j = Math.max(0, Math.ceil(cy - 18)); j <= Math.min(rows - 1, cy + 18); j++) {
      for (let i = Math.max(0, Math.ceil(cx - 18)); i <= Math.min(cols - 1, cx + 18); i++) {
        const k = j * cols + i;
        water[k] = Math.max(water[k]!, 1 - Math.sqrt((cx - i) ** 2 + (cy - j) ** 2) / 18);
      }
    }
  }
  const massif = field(draw, "massif", 355), hills = field(draw, "hills", 138);
  const rock = field(draw, "rock", 59), detail = field(draw, "detail", 24);
  const rain = field(draw, "rain", 165), veins = field(draw, "veins", 203);
  const angle = 6.28 * draw("shore");
  const grid: Terrain[] = [];
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const x = step * i, y = step * j, u = east ? x / width : 1 - x / width;
    const v = y / height, bank = water[grid.length]!;
    const ridge = massif(x,y), hill = hills(x,y), outcrop = rock(x,y), noise = detail(x,y);
    const relief = .08 + .72 * Math.abs(2 * v - 1) + Math.max(0, .35 - 1.65 * u)
      + .39 * ridge + .24 * hill + .13 * outcrop + .06 * noise;
    const coast = 5 * (.89 - u) + clamp(24 * (1 - u)) *
      (.26 * Math.sin(10 * v + angle) + .23 * hill + .21 * outcrop + .13 * noise);
    const elevation = Math.min(Math.max(coast, 2 * (.82 + .015 * Math.sin(31 * v + angle) - u)),
      .07 + .93 * clamp(relief) * (1 - .86 * bank));
    const woodland = .55 + .64 * rain(x,y) + .23 * outcrop + .19 * noise;
    const forest = clamp(woodland - .53 * bank - 2 * Math.max(0, elevation - .55));
    const fertility = clamp(.69 + .44 * bank - .57 * elevation - .31 * forest + .11 * hill);
    const ore = clamp(.12 + .72 * elevation + .42 * veins(x,y) + .18 * outcrop);
    grid.push(elevation < 0 ? { elevation, forest: 0, fertility: 0, ore: 0 }
      : { elevation, forest, fertility, ore });
  }
  function terrain(x: number, y: number): Terrain {
    const u = clamp(x / width) * width / step, v = clamp(y / height) * height / step;
    const i = Math.floor(v) * cols + Math.floor(u);
    function sample(key: keyof Terrain) {
      return lerp(lerp(grid[i]![key], grid[i+1]![key], u % 1),
        lerp(grid[i+cols]![key], grid[i+cols+1]![key], u % 1), v % 1);
    }
    return { elevation: sample("elevation"), forest: sample("forest"),
      fertility: sample("fertility"), ore: sample("ore") };
  }
  // Find the contiguous mainland on each scanline. Bound the slope of this
  // envelope to keep roads clear of narrow inlets, including between nodes.
  const shore = Array.from({ length: rows }, (_, j) => {
    // The estuary starts beyond all six confluences.
    let d = Math.floor(width * .78 / step) * step;
    while (d < width && terrain(east ? d : width - d, j * step).elevation >= 0) d += step;
    return d - step;
  });
  for (let j = 1; j < rows; j++) shore[j] = Math.min(shore[j]!, shore[j-1]! + step);
  for (let j = rows - 2; j >= 0; j--) shore[j] = Math.min(shore[j]!, shore[j+1]! + step);
  const inland = (x: number, y: number) => shore[Math.round(y / step)]! - (east ? x : width - x);
  return { terrain, inland };
}

const names = {
  grain: [["Goldfield", "Златополь"], ["Millford", "Мельники"], ["Meadwell", "Луговое"], ["Ryehill", "Ржаницы"]],
  wood: [["Pinewood", "Сосновск"], ["Oakmere", "Дубравино"], ["Birchwood", "Берёзовка"], ["Alderwick", "Ольхово"]],
  stone: [["Highcourt", "Вышеград"], ["Greycliff", "Утёсово"], ["Stonegate", "Каменск"], ["Whitewall", "Белогорье"]],
  iron: [["Ironfell", "Горн"], ["Redforge", "Рудница"], ["Blacktor", "Черногор"], ["Anvilton", "Кузнецк"]],
  copper: [["Copperton", "Медянка"], ["Verdale", "Зелёный Дол"], ["Brassford", "Медный Яр"], ["Redrock", "Рыжий Лог"]],
} as const;
const materials = Object.keys(names) as (keyof Town["resources"])[];

function settle(draw: Draw, { terrain, inland }: ReturnType<typeof landscape>, rivers: Point[][]): Town[] {
  const initial = 4 + Math.floor(draw("count") * 5);
  const count = initial + 3 + Math.floor(draw("frontier") * 2);
  const candidates = [];
  const channels = rivers.flat();
  for (let y = 152; y <= height - 145; y += 31) for (let x = 145; x <= width - 140; x += 31) {
    const land = terrain(x, y);
    if (inland(x, y) < 70 || land.elevation > .61) continue;
    let river = Infinity;
    for (const p of channels) river = Math.min(river, (x - p.x) ** 2 + (y - p.y) ** 2);
    if (river < 24 ** 2) continue;
    const quality = .27 * land.fertility + .16 * land.forest + .21 * land.ore
      + .26 * clamp(1 - river / 105 ** 2) + .27 * draw("plot" + x + ":" + y);
    candidates.push({ x, y, quality, spacing: Infinity });
  }
  const copper = field(draw, "copper", 330);
  const sites = [];
  for (let k = 0; k < count; k++) {
    let score = -Infinity, best;
    for (const p of candidates) {
      if (p.spacing < 185) continue;
      const value = k === 0 ? p.quality - distance(p, { x: width / 2, y: height / 2 }) / 760
        : (p.quality + .86) * Math.min(p.spacing, 560);
      if (value > score) { best = p; score = value; }
    }
    // The surveyed count is an upper bound on very mountainous maps.
    // Never force an extra town on top of a river or existing settlement.
    if (!best) break;
    for (const p of candidates) p.spacing = Math.min(p.spacing, distance(p, best));
    const { x, y } = best;
    // Workable resources come from the surrounding countryside, including
    // highland quarries above an otherwise fertile valley settlement.
    const resources = { grain: 0, wood: 0, stone: 0, iron: 0, copper: 0 };
    for (let j = y - 96; j <= y + 96; j += 24) for (let i = x - 96; i <= x + 96; i += 24) {
      const land = terrain(i,j);
      if (land.elevation < 0) continue;
      const vein = .5 + .43 * copper(i,j);
      resources.grain += land.fertility;
      resources.wood += land.forest;
      resources.stone += land.elevation ** 2;
      resources.iron += land.ore * (1 - vein);
      resources.copper += land.ore * vein;
    }
    sites.push({ x, y, resources });
  }
  // Abundance is relative to the available deposits in this world.
  for (const key of materials) {
    const yields = sites.map(s => s.resources[key]);
    const lo = Math.min(...yields), hi = Math.max(...yields);
    // Survey resolution keeps tiny differences in terrain math out of the economy.
    for (const site of sites) site.resources[key] = hi === lo ? 1 :
      Math.round(1e8 * (site.resources[key] - lo) / (hi - lo)) / 1e8;
  }
  const taken = new Set<string>();
  return sites.map((site, i) => {
    const ranked = [...materials].sort((a,b) => site.resources[b] - site.resources[a]);
    const options = ranked.flatMap(key => [...names[key]].filter(([en]) => !taken.has(en)));
    const [en,ru] = options[Math.floor(draw("name" + i) * Math.min(4, options.length))]!;
    taken.add(en);
    return { ...site, id: "c" + i, frontier: i >= initial, name: { en, ru }, population: 78 + Math.floor(draw("population" + i) * 68) };
  });
}

function connect(towns: Town[], { terrain, inland }: ReturnType<typeof landscape>, draw: Draw): Road[] {
  const step = 18, cols = Math.floor(width / step), rows = Math.floor(height / step);
  const nodes = Array.from({ length: cols * rows }, (_, i) => {
    const x = step * (i % cols + .2 + .6 * draw("roadX" + i));
    const y = step * (Math.floor(i / cols) + .2 + .6 * draw("roadY" + i));
    const { elevation, forest } = terrain(x, y);
    const cost = inland(x, y) < 36 ? Infinity : 1 + .26 * forest + 15 * Math.max(0, elevation - .35) ** 2;
    return { x, y, cost };
  });
  const index = (p: Point) => Math.floor(p.y / step) * cols + Math.floor(p.x / step);
  const neighbors = [-cols-1, -cols, -cols+1, -1, 1, cols-1, cols, cols+1];

  // A* favours passes and open fields. The jittered lattice avoids roads
  // all pointing in the same eight directions.
  function route(from: Town, to: Town) {
    const start = index(from), end = index(to);
    const open = new Set([start]);
    const parent = new Int32Array(nodes.length);
    const cost = new Float64Array(nodes.length).fill(Infinity);
    const estimate = new Float64Array(nodes.length);
    cost[start] = 0;
    while (open.size) {
      let i = -1;
      for (const k of open) if (i < 0 || estimate[k]! < estimate[i]!) i = k;
      if (i === end) break;
      open.delete(i);
      for (const offset of neighbors) {
        const k = i + offset;
        if (!nodes[k] || Math.abs(k % cols - i % cols) > 1) continue;
        const next = cost[i]! + distance(nodes[i]!, nodes[k]!) * nodes[k]!.cost;
        if (next >= cost[k]!) continue;
        cost[k] = next;
        estimate[k] = next + distance(nodes[k]!, nodes[end]!);
        parent[k] = i;
        open.add(k);
      }
    }
    if (!Number.isFinite(cost[end])) throw Error("No road to " + to.id);
    const path: Point[] = [{ x: to.x, y: to.y }];
    for (let i = parent[end]!; i !== start; i = parent[i]!) path.push(nodes[i]!);
    path.push({ x: from.x, y: from.y });
    path.reverse();
    return path.map((p, i) => i === 0 || i === path.length - 1 ? p : {
      x: (path[i-1]!.x + 2 * p.x + path[i+1]!.x) / 4,
      y: (path[i-1]!.y + 2 * p.y + path[i+1]!.y) / 4,
    });
  }
  // Gabriel graph: connect pairs whose diameter circle is empty. This
  // includes a spanning tree and permits short alternate trading routes.
  const roads: Road[] = [];
  for (const a of towns) for (const b of towns) {
    if (a.id >= b.id) continue;
    // Keep the original connected network even where an unoccupied site
    // separates two founders. New links follow the surveyed mainland too.
    const frontier = a.frontier || b.frontier;
    if (towns.some(p => p !== a && p !== b && (frontier || !p.frontier) &&
      (p.x-a.x) * (p.x-b.x) + (p.y-a.y) * (p.y-b.y) <= 0)) continue;
    const points = route(a,b);
    const length = points.reduce((s,p,i) => i ? s + distance(p, points[i-1]!) : 0, 0);
    roads.push({ from:a.id, to:b.id, points, distance:length });
  }
  return roads;
}

export function generateWorld(seed: number): Geography {
  const draw: Draw = key => deriveKeyedRandom({ seed, tick: 0, phase: "geography", key });
  const east = draw("coast") < .5;
  const rivers = watershed(draw, east);
  const land = landscape(draw, east, rivers);
  const { terrain } = land;
  const main = rivers[0]!;
  const mouth = main.findIndex(p => terrain(p.x,p.y).elevation < 0);
  if (mouth >= 0) main.length = mouth + 1;
  const towns = settle(draw, land, rivers);
  const roads = connect(towns, land, draw);
  return { width, height, seed, rivers, towns, roads, terrain };
}
