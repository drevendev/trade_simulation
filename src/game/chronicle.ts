import type { Frame, WorldEvent } from "./model";
import { icon } from "./art";

export const chronicleIcon = `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor"
  stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">
  <path d="M12 6C8 3 5 4 2 4v15c3-1 6-1 10 1 4-2 7-2 10-1V4c-3 0-6-1-10 2v14M5 8l4 1m-4 3 4 1m6-4 4-1m-4 5 4-1"/></svg>`;

const signs = {
  founding:"M5 21V3l14 3-14 5M3 21h7", return:"M4 13l8-8 8 8v7H4Zm6 7v-6h4v6M7 6V3",
  abandonment:"M3 21v-9l5 2 1-10 5 2 1 9 6-3v9H3Zm8 0v-4h3v4",
  road:"M4 21l5-18m6 0 5 18m-8-16v3m0 4v2m0 4v3",
  disuse:"M4 21l2-7m1-5 2-6m6 0 2 6m1 5 2 7M3 11h18",
  growth:"M4 16l6-6 4 4 7-8m-7 0h7v7", decline:"M4 7l6 6 4-4 7 8m-7 0h7v-7",
};

function sign(kind: WorldEvent["kind"]) {
  return kind === "migration" ? icon("people") :
    `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${signs[kind]}"/></svg>`;
}

function describe(e: WorldEvent, names: Record<string,string>, ru: boolean) {
  const a = names[e.from], b = names[e.to], n = e.people;
  const route = `${a} → ${b}`;
  const pair = `${a} — ${b}`;
  const title = ru ? {
    founding: `Новое поселение · ${b}`, return: `Снова заселено · ${b}`,
    migration: `${route} · ${n} чел.`, abandonment: `Заброшено · ${a}`,
    road: `Открыта дорога · ${pair}`, disuse: `Закрыта дорога · ${pair}`,
    growth: `${a} · расширение`, decline: `${a} · упадок`,
  } : {
    founding: `${b} founded`, return: `${b} resettled`,
    migration: `${route} · ${n} moved`, abandonment: `The last residents left ${a}`,
    road: `Road opened · ${pair}`, disuse: `Road closed · ${pair}`,
    growth: `${a} expanded`, decline: `${a} declined`,
  };
  const prospects = ru ? "Достаток, инфраструктура и плотность населения" : "Prosperity, infrastructure and crowding";
  const causes = ru ?
    {land:"Свободные земли", jobs:prospects, supply:"Снабжение", trade:"Торговля", upkeep:"Содержание", resources:"Ресурсы"} :
    {land:"Open land", jobs:prospects, supply:"Supply", trade:"Trade", upkeep:"Upkeep", resources:"Resources"};
  const detail = (e.kind === "founding" || e.kind === "return" || e.kind === "abandonment") ?
    `${a} → ${b} · ${n} ${ru ? "чел." : "migrants"} · ` : "";
  // Both migration labels come from food coverage after the move was
  // chosen. The decision itself compares the two towns' prospects.
  const cause = e.kind === "migration" ? prospects :
    e.decision?.trigger === "population" ? (ru ? "Меньше 12 жителей" : "Fewer than 12 residents") :
    e.decision?.trigger === "distress" ? (ru ? "Затяжной упадок" : "Prolonged decline") : causes[e.reason];
  return { title:title[e.kind], detail: detail + cause, glyph:sign(e.kind) };
}

function totals(frame: Frame) {
  const towns = Object.values(frame.settlements);
  return [towns.reduce((sum,s)=>sum+s.population,0), towns.filter(s=>s.state==="active").length,
    frame.roadCapacity.filter(n=>n>0).length] as const;
}

export function bulletin(frames: Frame[], index: number, names: Record<string,string>, ru: boolean) {
  const [people, towns, roads] = totals(frames[index]!);
  let title = ru ? `Поселений ${towns} · Дорог ${roads} · Жителей ${people}` :
    `${towns} towns · ${roads} roads · ${people} residents`;
  for (let i=index; i>=0; i--) {
    const frame = frames[i]!;
    if (!frame.events.length) continue;
    const event = frame.events.find(e=>["founding","return","abandonment"].includes(e.kind)) ?? frame.events[0]!;
    title = `${ru ? "Ход" : "Turn"} ${frame.turn} · ${describe(event,names,ru).title}`;
    break;
  }
  return `${chronicleIcon}<strong>${ru ? "Летопись" : "Chronicle"}</strong><span>${title}</span>${icon("arrow")}`;
}

function trace(data: number[]) {
  const lo = Math.min(...data), hi = Math.max(...data);
  const points = data.map((v,i)=>[data.length === 1 ? 50 : i/(data.length-1)*100,
    hi === lo ? 13 : 24-(v-lo)/(hi-lo)*22].map(n=>n.toFixed(2)).join(","));
  return `<svg viewBox="0 0 100 26" preserveAspectRatio="none" aria-hidden="true">
    <polyline points="${points.join(" ")}" fill="none" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg>`;
}

export function chronicle(frames: Frame[], index: number, names: Record<string,string>, ru: boolean) {
  const past = frames.slice(0,index+1);
  const rows = past.map(totals);
  const headings = ru ? ["Жители","Поселения","Дороги"] : ["Residents","Towns","Roads"];
  const overview = headings.map((name,i)=>{
    const data = rows.map(r=>r[i]!);
    return `<div><span>${name}</span><b>${data.at(-1)}</b>${trace(data)}</div>`;
  }).join("");
  const items = past.reverse().flatMap(frame=>frame.events.map(e=>{
    const {title,detail,glyph} = describe(e,names,ru);
    const target = e.kind==="abandonment" ? e.from : e.to;
    const layer = e.kind==="road" || e.kind==="disuse" ? "infrastructure" : "migration";
    return `<button data-jump="${frame.turn}" data-focus="${target}" data-layer="${layer}" data-event="${e.kind}">
      <time>${ru ? "Ход" : "Turn"} ${frame.turn}</time>${glyph}
      <span><b>${title}</b><small>${detail}</small></span>${icon("arrow")}</button>`;
  }));
  return `<h2 id="modal-title">${chronicleIcon}${ru?"Летопись мира":"World chronicle"}</h2>
    <div class="summary">${overview}</div>
    <p>${ru ? "Выберите событие, чтобы увидеть его на карте." : "Select an event to see it on the map."}
    ${ru ? "Ходы" : "Turns"} ${frames[0]!.turn}–${frames[index]!.turn}</p>
    <div id="entries">${items.join("") || `<p>${ru ? "Первые поселения основаны. Здесь появятся переселения, новые дороги и перемены в городах." :
    "The first towns are settled. Migrations, roads and changes in the towns will appear here."}</p>`}</div>`;
}
