/// <reference lib="dom" />
import type { Geography, Point } from "./geography";

type Pen = CanvasRenderingContext2D;
type Random = () => number;
const clamp = (x: number) => Math.max(0, Math.min(1, x));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

// Private ink stream. No decorative choice can change a town or a market.
function ink(seed: number): Random {
  let state = seed ^ 0x13d589a2;
  return () => {
    state = Math.imul(1664525, state) + 1013904223 | 0;
    return (state >>> 0) / 4294967296;
  };
}

function paper(w: number, h: number) {
  const layer = document.createElement("canvas");
  layer.width = w;
  layer.height = h;
  return layer.getContext("2d")!;
}

function line(c: Pen, color: string, width: number) {
  c.strokeStyle = color;
  c.lineWidth = width;
  c.stroke();
}

function fill(c: Pen, color: string) {
  c.fillStyle = color;
  c.fill();
}

function stroke(c: Pen, points: Point[]) {
  c.beginPath();
  for (const p of points) c.lineTo(p.x, p.y);
}

function noiseField(random: Random) {
  const size = 256;
  const table = Float32Array.from({ length: size * size }, () => random() - .5);
  const at = (x: number, y: number) => table[(x & 255) + ((y & 255) << 8)]!;
  return (x: number, y: number) => {
    const i = Math.floor(x), j = Math.floor(y);
    return mix(mix(at(i, j), at(i+1, j), x-i), mix(at(i, j+1), at(i+1, j+1), x-i), y-j);
  };
}

// A single shaded wash. Use the same height field as roads and settlements.
// The ink at sea level follows the local slope, so even a flat beach has an
// outline, a thin strip of sand and a band of pale shallows.
function landscape(c: Pen, world: Geography, noise: ReturnType<typeof noiseField>, random: Random) {
  const { width, height, terrain } = world;
  const wash = paper(width, height);
  const image = wash.createImageData(width, height);
  const data = image.data;
  const pixels = new Uint32Array(data.buffer);
  const sea = wash.createImageData(width, height);
  const water = new Uint32Array(sea.data.buffer);
  const mouth = world.rivers[0]!.at(-1)!;
  const spacing = 6;
  // Repeat only the tiny paper fibres. The broader washes, coast and
  // hillshade all follow the geography of this particular valley.
  const fibres = Float32Array.from({ length: 256 * 256 }, (_, k) => noise((k%256)/6, (k>>8)/2));
  // Sample the coarse relief once, including tree and wave placement.
  const grid = Array.from({ length: Math.ceil(height/spacing) + 1 },
    (_, j) => Array.from({ length: Math.ceil(width/spacing) + 1 },
      (_, i) => terrain(Math.min(width, i*spacing), Math.min(height, j*spacing))));
  const siteAt = (x: number, y: number) => grid[Math.round(y/spacing)]![Math.round(x/spacing)]!;

  for (let y = 0, k = 0; y < height; y++) {
    const row = Math.floor(y / spacing);
    const top = grid[row]!, bottom = grid[row+1]!;
    const fy = y % spacing / spacing;
    for (let i = 0; i < top.length - 1; i++) {
      const a = top[i]!, b = top[i+1]!, d = bottom[i]!, e = bottom[i+1]!;
      const tone = noise(i*spacing/32, y/21), nextTone = noise((i+1)*spacing/32,y/21);
      const z = mix(a.elevation, d.elevation, fy);
      const dx = (mix(b.elevation, e.elevation, fy) - z) / spacing;
      const left = mix(a.forest, d.forest, fy), right = mix(b.forest, e.forest, fy);
      const lo = mix(a.fertility, d.fertility, fy), hi = mix(b.fertility, e.fertility, fy);
      for (let j = 0, x = i * spacing; j < spacing && x < width; j++, x++, k += 4) {
        const fx = j / spacing;
        const dy = mix(d.elevation - a.elevation, e.elevation - b.elevation, fx) / spacing;
        const slope = .00055 + Math.abs(dx) + Math.abs(dy);
        const cloud = mix(tone, nextTone, fx), fibre = fibres[(x&255) + ((y&255)<<8)]!;
        const h = z + dx * j + slope * (cloud * 8 + fibre * 2.4);
        const coast = h / slope;
        const grain = 17 * (random() - .5) + 16 * fibre + 13 * cloud;
        let r: number, g: number, blue: number;
        if (h < 0) {
          const surf = Math.exp(coast / 29);
          const glaze = grain * .54 + 13 * noise(x/129,y/68) + surf * 24;
          const ripple = Math.abs(coast + 4) < .75 || Math.abs(coast + 10) < .45;
          const outlet = (x-mouth.x)**2 + (y-mouth.y)**2 < 24**2;
          const tint = outlet ? grain*.56 + 9 : glaze + (ripple ? 16 : 0) - (coast > -1.15 ? 60 : 0);
          r = 139 + tint; g = 180 + tint; blue = 193 + tint;
        } else {
          const wood = clamp(mix(left, right, fx) + cloud * .2);
          const hill = clamp((h - .32) * 2.5);
          const fields = clamp(mix(lo, hi, fx));
          const light = 68 * (clamp(.5 + (dx + dy) * 64) - .5);
          const inked = h % .044 < slope * .65 && fibre > -.17;
          const tint = grain + light * (.54 + hill * .46) - (inked ? 28 : 0);
          r = 240 - wood * 80 - hill * 33 + fields * 5 + tint;
          g = 224 - wood * 52 - hill * 27 + fields * 4 + tint;
          blue = 189 - wood * 68 - hill * 17 - fields * 10 + tint;
          if (coast < 5) {
            r = 234 + grain; g = 213 + grain; blue = 174 + grain;
          }
        }
        data[k] = r; data[k+1] = g; data[k+2] = blue; data[k+3] = 255;
        if (h < 0) water[k>>2] = pixels[k>>2]!;
      }
    }
  }
  wash.putImageData(image, 0, 0);
  c.drawImage(wash.canvas, 0, 0);
  // Overprint the shoreline after drawing the river delta, mountain slopes
  // and field boundaries, so they stop at the exact edge of every inlet.
  wash.putImageData(sea, 0, 0);
  for (const color of ["#405e6677", "#fffde68f"]) {
    wash.beginPath();
    for (let i = 0; i < 11400; i++) {
      const x = random() * width, y = random() * height;
      if (siteAt(x, y).elevation > -.027) continue;
      wash.moveTo(x, y);
      wash.lineTo(x + 2 + random() * 11, y + random() - .5);
    }
    line(wash, color, .8);
  }
  return {shore: wash.canvas, siteAt};
}

// A patchwork of shared, warped boundaries, with crop rows following the
// long or short side of each plot. The paths of the river and roads cut it.
function fields(c: Pen, world: Geography, random: Random, noise: ReturnType<typeof noiseField>) {
  const { width, height, terrain } = world;
  const patch = (x: number, y: number) => ({
    x: x + 47 * noise(x/105, y/90) + 17 * noise(x/41, y/41),
    y: y + 34 * noise(x/110+45, y/76) + 14 * noise(x/41+13, y/31),
  });
  const colors = ["#edcf83", "#d9c386", "#f7e9bc", "#bdc480", "#eedfa9"];
  const between = (a: Point, b: Point, t: number) => ({x: mix(a.x, b.x, t), y: mix(a.y, b.y, t)});
  for (let y = -40; y < height; y += 39) for (let x = -60; x < width; x += 62) {
    const site = terrain(x+31,y+20);
    if (site.elevation < .04 || site.elevation > .58 || site.forest > .52 ||
        site.fertility < .43 + random() * .28) continue;
    const plot = [patch(x, y), patch(x+62, y), patch(x+62, y+39), patch(x, y+39)];
    c.globalAlpha = .61;
    stroke(c, plot);
    c.closePath();
    fill(c, colors[Math.floor(random() * colors.length)]!);
    line(c, "#695a3b", .8);
    if (random() < .5) plot.push(plot.shift()!);
    c.beginPath();
    const rows = 8 + Math.floor(random() * 10);
    for (let i = 1; i < rows; i++) {
      const a = between(plot[0]!, plot[1]!, i/rows);
      const b = between(plot[3]!, plot[2]!, i/rows);
      c.moveTo(a.x, a.y);
      c.lineTo(b.x, b.y);
    }
    line(c, "#95733b", .7);
    c.globalAlpha = 1;
  }
}

// Midpoint subdivision keeps the tops of the mountains craggy at high zoom.
function ridge(random: Random, a: Point, b: Point, depth: number): Point[] {
  if (!depth) return [a];
  const r = (random() - .5) * .32;
  const m = { x: (a.x+b.x)/2 + r*(a.y-b.y), y: (a.y+b.y)/2 + r*(b.x-a.x) };
  return [...ridge(random, a, m, depth-1), ...ridge(random, m, b, depth-1)];
}

function mountain(c: Pen, random: Random, x: number, y: number, size: number) {
  const peak = { x, y: y - size };
  const toe = { x: x + size * (random() - .38), y };
  const seam = ridge(random, peak, toe, 4);
  const snow = clamp((size - 28) / 50);
  for (const side of [-1, 1]) {
    const foot = { x: x + side * size * (1.1 + random()), y: y - size * random() * .23 };
    const rim = ridge(random, peak, foot, 5);
    const light = side === -1;
    const color = c.createLinearGradient(x, peak.y, x, y);
    const rock = light ? "#d6cbb0" : "#8a7f74";
    color.addColorStop(0, snow > 0 ? (light ? "#fff9ec" : "#d3d0c8") : rock);
    color.addColorStop(.15 + snow*.55, rock);
    color.addColorStop(1, "#c8b48700");
    stroke(c, [...rim, foot, toe, ...seam.slice().reverse()]);
    c.fillStyle = color;
    c.fill();

    c.beginPath();
    for (let j = 1; j < rim.length; j++) {
      const r = rim[j]!;
      const base = seam[Math.floor(j/2)]!;
      const length = (.32 + random() * .68);
      const end = {
        x: mix(r.x, base.x + (foot.x - toe.x) * j / 43, length) + side*size*.14,
        y: mix(r.y, y, length),
      };
      const striation = ridge(random, r, end, 3);
      c.moveTo(r.x, r.y);
      for (const p of striation) c.lineTo(p.x,p.y);
    }
    line(c, light ? "#76655485" : "#493f38a8", light ? .62 : .86);
    stroke(c, rim);
    line(c, "#534739b0", 1.12);
  }
  stroke(c, seam);
  line(c, "#4c4136ac", 1);
}

// Pre-ink individual tree silhouettes, not whole groves, so dense woodland
// only needs a series of small stamp impressions in back-to-front order.
function tree(c: Pen, x: number, random: Random, pine: boolean, autumn: boolean) {
  c.save();
  c.translate(x, 0);
  c.scale(2, 2);
  c.translate(10, 25);
  c.beginPath();
  c.ellipse(2, 0, 7, 2.3, .18, 0, 2 * Math.PI);
  fill(c, "#57483163");
  c.beginPath();
  c.moveTo(0, .6); c.lineTo(0, -6);
  line(c, "#463826", 1.8);
  c.beginPath();
  if (pine) {
    for (const side of [-1, 1]) {
      for (let i = 0; i <= 5; i++) {
        const n = side < 0 ? i : 5 - i;
        const w = 1 + n * .95 + random() * 1.8;
        const y = -21 + n * 3.75;
        c.lineTo(side * w, y);
        c.lineTo(side * (w - 2.5), y + (side < 0 ? -.7 : -2));
      }
    }
    c.lineTo(0, -24);
  } else {
    for (let i = 0; i < 29; i++) {
      const t = i * Math.PI * 2 / 29;
      const r = 5.7 + random() * 2.1;
      c.lineTo(Math.cos(t)*r, -11 + Math.sin(t)*r*1.35);
    }
  }
  c.closePath();
  const color = c.createLinearGradient(-6,-18,5,-4);
  color.addColorStop(0, autumn ? "#ffdd72" : pine ? "#acb674" : "#c8ca78");
  color.addColorStop(.52, autumn ? "#cd873a" : pine ? "#5d693b" : "#859450");
  color.addColorStop(1, autumn ? "#946231" : "#39492e");
  c.fillStyle = color;
  c.fill();
  line(c, "#3b3729", .93);
  c.clip();
  c.beginPath();
  for (let i = 0; i < 22; i++) {
    const x = random() * 12 - 6, y = random() * 16 - 21;
    c.moveTo(x, y); c.lineTo(x + Math.sign(x) * 2, y + random() * 4);
  }
  line(c, "#352c2488", .82);
  c.restore();
}

function waterways(c: Pen, rivers: Point[][], random: Random, noise: ReturnType<typeof noiseField>) {
  // Trace paired banks along the local normal. Tiny variations in width
  // break up the ink as the channel broadens from headwaters to estuary.
  const channels = rivers.map((river,n) => river.map(({x,y},i) => {
    const prev = river[Math.max(0,i-1)]!, next = river[Math.min(i+1,river.length-1)]!;
    const length = Math.hypot(next.x-prev.x,next.y-prev.y) || 1;
    const t = i / (river.length-1);
    const flare = n ? 0 : 13 * Math.max(0, 1 - (river.length-1-i)/5) ** 2;
    const radius = (n ? 1 + t*2.7 : 2 + t*7) * (1 + noise(x/32,y/32)*.65) + flare;
    return { x, y, radius, nx:(next.y-prev.y)/length, ny:(prev.x-next.x)/length };
  }));
  const water = new Path2D();
  channels.forEach((points,n) => {
    const start = points[0]!, end = points.at(-1)!;
    const path = new Path2D();
    for (const side of [-1,1]) {
      for (const p of side < 0 ? points : points.slice().reverse()) {
        path.lineTo(p.x + p.nx*p.radius*side, p.y + p.ny*p.radius*side);
      }
    }
    path.closePath();
    water.addPath(path);
    // Let the estuary open into the sea instead of capping it with a line.
    const direction = Math.sign(start.x-end.x);
    for (const [width, color] of [[8,"#a8915d75"],[5,"#ecd5a0"],[2.7,"#655c46"]] as const) {
      if (n) c.strokeStyle = color;
      else {
        const fade = c.createLinearGradient(end.x+direction*22, end.y, end.x, end.y);
        fade.addColorStop(0, color);
        fade.addColorStop(1,"transparent");
        c.strokeStyle = fade;
      }
      c.lineWidth = width;
      c.stroke(path);
    }
  });
  c.fillStyle = "#98bfcd";
  c.fill(water);
  for (const channel of channels) {
    c.beginPath();
    for (const p of channel) {
      for (let i = 0; i < 7; i++) {
        const pos = (random()*2-1)*p.radius*.85;
        const x = p.x + p.nx*pos, y = p.y + p.ny*pos;
        c.moveTo(x,y);
        c.lineTo(x - p.ny*(2+random()*5), y + p.nx*(2+random()*5));
      }
    }
    line(c, "#efeed472", .7);
  }
  return water;
}

// The terrain is immutable. Keep it free of roads so seeking backwards
// restores the original woodland, including at the sites of future bridges.
function roadPainter(canvas: HTMLCanvasElement, background: HTMLCanvasElement, world: Geography, water: Path2D) {
  const c = canvas.getContext("2d", { alpha: false })!;
  c.scale(canvas.width / world.width, canvas.height / world.height);
  c.lineCap = c.lineJoin = "round";
  const paths = world.roads.map(road => {
    const path = new Path2D();
    for (const p of road.points) path.lineTo(p.x,p.y);
    return path;
  });
  let previous: string | undefined;
  return (capacity: number[]) => {
    // At most a quarter of a map pixel per step. No canvas work for price
    // changes, zoom, hover or a small capacity change in the same interval.
    const widths = capacity.map(value => value > 0 ? 2 + Math.round(Math.min(32,value) * .75)/4 : 0);
    const key = widths.join(",");
    if (previous === key) return;
    previous = key;
    c.drawImage(background, 0, 0, world.width, world.height);
    const coat = (offset: number, color: string, dash: number[] = []) => {
      c.strokeStyle = color;
      c.setLineDash(dash);
      paths.forEach((path, i) => {
        const width = widths[i]!;
        if (width <= 0 || width + offset <= 0) return;
        c.lineWidth = width + offset;
        c.stroke(path);
      });
    };
    // Fine earth tracks gradually gain a bright paved centre. The final
    // strokes are clipped to the channel and form timber bridge decking.
    coat(3.5, "#fff3c897");
    coat(0, "#684628");
    coat(-1.6, "#d99958");
    coat(-3.2, "#f9d99d");
    c.save();
    c.clip(water);
    c.lineCap = "butt";
    coat(2.4, "#392f23");
    coat(0, "#8e6446");
    coat(0, "#e8c599", [2.5, .85]);
    c.restore();
  };
}

export function paintTerrain(canvas: HTMLCanvasElement, world: Geography) {
  const { seed, width, height, rivers, terrain } = world;
  const towns = world.towns.filter(t => !t.frontier);
  const scale = Math.min(1.5, Math.max(1, canvas.clientWidth * devicePixelRatio / width));
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const c = paper(canvas.width, canvas.height);
  c.scale(canvas.width / width, canvas.height / height);
  c.lineCap = c.lineJoin = "round";
  const random = ink(seed);
  const noise = noiseField(random);
  const { shore, siteAt } = landscape(c, world, noise, random);
  fields(c, world, random, noise);

  // Only inhabited sites at genesis and the riverbanks shape the clearings.
  const columns = Math.ceil(width / 4);
  const index = (x: number, y: number) => Math.floor(x/4) + Math.floor(y/4)*columns;
  const mask = new Uint8Array(columns * Math.ceil(height/4));
  function reserve(x: number, y: number, radius: number, level: number) {
    for (let py = Math.max(y - radius, 0); py < Math.min(y+radius, height); py += 4) {
      for (let px = Math.max(x - radius, 0); px < Math.min(x+radius, width); px += 4) {
        if ((px-x)**2 + (py-y)**2 > radius**2) continue;
        const k = index(px, py);
        mask[k] = Math.max(mask[k]!, level);
      }
    }
  }
  const bank = 1, clear = 2;
  for (const {x,y} of towns) reserve(x, y, 35, clear);
  rivers.forEach((river,i) => river.forEach(({x,y}) => {
    reserve(x, y, i ? 19 : 27, bank);
    reserve(x, y, i ? 7 : 12, clear);
  }));

  const peaks = [];
  for (let y = 0; y < height; y += 37) for (let x = 0; x < width; x += 43) {
    const px = x + random() * 42, py = y + random() * 36;
    if (px >= width || py >= height || mask[index(px,py)]) continue;
    const h = terrain(px, py).elevation;
    if (h < .53 + random() * .16 || towns.some(t => Math.hypot(t.x-px, t.y-py) < 70)) continue;
    const size = (18 + (h-.53)*106) * (.7 + .55*random());
    peaks.push({x: px, y: py + size*.48, size});
  }
  peaks.sort((a,b) => a.y - b.y);
  for (const p of peaks) mountain(c, random, p.x, p.y, p.size);
  const water = waterways(c, rivers, random, noise);
  c.drawImage(shore, 0, 0);

  const trees = paper(24 * 44, 58);
  for (let i = 0; i < 24; i++) tree(trees, i*44, random, i < 8, i >= 16);
  for (let y = 0; y < height; y += 5.5) for (let x = 0; x < width; x += 6.5) {
    const px = x + random() * 6.5, py = y + random() * 5.5;
    const zone = mask[index(px,py)];
    if (px >= width || py >= height || zone === clear) continue;
    const {forest, elevation} = siteAt(px, py);
    if (elevation < .012 || elevation > .62) continue;
    const waterside = zone === bank || elevation < .045;
    const density = forest + noise(px/55,py/38)*.74 + noise(px/15,py/12)*.26;
    if (density + (waterside ? .46 : 0) < .33 + random() * .46) continue;
    const pine = !waterside && random() < forest * 1.25;
    const kind = pine ? 0 : random() < .24 ? 16 : 8;
    const stamp = kind + Math.floor(random()*8);
    const size = (.3 + random()*.32) * (pine ? 1.3 : 1);
    c.drawImage(trees.canvas, stamp*44,0,44,58, px-10*size, py-25*size, size*22, size*29);
  }
  return roadPainter(canvas, c.canvas, world, water);
}
