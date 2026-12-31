import type { Town } from "./geography";
import type { Settlement } from "./model";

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

export function skyline(town: Town, s: Settlement, seed: number, isCamp = s.population < 28): string {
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
    + (s.stage > 1 ? belfry(tower - 25, 55, 24, flag) : "")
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
