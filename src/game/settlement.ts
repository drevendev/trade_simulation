import type { Town } from "./geography";
import { natural } from "./model";

export function specialty(town: Town) {
  return natural.reduce((best, g) => town.resources[g] > town.resources[best] ? g : best);
}

// Tiny perspective vignettes are drawn in depth order. Existing houses stay
// put as the town grows outwards. Warehouses and walls can disappear again.
export function village(town: Town, stage: number) {
  const industry = specialty(town);
  const roofs = ["#af4c2b","#984028","#a55a37","#814737","#587171"];
  const offsets = [[-18,1],[9,4],[-3,11],[-1,-10],[21,12],[-26,13],[15,-8],
    [-35,0],[32,0],[7,17],[-12,19],[-21,-11],[29,18],[36,9],[-38,10]];
  function house(x: number,y: number,roof: string, size: number) {
    return `<g transform="translate(${x} ${y}) scale(${size})">
      <path d="M-9 1 4 5 16-2 5-6Z" fill="#584631" opacity=".39" stroke="none"/>
      <path d="M-8 0V-10l5-8 5 8V2Z" fill="#fff1cd"/>
      <path d="M2 2v-12l10-4v12Z" fill="#cda379"/>
      <path d="M-3-18 7-21l6 7-11 5Z" fill="${roof}"/>
      <path d="M-9-9l6-10 6 10" stroke="#663924" fill="none" stroke-width="1.8"/>
      <path d="M-5 0v-6h3v7M5-6v3m4-5v3" fill="#664635" stroke-width="1.6"/>
    </g>`;
  }
  const buildings = offsets.slice(0, 3 + stage * 3).map(([x,y],i) =>
    ({ y:y!, svg:house(x!,y!,roofs[(i + town.population) % roofs.length]!,i % 3 === 1 ? .75 : .92) }));
  if (stage >= 1) {
    buildings.push({y:-4, svg:`<g transform="translate(2 -4)">
      <path d="M-7 0V-26H7V0Z" fill="#f3ddb0"/>
      <path d="M2 0V-26H7V0Z" fill="#ae8664"/>
      <path d="M-9-26 0-46 9-26Z" fill="#3c5956"/>
      <path d="M0-46v-9l12 3-12 3" fill="#b13c26"/>
      <path d="M-3-20v6m4-6v6" stroke-width="2"/>
    </g>`});
  }
  if (industry === "grain") buildings.push({y:12,svg:`<g transform="translate(20 12)">
    <path d="M-7 0 -4-19 4-19 7 0Z" fill="#f4e3bf"/>
    <path d="M-6-18 0-26 6-18Z" fill="#9e462a"/>
    <g transform="translate(0 -17) rotate(22)">
    <path d="M0 0v-13h4v11M0 0v13h-4V2M0 0h-13v-4h11M0 0h13v4H2" fill="#fcf1d0"/>
    </g></g>`});
  else if (industry === "iron" || industry === "copper") buildings.push({y:-6,svg:`
    <path d="M-21-6h11l-2-29h-7Z" fill="#a5533a"/><path d="M-20-35h9v4h-9Z" fill="#f0cc9e"/>`});
  const wall = stage >= 3 ? `<path d="M-42 6v7l15 9 24 6 28-5 17-11V6L25 16-3 21l-24-5Z" fill="#cbbb9d"/>
    <path d="M-8 27v-7q5-6 10 0v7" fill="#604538"/>
    <path d="M-35 17V5h9v15M24 23V10h9v9" fill="#eee0bf"/>` : "";
  return `<svg class="town-art" viewBox="-54 -58 108 94" aria-hidden="true" fill="#ede2c9" stroke="#493a29"
      stroke-width="1.15" stroke-linejoin="round" stroke-linecap="round">
    <ellipse rx="${29+stage*5}" ry="${15+stage*3}" cy="3" fill="#ad9267" opacity=".45"/>
    ${buildings.sort((a,b)=>a.y-b.y).map(b=>b.svg).join("")}${wall}</svg>`;
}
