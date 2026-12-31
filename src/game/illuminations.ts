import type { Town } from "./geography";
import type { Good, Settlement } from "./model";

// Each town keeps its own landscape and arms across changes of fortune.
// The engravings draw no random numbers from the simulation.
function plate(town: Town, seed: number) {
  let key = seed;
  for (const c of town.id) key = Math.imul(key ^ c.charCodeAt(0), 16777619);
  return () => {
    key = (Math.imul(1664525, key) + 1013904223) >>> 0;
    return key / 4294967296;
  };
}

const repeat = (count: number, draw: (i: number) => string) =>
  Array.from({ length: count }, (_, i) => draw(i)).join("");
const path = (fill: string, d: string) => `<path fill="${fill}" d="${d}"/>`;
const ink = "#202835", gilt = "#f4cc7c", ivory = "#fff1bd";

const enamels = [
  ["#9c3836", "#682331"], ["#205174", "#163152"], ["#276252", "#143f40"],
  ["#764367", "#48233e"], ["#237385", "#184456"], ["#b45233", "#7d2c28"],
];

// Charges are centred on the shield, cut out with even-odd winding.
const charges = [
  // Castle
  "M13 21h4v4h3v-4h4v7h2V17h4v11h2v-7h4v4h3v-4h4v9l-3 3v11H16V33l-3-3ZM24 44v-6a4 4 0 0 1 8 0v6ZM19 30v5h2v-5Zm16 0v5h2v-5Z",
  // Stag
  "M24 28Q10 25 13 14l3 7 3 1-1-8 4 9 4 3h4l4-3 4-9-1 8 3-1 3-7Q46 25 32 28l-1 2 9-2-6 7-3 11-3 2-3-2-3-11-6-7 9 2ZM23 33l3 4v-3Zm10 0-3 4v-3Z",
  // Eight-pointed star
  "M28 13l3 11 8-5-5 9 11 3-11 3 5 9-8-5-3 11-3-11-8 5 5-9-11-3 11-3-5-9 8 5ZM28 26l-4 5 4 5 4-5Z",
  // Key
  "M28 15a9 9 0 0 1 2 17.8V36h7v4h-3v2h3v4H26V32.8A9 9 0 0 1 28 15Zm0 4-5 5 5 5 5-5Z",
  // Hammer and pick
  "M14 20l5-5 12 12-5 5-3-3-5 5-4-4 5-5ZM26 32l3-3 13 12-4 4ZM14 41l22-22-5-2q9-2 14 9l-5-4-22 23Z",
  // Wheat
  "M27 48v-5Q17 41 16 33q8 2 11 7v-5q-9-2-11-10 9 2 11 7v-5q-7-2-8-9 6 1 8 6-4-5 1-12 5 7 1 12 2-5 8-6-1 7-8 9v5q2-5 11-7-2 8-11 10v5q3-5 11-7-1 8-11 10v5Z",
];

// Geography numbers the sites c0, c1, … . A stride coprime to 36 gives
// each site in the valley a distinct device-and-enamel pair, even in ruins.
function arms(town: Town, seed: number) {
  const index = Number.parseInt(town.id.slice(1), 10) || 0;
  const slot = ((seed >>> 0) + index * 13) % (enamels.length * charges.length);
  return { colors: enamels[slot % enamels.length]!, charge: charges[Math.floor(slot / enamels.length)]! };
}

export function heraldry(town: Town, seed: number): string {
  const draw = plate(town, seed);
  const { colors, charge } = arms(town, seed);
  const shield = "M28 2Q17 8 3 6v20q0 26 25 38 25-12 25-38V6Q39 8 28 2Z";
  return `<svg class="heraldry" viewBox="0 0 56 66" aria-hidden="true">
    <path d="${shield}" fill="#b78141" stroke="#291f1b" stroke-width="2.8"/>
    <path d="${shield}" fill="none" stroke="#f8d491" stroke-width="1.2"/>
    <path d="M28 6Q17 11 7 10v16q0 22 21 33 21-11 21-33V10Q39 11 28 6Z" fill="${colors[0]}" stroke="#553520" stroke-width="2"/>
    ${path(colors[1]!, draw() < .5
      ? "M28 7v26H8q4 16 20 25V33h19q1-5 1-22-9 1-20-4Z"
      : "M8 11v16l26 27q9-7 12-17L22 9Q13 11 8 11Z")}
    <g fill-rule="evenodd">
      <path d="${charge}" fill="#301f1e" transform="translate(0 1.4)"/>
      <path d="${charge}" fill="${gilt}" stroke="${ivory}" stroke-width=".5"/>
    </g>
    <path d="M10 13q10 0 18-4l8 3-24 26Q9 31 10 13Z" fill="#fff" opacity=".1"/>
    ${path(ivory, "M3 9l1.5 11L6 9l11-2L6 7 4 2v5L0 8Zm46 24 2 5 5 .5-5 1-2 5-.5-5-5-1 5-.5Z")}
  </svg>`;
}

// A grove is one compound silhouette, including the small trees on the horizon.
function grove(draw: () => number, color: string, x: number, y: number,
  width: number, rise: number, height: number, count: number) {
  return path(color, repeat(count, i => {
    const h = Math.max(4, Math.round(height * (.33 + draw() * .67)));
    const a = Math.max(1, Math.round(h / 6));
    const u = Math.round(x + width * i / count);
    const v = Math.round(y - rise * i / count);
    return `M${u} ${v-h}l${a} ${a*3}h-${a}l${a*2} ${h-a*3}h-${a*4}l${a*2} -${h-a*3}h-${a}Z`;
  }));
}

// Tiny, half-timbered gables. Group the houses by pigment to keep the DOM small.
function houses(draw: () => number, x: number, y: number, width: number, count: number) {
  let plaster = "", walls = "", tiles = "", eaves = "", light = "";
  for (let i = 0; i < count; i++) {
    const u = Math.round(x + i * width / count), v = Math.round(y - draw() * 7);
    const w = 5 + Math.round(draw() * 4);
    plaster += `M${u} ${v}l3-5 4 5v8h-7Z`;
    walls += `M${u+7} ${v}h${w}v8h-${w}Z`;
    tiles += `M${u+3} ${v-5}h${w}l4 5h-${w}Z`;
    eaves += `M${u-1} ${v}l4-6 5 6-5-4ZM${u+2} ${v}h2v2h-2Z`;
    light += `M${u+9} ${v+2}h1v2h-1Z`;
  }
  return path("#f8ce91", plaster) + path("#765054", walls) + path("#b45137", tiles)
    + path("#4c3942", eaves) + path("#ffdb84", light);
}

function belfry(x: number, y: number, height: number, color: string) {
  return `<g transform="translate(${x} ${y})">
    ${path("#524053", `M-5 0H6v${height}H-5Z`)}
    ${path("#eaba7d", `M-5 0H0v${height}H-5Z`)}
    ${path("#983b2d", "M-7 0-3-6 0-19 4-6 8 0Z")}
    ${path("#412e3c", "M0-19 4-6 8 0H1ZM-7 0H8v2H-7ZM-4 5q1-4 2 0v4h-2ZM-4 14h2v5h-2Z")}
    ${path(color, "M0-17v-6q4 2 10 1l-4 3 4 2q-6 1-9-1v1Z")}
    ${path(gilt, "M-6 10H7v1H-6ZM1 5q1-4 2 0v4H1ZM-1-23l1-3 1 3Z")}
  </g>`;
}

function keep(x: number, color: string) {
  return `<g transform="translate(${x} 37)">
    ${path("#6b4446", "M-9 37V7l-2-2v-6h5v4h4v-4h5v4h4v-4h5v6l-2 2v30Z")}
    ${path("#eaba7d", "M-11-1h5v4h4v-4h2v38h-9V7l-2-2Z")}
    ${path(ink,"M-11 5h23v2h-23ZM-7 11q2-4 3 0v5h-3ZM2 11q2-4 3 0v5H2Zm-9 10h3v7h-3ZM0 0v-17h1V0Z")}
    ${path(color, "M1-17q5-2 8 0t9 0l-4 3 5 4q-5 2-9 0t-9 0Z")}
  </g>`;
}

function ruins() {
  return path("#57474a", "M277 79V61l5 4 6-2 4 8h7V46l5 5 3-11 4 5 4-2v15l5 9v12h-7V68a5 5 0 0 0-10 0v11Zm49 2V60l4 2 4-7 6 7v12h7l4-4 6 2v9Z")
    + path("#bf8e67", "M299 78V46l5 5-1 8-3 7v12Zm8-38 4 5-3 2ZM326 60l4 2v16h-4Zm-49 1 5 4-2 11h-3Z")
    + path(ink, "M306 52q2-6 4 0v6h-4Zm27 14 2-5 2 5v4h-4ZM268 83l18-9 8 3 8-6 9 7 5-4 50 9Z");
}

function camp() {
  return repeat(3, i => `<g transform="translate(${267+i*29} ${75+i%2*4})">
    ${path("#75463c", "M-11 1 0-15h14L25 1Z")}
    ${path("#ffe5a7", "M-11 1 0-15 11 1ZM0-15h14l3 4H4Z")}
    ${path("#483845", "M-4 1 0-11 4 1Z")}
  </g>`) + path("#8d382a", "M313 73V43l16 3-15 4v23Z");
}

// The same little workshop is stamped onto the map and the panorama.
// The inspector adds fine lines of engraving and a landscape around it.
const oak = "#975631", shadow = "#573932", tile = "#b7472c", slate = "#36515c", pine = "#33635a";
const stone = "#e7d4a9", copper = "#c46a36", ochre = "#db974a", coal = "#392e31";
const line = (d: string, color = shadow, width = 1) =>
  `<path fill="none" stroke="${color}" stroke-width="${width}" d="${d}"/>`;
const circle = (x: number, y: number, r: number, color: string) =>
  `<circle cx="${x}" cy="${y}" r="${r}" fill="${color}"/>`;

function wheel(x: number, y: number, r: number) {
  return `<g transform="translate(${x} ${y}) scale(${r/10})">
    <circle r="10" stroke="${shadow}" fill="none" stroke-width="3.5"/>
    <circle r="10" stroke="${ochre}" fill="none" stroke-width="1.3"/>
    ${line("M0-10V10M-10 0H10M-7-7 7 7M-7 7 7-7",shadow,2)}
    ${circle(0,0,2.4,gilt)}</g>`;
}

function mill(fine: boolean) {
  const blade = path(ivory, "M0-5V-24H6L4-6Z") + (fine ? line("M0-18H5M0-12H4M0-24v24") : "");
  return path(stone, "M-14 0-9-33H8L14 0Z") + path("#baa077", "M3-33H8L14 0H5Z")
    + path(tile, "M-12-31 0-45 12-31Z")
    + path(shadow, "M-4 0v-8q3-5 7 0v8ZM-12-16H12v3H-12Z")
    + (fine ? line("M-12-3h4m-3-4h3m12-3h4m-15-13h2m8-3h4M-2-29h3v7h-3Z")
      + path(ochre, "M-29 1q-3-7 3-11l-2-3h7l-2 3q5 3 4 11Zm47 0q-2-6 2-9l-2-3h6l-1 3q5 4 3 9Z")
      + line("M-27-10h5m41 2h5M-26-6l-1 4M19-5l1 3") : "")
    + `<g transform="translate(0 -28) rotate(34)">
      ${repeat(4, i => `<g transform="rotate(${i*90})">${blade}</g>`)}
      ${circle(0,0,3.3,oak)}${circle(0,0,1.3,gilt)}</g>`;
}

function bakery(fine: boolean) {
  return path(tile,"M7-23v-20h7v20Zm11 3v-16h5v16Z")
    + path(stone,"M5-45h11v4H5Zm11 7h9v4h-9ZM-26 0v-24h51V0Z")
    + path(tile,"M-30-23l10-12h32l17 12Z")
    + path(ochre,"M5 0v-12c0-20 27-20 27 0V0Z")
    + path(coal,"M10-4v-7q8-11 16 0v7Z")
    + path("#ffbf4c","M13-5l1-5 2 3 2-6 2 4 2-1 1 5Z")
    + path(shadow,"M-22-12H1v8h-23Z")
    + repeat(6,i => path(i%2 ? ivory : tile, `M${-25+i*5}-20h5l-3 9q-3 3-5 0Z`))
    + (fine ? repeat(4,i => path(gilt,`M${-24+i*6}-4q3-7 7 0Z`)) +
      line("M-20-32H9M-23-29h38M-26-26h46M9-28h5M6-4h24M16-21h5m-10 3h4") +
      line("M-20-34h32M-23-30h38M-26-27h43M8-38h4M10-18q8-10 17 2",gilt,.8) : "");
}

function sawmill(fine: boolean) {
  return path(ochre,"M-26 0v-25l11-12 13 12h23V0Z")
    + path(pine,"M-30-23l15-17h27l16 16H1L-14-35l-13 13Z")
    + path(shadow,"M-19-24l4-6 5 6ZM-22 0v-18h16V0Z")
    + (fine ? line("M-23-20H3M-4-26l-6-10m11 10L-5-36M5-26l-6-10m16 10L9-36M-27 0v-13")
      + line("M-12-38H11L23-26M3-36l8 9M-23-22H0",gilt,.8) : "")
    + wheel(14,-11,14)
    + repeat(6, i => {
      const x = [-28,-20,-12,-24,-16,-20][i]!, y = i<3 ? -2 : i<5 ? -9 : -16;
      return circle(x,y,4.5,gilt) + (fine ? circle(x,y,2,ochre) : "");
    });
}

function quarry(fine: boolean) {
  return path("#ac9079","M-37 0l6-15 9-5 2-10 20-3L16-3Z")
    + line("M-13 0v-48M-25-38 21-45M-12-25 8-42M-26 0l14-26L-2 0",shadow,5)
    + line("M-13 0v-48M-25-39 21-46M-13-25 8-42M-26 0l14-26L-2 0",ochre,1.8)
    + line("M-25-39l13-10 29 4v17l-9 7m9-7 11 7",coal,1.6)
    + circle(17,-45,3,gilt)
    + path(stone,"M6-21h24v10H6ZM-17-10H1V0h-18Zm18 2h25v8H1Z")
    + path("#9c917d","M23-21h7v10h-7ZM-5-10h6V0h-6Zm24 2h7v8h-7Z")
    + (fine ? line("M8-18h5m2 0h3m-31 11h4m14 2h8M-31-12l6-4 3-3")
      + line("M7-20H22M-16-9H-6M2-7h16M-29-12l8-5",ivory) : "");
}

function mine(red: boolean, fine: boolean) {
  const ore = red ? copper : slate;
  const tower = red ?
    path("#b36f40","M-11 0v-32h32V0Z") + path(ochre,"M-11 0v-31H4V0Z")
    + path(pine,"M-18-29 5-49l23 20ZM-16-16H26l-5-7h-32Z")
    + path(ink,"M-4-27h4v5h-4Zm12 0h4v5H8ZM-2 0v-12h13V0Z")
    + (fine ? line("M5-49v-5M-10-33l14-14-6 14m11 0L6-45l12 12M-8-12V0M14 0v-12",shadow)
      + line("M-13-31 4-46 0-31M-13-18H19M15-13v10",gilt) : "")
    : line("M-10 0 0-42H10L24 0M-5-16l19-14M-1-30l20 14M-9-31h30",coal,4)
      + line("M-11 0 0-42H10L24 0M-9-32h30",ochre,1.5)
      + wheel(5,-41,8) + line("M6-32v22m3-38 24 32",coal,1.5)
      + path(slate,"M-11-18 4-29l20 11V0H-11Z")
      + path(ink,"M-5 0v-13q8-11 17 0V0Z")
      + (fine ? line("M-9-18 4-27 22-18M-9-16H21M15-12v10m3-10v10",gilt) : "");
  return path("#997663","M-37 0l4-14 11-2 8-14L1-16l17-8 12 4 9 20Z") + tower
    + path(ore,"M-32-11l7-7 5 1 5-6 9 12Z")
    + path(oak,"M-34-12h29l-4 10h-21Z") + line("M-34-10h29",gilt,1.8)
    + circle(-26,-1,3,ink) + circle(-12,-1,3,ink)
    + (fine ? line("M-29-7h19m-17-9 4 2m4-4 3 3M25-10l4-5 4 8",stone) : "");
}

function forge(fine: boolean) {
  return path(tile,"M-21-19l2-30h10l3 30ZM-2-19l1-20h7l3 20Z")
    + path(stone,"M-21-51H-7v5h-14ZM-3-42H8v5H-3ZM-28 0v-23h47V0Z")
    + path(slate,"M-33-21l8-10h34l15 10Z")
    + path(coal,"M-25 0v-11q11-14 22 0V0Z")
    + path("#e75827","M-23 0l1-11 5 6 3-12 4 9 4-3 1 11Z")
    + path("#ffdf78","M-20 0l5-8 2 4 3-2 1 6Z")
    + path(slate,"M0-13h33l-5 6h-6v4l6 4H5l5-4v-5Z")
    + line("M29-14 15-27",oak,3) + path(ink,"M7-23l13-14 6 6-13 14Z")
    + (fine ? line("M-18-43h7m-6 4h3m12 4h5M3-11h26M-28-24h29M-22-29H8M10-23l10-11",gilt)
      + line("M-23-25h20m-16-2H8M-27-16h5m16 0h9M-4-5h5",shadow) : "");
}

function weavingHall(fine: boolean) {
  return path(stone,"M-27 0v-26l13-12 14 12 12-12 14 12V0Z")
    + path(tile,"M-31-24l17-18L0-28l12-14 18 18-3 2-15-13-12 13-14-13-14 13Z")
    + path(shadow,"M-17-23v-5h6v5Zm26 0v-5h6v5Z")
    + line("M-32 0v-24m64 0V0m-65-21h66",shadow,2)
    + repeat(4,i => path([pine,ivory,tile,slate][i]!,`M${-28+i*14}-21h12v${i%2 ? 18 : 15}q-5 3-12 0Z`))
    + (fine ? repeat(4,i=>line(`M${-26+i*14}-19v11m6-11v8m-8 1h11`,gilt))
      + line("M-29-25l15-15L0-26l12-14 16 15",gilt) : "");
}

const stamps: Record<Good,(fine: boolean) => string> = {
  grain:mill, food:bakery, wood:sawmill, stone:quarry, tools:forge, cloth:weavingHall,
  iron:fine => mine(false,fine), copper:fine => mine(true,fine),
};

export function landmark(good: Good, fine = false) {
  return `<g data-workshop="${good}" stroke="${coal}" stroke-width="${fine ? 1 : 1.65}" stroke-linejoin="round" stroke-linecap="round">
    ${stamps[good](fine)}</g>`;
}

export function workshop(good: Good): string {
  const rocky = good === "iron" || good === "stone" || good === "copper";
  const land = rocky ? path("#d6c6a9","M1 54l33-32 9 5 10-11 20 24 28-23 35 37Z")
    + path(ivory,"M15 44l19-22-6 12 6-3ZM82 36l19-19-5 10 5 1Z") :
    path("#dac58f","M4 54q35-25 65-10 37-19 65 10Z");
  return `<svg class="workshop-art" viewBox="0 0 140 70" aria-hidden="true">
    ${circle(93,20,13,"#efcc86")}${line("M84 12h17M83 15h13M92 18h16M97 21h14",ivory)}${land}
    ${path("#aaa16e","M4 56q50-15 75-8 42-9 57 8l-29 9H37Z")}
    ${path("#e3bd7e","M20 59l72-8 36 8-36 8H43Z")}
    ${path("#77634a","M22 58l37-9 60 8-36 5Z")}
    ${line("M7 56h18m2 7h20m-10 3h17m31-2h32m-19-3h26m-64 4h10M28 15l4 2 4-3m-17 6 3 2 4-2","#a78255")}
    ${repeat(6,i=>`<g transform="translate(${i<3?13+8*i:92+7*i} 55) scale(${.55+(i%3)*.22})">
      ${path(i%2 ? pine : "#69805b","M0-34l5 15H3l6 12H5l5 6H-9l4-6H-8l6-12H-5Z")}
      ${line("M0 0v-23m0 14 4-5m-4-2-2-4","#b5aa72")}</g>`)}
    <g transform="translate(70 56)">${landmark(good,true)}</g>
    ${path("#827840","M17 60l-6-8 7 4 3-9 2 10 6-3-4 6Zm91 0-6-5 8 2 4-7v7l6-2-3 5Z")}
  </svg>`;
}

export function skyline(town: Town, s: Settlement, seed: number, isCamp = s.population < 28, industry?: Good): string {
  const draw = plate(town, seed);
  const sun = 222 + Math.floor(draw() * 43);
  const tower = 305 + Math.floor(draw() * 28);
  const peak = 368 + Math.floor(draw() * 58);
  const flag = arms(town, seed).colors[0]!;
  const fortress = draw() > .5;
  const abandoned = s.state === "ruins";
  const sky = repeat(14, i => `<rect width="460" height="${63-i*4}" fill="#905976" opacity=".055"/>`);
  const clouds = path("#ffddab", repeat(7, i =>
    `M${Math.round(draw()*425)} ${7+i*5}l19-1 7-2 14 1 4 1 24 1Z`));
  const highlands = `<g transform="translate(${peak} 0)">
    ${path("#9c6770", "M-185 69l42-12 8-5 13 2 33-16 8 2 14-7 6 3 21-9 8 4 14-3L0 13l5 4 5-1 11 9 12-3 23 14 10-1 31 20 20 15Z")}
    ${path("#f8b989", "M-39 28l7 3 14-3L0 13l-8 13 1 3-18 17 10-16-16 6Zm39-15 5 4 5-1 8 8-7-3-4 4 2-5Zm28 15 5-6 12 8-10-4-17 13ZM-89 38l7 2-20 8Z")}
    ${path("#755364", "M0 13l7 21 12-4-9 8 4 8-10-9-20 16 14-17-10 4 10-11ZM33 22l17 14 17 6 5 20-31-14Z")}
    ${path("#c68676", repeat(7, i => `M${18+i*2} ${32+i}l-16 13 14-10Z`))}
  </g>`;
  const backdrop = path("#bf7d69","M0 16l32 8 44 18 42-9 37 8 18 8 17-5 36 7 19 10 20-7 19 5 56 13H0Z")
    + path("#845665","M0 29l55 9 21 10 20-2 53 13 20-4 31 7 40 6 28-8 9 2 22-10 24 4 85-22 24 1 28-10v55H0Z")
    + grove(draw, "#5c4753", 244, 77, 230, 29, 15, 44)
    + path("#5c4753", "M236 78 460 45v40Z");

  const scene = abandoned ? ruins() : s.state === "wild" ? "" : isCamp ? camp() :
    houses(draw, 266, 69, 132, 13)
    + (fortress ? keep(tower, flag) : belfry(tower, 48 - 2*s.stage, 35 + 2*s.stage, flag))
    + (s.stage > 0 ? belfry(tower + 32, 53, 26, flag) : "")
    + (industry ? `<g transform="translate(279 70) scale(.7)">${landmark(industry)}</g>` :
      s.stage > 1 ? belfry(tower - 25, 55, 24, flag) : "")
    + houses(draw, 254, 77, 136, 13);
  const bridge = s.state !== "active" || isCamp ? "" :
    path("#604047", "M190 80q41-10 89-3v6h-13a6 5 0 0 0-12 0h-4a7 6 0 0 0-14 0h-4a7 6 0 0 0-14 0h-4a6 5 0 0 0-12 0h-12Z")
    + path("#efac72", "M190 80q41-10 89-3v1q-48-7-89 2Z");
  const shore = path("#353541", "M0 54 62 47 128 59 176 69 225 74 250 75 277 72 303 78 353 74 460 70v35H0Z")
    + path("#d78b6e", "M175 75h121q-102 5-15 10t68 20H195q111-10 38-15t-16-11Z")
    + path("#ffcd84", "M217 76h56l-26 1h-18Zm1 7h30l-21 1Zm21 3h47l-33 1Zm24 5 53-1-30 2Zm-23 10 92-1-71 2Z")
    + path("#805259", "M252 79l-6 1 4 2-32 1 25 1-1 1 26-1-12-2Zm34 16 24-1-13 2h-16Zm-9 3 56-1-15 1Z")
    + bridge;
  return `<svg class="skyline" aria-hidden="true" viewBox="0 0 460 105" preserveAspectRatio="xMidYMid slice">
    <rect width="460" height="105" fill="#ffd38d"/>${sky}
    ${repeat(5, i => `<circle cx="${sun}" cy="38" r="${54-i*9}" fill="#ffdb83" opacity=".2"/>`)}
    <circle cx="${sun}" cy="38" r="13" fill="${ivory}"/>
    ${clouds}${highlands}${backdrop}${scene}${shore}
    ${path("#3c3042", `M${sun+17} 23q4-1 6 2 1-4 5-4-4 2-5 6-2-3-6-4Zm9-8q3-1 5 1 1-3 4-3-3 2-4 5Z`)}
    ${grove(draw, "#24323a", 353, 88, 110, 22, 38, 22)}
    ${path(ink,"M0 74l82-2 54 8 38 6 63 19H0ZM306 105l27-9 49-12 33-12 45-9v42Z")}
    ${grove(draw, ink, 386, 91, 82, 16, 59, 10)}
    ${grove(draw, ink, 72, 81, 110, -13, 30, 20)}
    ${path("#614751", "M351 102l56-15-22 8Zm-15-1 35-11-17 7Zm40-11 38-13-25 10Z")}
    ${abandoned ? '<rect width="460" height="105" fill="#253b56" opacity=".38"/>' : ""}
  </svg>`;
}
