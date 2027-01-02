/// <reference lib="dom" />
import { goods, natural, historyLimit, parseSeed, type City, type Good, type Frame } from "./model";
import { generateWorld, type Geography } from "./geography";
import { bulletin, chronicle } from "./chronicle";
import { control, icon } from "./art";
import { zoomMap, paintMap, drawWorld, type Layer } from "./map";
import { graph, spark, type Metric } from "./history";
import { heraldry, skyline } from "./illuminations";
import { openDossier } from "./dossier";
import { trades } from "./industryView";
import { createShockHistory, shockReadout } from "./shockView";
import type { WorkerRequest, WorkerResponse } from "./workerProtocol";
import type { SupplyShock } from "./valley";

declare const VALLEY_WORKER: string;
const workerUrl = URL.createObjectURL(new Blob([VALLEY_WORKER], { type: "text/javascript" }));
const frames: Frame[] = [];
// A refounding updates the current occupation. Keep the original date even
// after its frame rolls off the bounded history, one entry per site.
const firstFounding = new Map<City,number>();
// An optional bookmark reruns a bounded number of live turns. Manual input
// cancels fast-forward, even if a worker reply is still on its way.
const query = new URLSearchParams(location.search);
const requestedSeed = parseSeed(query.get("seed") ?? "");
const requestedTurn = parseSeed(query.get("turn") ?? "");
const requestedTown = query.get("town") ?? "";
let bookmark = requestedSeed !== undefined && /^c\d{1,2}$/.test(requestedTown) &&
  requestedTurn && requestedTurn <= 1200 ? requestedTurn : 0;
// Bookmarks saved before industrial investment follow their original economy.
let dynamic = query.has("industry") ? query.get("industry") === "1" : !bookmark;
let worker: Worker;
let pending = false;
let waitingStep = false;
let deferred: WorkerResponse | undefined;
let shockHistory = createShockHistory();
let shockTarget: City | undefined;
let seed: number;
const randomSeed = () => crypto.getRandomValues(new Uint32Array(1))[0]!;
const byId = (id: string) => document.getElementById(id)!;
const dialog = document.querySelector("dialog")!;
const preference = "tradecraft.atlas.language";
const metrics = ["price","stock","produced","used","traded"] as const;
const speeds = [1,4,16];

let ru = false;
try { ru = localStorage.getItem(preference) === "ru"; } catch { /* use English */ }
if (bookmark && query.has("lang")) ru = query.get("lang") === "ru";
let geo: Geography;
let city: City;
let layer: Layer = "trade";
let development = false;
let currentChain = "";
let lastSelection = "";
let good: Good = "food";
let metric: Metric = "price";
let index = 0;
let speed = 1;
let playing = true;
let timer: number | undefined;
const t = (en: string, russian: string) => ru ? russian : en;
const names = () => Object.fromEntries(geo.towns.map(t => [t.id, ru ? t.name.ru : t.name.en]));
const commodities = () => ru ?
  { food: "Еда", grain: "Зерно", wood: "Лес", stone: "Камень", iron: "Железо", copper: "Медь", tools: "Инструменты", cloth: "Ткань" } :
  { food: "Food", grain: "Grain", wood: "Timber", stone: "Stone", iron: "Iron", copper: "Copper", tools: "Tools", cloth: "Cloth" };
const stages = () => ru ? ["Деревня","Посёлок","Город","Большой город","Метрополия"] :
  ["Village","Borough","Town","City","Metropolis"];
const layers = () => ({
  trade:t("Trade routes","Торговля"), ...(dynamic ? {industry:t("Industry","Промышленность")} : {}),
  geography:t("Geography","География"),
  migration:t("Migration","Переселение"), population:t("Population","Население"), resources:t("Resources","Ресурсы"),
  production:t("Production","Производство"), prices:t("Prices","Цены"),
  prosperity:t("Prosperity","Достаток"), infrastructure:t("Infrastructure","Инфраструктура"),
});
const priceFormat = (n: number) => fmt(n, 2);
function fmt(n: number, precision = 1) {
  const number = n.toFixed(precision);
  return ru ? number.replace(".",",") : number;
}
function mark(id: string, selected: boolean) {
  byId(id).setAttribute("aria-pressed", String(selected));
}

// Controls survive every automatic tick, including keyboard focus and the
// native range input. Rebuild labels only on a language change.
function mount() {
  const items = commodities();
  document.documentElement.lang = ru ? "ru" : "en";
  document.title = "Tradecraft — " + t("Economic atlas", "Экономический атлас");
  byId("goods").setAttribute("aria-label", t("Commodity","Товар"));
  byId("goods").innerHTML = goods.map(g =>
    `<button id="good-${g}" data-good="${g}">${icon(g)}${items[g]}</button>`).join("");
  byId("links").setAttribute("aria-label", t("Information and language","Информация и язык"));
  const research = t("Research","Исследования");
  byId("links").innerHTML = `<button id="seed" title="${t("Change seed","Изменить сид")}">${icon("dice")}
    <span>${t("Seed","Сид")}</span><b id="seed-value">${seed}</b>${icon("down")}</button>
    <a href="./research.html" aria-label="${research}" title="${research}"><span>${research}</span>${icon("research")}</a>
    <button id="info" aria-label="${t("About the simulation","О симуляции")}">${icon("info")}</button>
    <div class="langs"><button id="lang-en" lang="en" aria-label="English" aria-pressed="${!ru}">EN</button>
    <button id="lang-ru" lang="ru" aria-label="Русский" aria-pressed="${ru}">RU</button></div>`;
  byId("atlas").setAttribute("aria-label", t("Trade map","Карта торговли"));
  byId("zoom").innerHTML = control("plus",t("Zoom in","Приблизить"),"zoom-in") +
    control("minus",t("Zoom out","Отдалить"),"zoom-out") +
    control("center",t("Fit map","Вся карта"));
  byId("layers").innerHTML = icon("layers") +
    `<select id="layer" aria-label="${t("Map layer","Слой карты")}">${Object.entries(layers()).map(([k,v]) =>
      `<option value="${k}" ${k===layer?"selected":""}>${v}</option>`).join("")}</select>` + icon("down");
  byId("detail").innerHTML = `<button id="market-view">${t("Market","Рынок")}</button>
    <button id="development-view">${t("Development","Развитие")}</button>
    <button id="city-book" aria-haspopup="dialog">${t("City record","О городе")}</button>`;
  if (!document.getElementById("shock-panel")) {
    const panel = document.createElement("section");
    panel.id = "shock-panel";
    panel.hidden = true;
    byId("detail").after(panel);
  }
  byId("shock-panel").hidden = !shockTarget || !frames.length;
  zoomMap(0);
  const label = t("Turn", "Ход");
  byId("transport").setAttribute("aria-label", t("Simulation playback","Воспроизведение симуляции"));
  byId("transport").innerHTML = `
    <div class="player">
      ${control("rewind",t("Oldest visible turn","К началу графика"))}${control("back",t("Previous turn","Предыдущий ход"))}
      <button id="run"></button>${control("step",t("Next turn","Следующий ход"))}
    </div>
    <label for="seek">${label} <strong id="turn"></strong> </label>
    <input id="seek" type="range" min="1" max="1" step="1" value="1" aria-label="${label}">
    <button id="latest"></button>
    <div class="speeds" role="group" aria-label="${t("Playback speed","Скорость")}">
      ${speeds.map(s => `<button id="speed-${s}" data-speed="${s}">${s}×</button>`).join("")}
    </div>`;
  const labels = { price:t("Prices","Цены"), stock:t("Stocks","Запасы"), produced:t("Output","Выпуск"), traded:t("Trade","Оборот"), used:t("Use","Расход") };
  byId("markets-title").innerHTML = t("Markets", "Рынки") + ` <small id="market-count"></small>`;
  byId("metrics").setAttribute("aria-label", t("Compare markets", "Сравнение рынков"));
  byId("metrics").innerHTML = metrics.map(m =>
    `<button id="metric-${m}" data-metric="${m}">${labels[m]}</button>`).join("");
  byId("history").setAttribute("role","group");
  byId("history").setAttribute("aria-label",t("Select a turn on the price chart or use the playback slider","Выберите ход на графике цены или ползунком времени"));
  currentChain = lastSelection = "";
  byId("table").innerHTML = `<thead><tr><th>${t("City","Город")}</th>${goods.map(g =>
    `<th><button data-good="${g}" id="column-${g}" title="${items[g]}">${ru && g === "tools" ? "Инстр." : items[g]}</button></th>`).join("")}</tr></thead>
    <tbody>${geo.towns.map(({id:c}) => `<tr id="row-${c}"><th><button data-city="${c}">${names()[c]}</button></th>
      ${goods.map(g => `<td><button id="cell-${c}-${g}" data-city="${c}" data-good="${g}"><span></span></button></td>`).join("")}</tr>`).join("")}</tbody>`;
}

function paintTable(frame: Frame) {
  metrics.forEach(m => mark("metric-" + m, metric === m));
  const items = commodities();
  const towns = names();
  for (const g of goods) mark("column-" + g, good === g);
  for (const {id:c} of geo.towns) {
    const row = byId("row-" + c);
    row.hidden = frame.settlements[c]!.state !== "active";
    if (row.hidden) continue;
    row.classList.toggle("selected",c === city);
    for (const g of goods) {
      const id = `cell-${c}-${g}`;
      const value = frame.markets[c]![g][metric];
      const number = fmt(value,metric === "price" ? 2 : 1);
      const cell = byId(id);
      cell.setAttribute("aria-label", [towns[c],items[g],number].join(", "));
      cell.innerHTML = `<span>${number}</span>` + (g === good ? spark(frames,index,c,g,metric) : "");
      cell.classList.toggle("highlight",g === good);
      mark(id, c === city && good === g);
    }
  }
  if (frame.settlements[city]!.state === "active" && lastSelection !== city + good) {
    lastSelection = city + good;
    const scroller = byId("scroller");
    const cell = byId(`cell-${city}-${good}`).parentElement!;
    const head = byId("table").querySelector("th")!;
    const visible = scroller.getBoundingClientRect();
    const rect = cell.getBoundingClientRect();
    if (rect.left < visible.left + head.offsetWidth || rect.right > visible.right)
      scroller.scrollLeft += rect.left-visible.left-head.offsetWidth;
    if (rect.top < visible.top+head.offsetHeight || rect.bottom > visible.bottom)
      scroller.scrollTop += rect.top-visible.top-head.offsetHeight;
  }
}

function paintChain() {
  if (currentChain === good) return;
  currentChain = good;
  const items = commodities();
  const item = (g: Good) => `<button data-good="${g}" aria-pressed="${g===good}">${icon(g)}${items[g]}</button>`;
  const arrow = icon("arrow");
  const plus = '<span class="plus">+</span>';
  const chain = byId("chain");
  chain.setAttribute("aria-label",t("Supply chain","Цепочка производства"));
  if (good === "food" || good === "grain") {
    chain.innerHTML = `<div>${item("grain")}${arrow}${item("food")}${arrow}<span>${t("Nutrition","Питание")}</span></div>`;
  } else if (good === "cloth") {
    chain.innerHTML = `<div>${item("cloth")}${arrow}<span>${t("Clothing","Одежда")}</span></div>`;
  } else {
    chain.innerHTML = `<div>${item("wood")}${arrow}${item("iron")}${plus}${item("copper")}${arrow}${item("tools")}</div>
      <div class="building">${item("tools")}${plus}${item("stone")}${arrow}<span>${t("Construction","Стройка")}</span></div>`;
  }
}

function bars(rows: [string,number][], max: number, precision: number, unit = "") {
  return rows.map(([name,value]) => `<div class="bars"><span>${name}</span>
    <i><b style="width:${100 * value/max}%"></b></i><strong>${fmt(value,precision)}${unit}</strong></div>`).join("");
}

function paintCity(frame: Frame, connections: { incoming: string[]; outgoing: string[] }) {
  const local = frame.markets[city]![good];
  const town = geo.towns.find(town => town.id === city)!;
  const s = frame.settlements[city]!;
  const items = commodities();
  const towns = names();
  const ruined = s.state === "ruins";
  const camp = s.population < 28 || (s.founded > 0 && frame.turn - s.founded < 18);
  const role = ruined ? t("Abandoned","Покинуто") : camp ? t("Camp","Лагерь") : stages()[s.stage];
  const change = s.population - (town.frontier ? 0 : town.population);
  const population = t("Population","Население");
  const portrait = byId("portrait");
  const district = frame.industry?.[city];
  byId("guild").hidden = !district;
  if (district) {
    const { specialty, project } = district;
    byId("industry-view").innerHTML = `${icon(specialty)}<span><small>${t("Industry","Промышленность")}</small>
      <b>${trades(ru)[specialty]}</b></span>${project ? `<i title="${t("Expansion","Расширение")}">${icon("tools")} ${items[project.good]}</i>` : ""}${icon("arrow")}`;
    const caption = t("Industry map","Карта отраслей");
    byId("industry-layer").innerHTML = icon("layers");
    byId("industry-layer").title = caption;
    byId("industry-layer").setAttribute("aria-label",caption);
    mark("industry-layer",layer === "industry");
  }
  const stamp = [seed, city, s.state, s.stage, camp, district?.specialty].join("/");
  if (portrait.dataset.stamp !== stamp) {
    portrait.dataset.stamp = stamp;
    portrait.innerHTML = skyline(town,s,seed,camp,district?.specialty) + heraldry(town,seed);
  }
  byId("rank").innerHTML = `${role} · ${icon("people")} ${s.population}`;
  byId("city-name").textContent = towns[city]!;
  byId("prosperity").textContent = t("Prosperity","Достаток");
  byId("prosperity-value").textContent = ruined ? "—" : fmt(100 * s.prosperity,1)+"%";
  mark("market-view",!development);
  mark("development-view",development);
  byId("market").hidden = development || ruined;
  byId("development").hidden = !development || ruined;
  byId("ruin").hidden = !ruined;
  byId("market-view").hidden = byId("development-view").hidden = ruined;
  if (ruined) {
    byId("ruin").innerHTML = `<h3>${t("Abandoned settlement","Заброшенное поселение")}</h3>
      <p>${t("The last residents have left. The market is dormant. Remaining buildings and deposits may attract settlers again.",
        "Последние жители уехали. Торги прекратились. Сохранившиеся постройки и месторождения могут снова привлечь поселенцев.")}</p>
      <button id="open-book">${t("Open chronicle","Открыть летопись")} ${icon("arrow")}</button>`;
    return;
  }
  if (development) {
    const justSettled = s.founded === frame.turn;
    const work = Math.min(s.coverage.stone,s.coverage.tools);
    const limiting = items[s.coverage.stone < s.coverage.tools ? "stone" : "tools"];
    const roads = geo.roads.flatMap((r,i) => frame.roadCapacity[i]! > 0 && (r.from === city || r.to === city) ?
      [`<div class="road-stat"><span>${towns[r.from === city ? r.to : r.from]}</span><b>${fmt(frame.roadCapacity[i]!)}</b></div>`] : []);
    const balance = frames.slice(Math.max(0,index-47),index+1).reduce((sum,f)=>sum+f.settlements[city]!.netMigration,0);
    byId("development").innerHTML = `<section class="progress">
      <h3>${t("Infrastructure","Инфраструктура")} <strong>${fmt(100*s.works,1)}%</strong></h3>
      <div class="stages">${stages().map((name,i)=>`<i title="${name}"><b style="width:${Math.min(100, Math.max(0,500*s.works-100*i))}%"></b></i>`).join("")}</div>
      <p>${justSettled ? t("Settlers arrived. The market opens next turn.","Поселенцы прибыли. Рынок откроется на следующем ходу.") :
        `${t("Construction","Строительство")} · ${fmt(100*work,0)}%${work<.999 ? " · " + t("Limited by ","Дефицит — ") + limiting.toLowerCase() : ""}`}</p>
      <div class="road-stat">${population}<b>${s.population} (${change>0?"+":""}${change})</b></div>
      <div class="road-stat">${t("Net migration","Сальдо миграции")} · ${Math.min(48,index+1)} ${t("turns","ход.")}<b>${balance>0?"+":""}${balance}</b></div>
      <div class="road-stat">${t("Savings per resident","Сбережения на человека")}<b>${fmt(s.cash)}</b></div>
      </section>
      ${justSettled ? "" : `<section><h3>${t("Needs met","Обеспеченность")}</h3>
      ${bars(Object.entries(s.coverage).map(([g,v])=>[items[g as Good],100*v]),100,0,"%")}</section>`}
      <section><h3>${t("Relative abundance","Богатство местных ресурсов")}</h3>
      ${bars(natural.map(g=>[icon(g)+items[g],town.resources[g]*100]),100,0,"%")}</section>
      <section><h3>${t("Road capacity per turn","Вместимость дорог за ход")}</h3>${roads.join("")}</section>`;
    return;
  }
  const previous = frames[index-1]?.settlements[city]!.state === "active" ? frames[index-1]!.markets[city]![good].price : undefined;
  const pct = previous === undefined ? 0 : (local.price / previous - 1) * 100;
  const movement = previous === undefined ? "—" : (pct > 0 ? "+" : "") + fmt(pct,1) + "%";
  byId("quote").innerHTML = `<h3>${icon(good)}${items[good]}</h3>
    <strong id="price">${priceFormat(local.price)}</strong>
    <span class="change ${pct < 0 ? "fall" : ""}" title="${t("Price change since last turn","Изменение цены с прошлого хода")}">${movement}</span>`;
  byId("history").innerHTML = graph(frames,index,city,good,fmt);
  paintChain();
  const rows: [string,number][] = [
    [t("Output","Выпуск"),local.produced], [t("Use","Расход"),local.used],
    [t("Supply","Предложение"),local.supply], [t("Demand","Спрос"),local.demand],
  ];
  byId("quantities").innerHTML = bars(rows, Math.max(1,...rows.map(row=>row[1])),1);
  const partners = (ids: string[]) => ids.map(id => towns[id]).join(", ") || "—";
  byId("exchange").innerHTML = `<h3>${t("In transit","В пути")}</h3>
    <div><span>${t("Inbound","Сюда")}</span><span>${partners(connections.incoming)}</span><b>${fmt(local.imported)}</b></div>
    <div><span>${t("Outbound","Отсюда")}</span><span>${partners(connections.outgoing)}</span><b>${fmt(local.exported)}</b></div>`;
}
function paintShock(frame: Frame) {
  const panel = byId("shock-panel");
  const row = shockHistory.observation(frame);
  panel.hidden = !row || !shockTarget;
  if (!row || !shockTarget) return;
  const towns = names();
  const data = shockReadout(row, ru, fmt, id => towns[id] ?? id);
  const title = document.createElement("h3");
  title.textContent = t("Supply shock", "Шок предложения") + " · " + towns[shockTarget] + " · " + commodities().grain;
  const phase = document.createElement("p");
  phase.textContent = t("Turn ", "Ход ") + row.turn + " · " + data.phase;
  const description = document.createElement("p");
  description.textContent = t("Grain capacity −90%, turns 12–23. Map and market views show the control world.",
    "Мощность производства зерна −90%, ходы 12–23. Карта и рынки показывают контрольный мир.");
  const table = document.createElement("table");
  table.style.width = "100%";
  table.style.overflowWrap = "anywhere";
  const head = table.createTHead().insertRow();
  for (const label of [t("Indicator", "Показатель"), ...data.columns]) {
    const cell = document.createElement("th");
    cell.scope = "col";
    cell.textContent = label;
    head.append(cell);
  }
  const body = table.createTBody();
  for (const [label, normal, disturbed] of data.rows) {
    const line = body.insertRow();
    const cell = document.createElement("th");
    cell.scope = "row";
    cell.textContent = label;
    line.append(cell);
    line.insertCell().textContent = normal;
    line.insertCell().textContent = disturbed;
  }
  panel.replaceChildren(title, phase, description, table);
}

function render() {
  const frame = frames[index];
  if (!frame) return;
  const { turn } = frame;
  const active = geo.towns.filter(t=>frame.settlements[t.id]!.state==="active");
  if (frame.settlements[city]!.state === "wild") city = active[0]!.id;
  byId("market-count").textContent = String(active.length);
  const recent = frames.slice(Math.max(0,index-11),index+1).flatMap(f=>f.events.filter(e=>e.people>0 && e.from!==e.to));
  const summary = bulletin(frames,index,names(),ru);
  const strip = byId("bulletin");
  if (strip.dataset.text !== summary) {
    strip.innerHTML = summary;
    strip.dataset.text = summary;
  }
  const seek = byId("seek") as HTMLInputElement;
  byId("turn").textContent = String(turn);
  const season = Math.floor(((turn - 1) % 48) / 12);
  const seasonIcon = (["spring","summer","autumn","winter"] as const)[season]!;
  byId("land").dataset.season = seasonIcon;
  const seasonName = (ru ? ["Весна","Лето","Осень","Зима"] : ["Spring","Summer","Autumn","Winter"])[season];
  byId("calendar").innerHTML = icon(seasonIcon) + seasonName + " · " + t("Year ","Год ") + Math.ceil(turn / 48);
  seek.min = String(frames[0]!.turn);
  seek.max = String(frames.at(-1)!.turn);
  seek.value = String(turn);
  seek.style.setProperty("--through", (frames.length === 1 ? 0 : 100*index/(frames.length-1)) + "%");
  const latest = byId("latest") as HTMLButtonElement;
  latest.disabled = index === frames.length - 1;
  latest.textContent = bookmark ? "→ " + bookmark :
    latest.disabled ? (playing ? t("Live","Идёт") : t("Paused","Пауза")) : t("Latest","К концу");
  (byId("back") as HTMLButtonElement).disabled = index === 0;
  (byId("rewind") as HTMLButtonElement).disabled = index === 0;
  for (const g of goods) mark("good-" + g, good === g);
  const units = frame.cargo.filter(c=>c.good===good).reduce((n,c)=>n+c.quantity,0);
  const items = commodities();
  const building = Object.values(frame.industry ?? {}).filter(d => d.project).length;
  const key = {
    industry: t("Leading industry","Специализация") + " · " + icon("tools") + " " + building,
    trade: icon("arrow")+" "+items[good]+" · "+fmt(units)+" "+t("in transit","в пути"),
    prices: items[good]+t(" · price per unit"," · цена за единицу"),
    population: icon("people")+" "+Object.values(frame.settlements).reduce((n,s)=>n+s.population,0)+" "+t("residents","жителей"),
    infrastructure: t("Road capacity · city works","Мощность дорог · развитие"),
    resources: t("Main local resource","Главный местный ресурс"),
    production: items[good]+t(" · output"," · выпуск"),
    migration: icon("people")+" "+recent.reduce((n,e)=>n+e.people,0)+t(" moved · "," чел. · ")+Math.min(12,index+1)+t(index===0 ? " turn" : " turns"," ход."),
    geography: t("Towns ","Поселения ")+active.length+t(" · Roads "," · Дороги ")+frame.roadCapacity.filter(q=>q>0).length,
    prosperity: t("Living standards","Уровень жизни"),
  };
  byId("key").innerHTML = key[layer];
  const connections = paintMap(frame,city,good,layer,names(),items,fmt,recent,ru);
  paintTable(frame);
  paintCity(frame,connections);
  paintShock(frame);
  paintTip();
}

function append(reply: WorkerResponse) {
  const frame = shockHistory.record(reply);
  for (const e of frame.events) {
    if (e.kind === "founding" && !firstFounding.has(e.to)) firstFounding.set(e.to, frame.turn);
  }
  frames.push(frame);
  if (frames.length > historyLimit) frames.shift();
  index = frames.length - 1;
  document.body.classList.remove("starting");
  if (bookmark && frame.turn < bookmark) {
    if (frame.turn === 1 || frame.turn % 8 === 0) render();
    if (!document.hidden) advance();
    return;
  }
  if (bookmark) {
    bookmark = 0;
    const target = frame.settlements[requestedTown];
    if (target && target.state !== "wild") {
      city = requestedTown;
      render();
      return showTown(goods.find(g => g === query.get("plant")));
    }
  }
  render();
}

function advance(manual = false) {
  if (index < frames.length - 1) {
    index++;
    render();
  } else if (deferred) {
    // Resuming a bookmark can request the next step from inside append.
    const reply = deferred;
    deferred = undefined;
    append(reply);
  } else if (frames.length && byId("fault").hidden) {
    if (manual) waitingStep = true;
    if (!pending) {
      pending = true;
      worker.postMessage(null);
    }
  }
}

function setPlayback(play: boolean) {
  window.clearInterval(timer);
  waitingStep = false;
  playing = play && byId("fault").hidden === true;
  const active = playing && !document.hidden && !dialog.open;
  if (active) timer = window.setInterval(advance,1000/speed);
  byId("land").classList.toggle("playing", active);
  byId("land").style.setProperty("--period", 1.4 / Math.sqrt(speed) + "s");
  const button = byId("run");
  const label = playing ? t("Pause","Пауза") : t("Play","Продолжить");
  button.title = label;
  button.setAttribute("aria-label",label);
  button.innerHTML = icon(playing ? "pause" : "play");
  mark("run",playing);
  speeds.forEach(s => mark("speed-" + s, speed === s));
  render();
}

function start(value: number, experiment = false) {
  worker?.terminate();
  seed = value;
  shockHistory = createShockHistory();
  shockTarget = undefined;
  if (experiment) dynamic = false;
  firstFounding.clear();
  frames.length = index = 0;
  deferred = undefined;
  pending = true;
  byId("fault").hidden = true;
  if (!dynamic && layer === "industry") layer = "trade";
  geo = generateWorld(seed);
  city = geo.towns[0]!.id;
  if (experiment) shockTarget = geo.towns.find(town => !town.frontier)!.id;
  mount();
  byId("turn").textContent = "…";
  document.body.classList.add("starting");
  const current = worker = new Worker(workerUrl);
  current.onmessage = ({ data }: MessageEvent<WorkerResponse>) => {
    if (worker !== current) return;
    pending = false;
    // A reply already in flight must never move a paused or scrubbed view.
    const following = playing && !document.hidden && !dialog.open && index === frames.length - 1;
    if (!frames.length || following || waitingStep) append(data);
    else deferred = data;
    waitingStep = false;
  };
  current.onerror = () => {
    if (worker !== current) return;
    worker.terminate();
    document.body.classList.remove("starting");
    byId("fault").hidden = false;
    byId("fault").textContent = t("Simulation stopped. Choose a seed to restart.","Расчёт остановлен. Выберите сид для перезапуска.");
    setPlayback(false);
  };
  const shock: SupplyShock | undefined = shockTarget ? {
    city: shockTarget, good: "grain", startTurn: 12, endTurnExclusive: 24, capacityFactor: .1,
  } : undefined;
  const request: WorkerRequest = shock ? { seed, shock } : dynamic ? { seed, industry: true } : seed;
  current.postMessage(request);
  drawWorld(geo);
  setPlayback(true);
}

function seekTo(position: number) {
  index = Math.max(0, Math.min(frames.length - 1, position));
  setPlayback(false);
}

function showTown(plant?: Good) {
  if (!frames.length) return;
  openDossier(dialog, frames.slice(0,index+1), geo.towns.find(town => town.id === city)!,
    seed, firstFounding.get(city) ?? 0, names(), commodities(), ru, plant);
  setPlayback(playing);
}

function about() {
  const title = t("A living atlas","Живой атлас");
  dialog.innerHTML = control("close",t("Close","Закрыть")) + `<h2 id="modal-title">${title}</h2>` +
    t(`<p>Each seed starts with 4–8 towns. Open the Chronicle to revisit migrations, new camps, lost towns and roads. The Migration layer traces moves over the last 12 turns. The TypeScript engine runs locally. Enter the same seed to repeat a world.</p>
       <p>Follow a good from its market to a related industry. Grain feeds bakeries. Timber supports iron mines. Iron and copper go to toolmakers. Cloth and food help sustain the population.</p>
       <p>Open Development to see local resources and needs. Each town uses stone and tools for construction and upkeep. The scarcer one limits building. Better roads carry more. Housing and prosperity affect population every 12 turns. A year lasts 48 turns.</p>
       <p>Arrows show paid shipments of the selected good, delivered next turn. Width indicates volume. Supply and demand show the local market after dispatch. Trade counts local sales. Stocks include workshop and household inventories. Use counts production inputs and household consumption.</p>
       <p>Change layers on the map or click a price to compare cities. Select any of the last ${historyLimit} turns to pause. Play catches up and continues. Cell charts show up to 30 turns.</p>`,
    `<p>В начале в мире от 4 до 8 поселений. В летописи можно вернуться к основанию города, исходу жителей и открытию дорог. Слой «Переселение» показывает перемещения за последние 12 ходов. Движок на TypeScript работает в браузере. Введите тот же сид, чтобы повторить мир.</p>
       <p>Выберите товар и переходите по цепочке производства. Из зерна пекут хлеб, древесиной укрепляют железные рудники, из железа и меди делают инструменты. Жителям нужны еда и ткань.</p>
       <p>Во вкладке «Развитие» видны местные ресурсы и потребности. Строительство и ремонт требуют камня и инструментов. Темп работ ограничивает тот материал, которого не хватает. Развитые дороги пропускают больше грузов. Каждые 12 ходов жильё и достаток влияют на численность жителей. Год длится 48 ходов.</p>
       <p>Стрелка показывает направление оплаченной поставки, толщина линии — объём. Груз придёт на следующем ходу. Спрос и предложение показаны после отправок. Оборот учитывает местные продажи. Запасы включают товары мастерских и жителей. Расход учитывает сырьё и потребление жителей.</p>
       <p>Переключайте слои карты и выбирайте цены в таблице. Нажмите на график, чтобы изучить любой из последних ${historyLimit} ходов. Линии в таблице показывают до 30 ходов.</p>`) +
    (dynamic ? `<p>${t("Industry ranks output per resident against the region and rewards exports. Workshops bid for workers. Surpluses or shortages can trigger construction after two seasons. Local builders buy unsold timber, stone and tools. These materials count as use. Losses and unsold stock can lead to cuts or suspension. Shortages can bring workshops back.",
      "Специализация зависит от выпуска на жителя по сравнению с другими городами и от экспорта. Предприятия конкурируют за рабочих. Через два сезона избыток выручки или дефицит товара может запустить стройку. После торгов строители выкупают остатки леса, камня и инструментов. Они входят в расход. Убытки и затоваривание ведут к сокращению или остановке производства. При дефиците оно может возобновиться.")}</p>` : "") +
    `<a href="./research.html">${t("Research runs","Исследовательские прогоны")}</a>`;
  dialog.showModal();
  setPlayback(playing);
}

function chooseSeed() {
  dialog.innerHTML = control("close",t("Close","Закрыть")) +
    `<h2 id="modal-title">${t("Start a simulation","Новая симуляция")}</h2>
    <p>${t("The same seed gives you the same economy, turn by turn. Each new visit starts with a random seed.",
    "Один и тот же сид воспроизводит мир ход за ходом. При открытии страницы сид выбирается случайно.")}</p>
    <form id="seed-form">
      <label for="seed-input">${t("Seed","Сид")}</label>
      <input id="seed-input" inputmode="numeric" autocomplete="off" value="${seed}" aria-describedby="hint">
      <small id="hint">${t("Whole number from 0 to 4294967295","Целое число от 0 до 4294967295")}</small>
      <label id="scenario"><input type="checkbox" id="industry-toggle" ${dynamic ? "checked" : ""}>
        ${t("Dynamic industry","Динамическая промышленность")}</label>
      <div><button id="random" type="button">${icon("dice")}${t("Random seed","Случайный сид")}</button>
      <button id="start-seed" type="submit">${icon("play")}${t("Start","Начать")}</button></div>
      <p>${t("Or compare two classic worlds with this seed. One has a temporary grain capacity shock.",
        "Или сравните два классических мира с этим сидом. В одном временно снижается мощность производства зерна.")}</p>
      <button id="start-shock" type="submit">${t("Compare supply shock", "Сравнить шок предложения")}</button>
    </form>`;
  dialog.showModal();
  setPlayback(playing);
  const input = byId("seed-input") as HTMLInputElement;
  input.select();
  input.oninput = () => input.removeAttribute("aria-invalid");
  byId("seed-form").onsubmit = event => {
    event.preventDefault();
    const value = parseSeed(input.value);
    if (value === undefined) {
      input.setAttribute("aria-invalid","true");
      input.focus();
      return;
    }
    dialog.close();
    dynamic = (byId("industry-toggle") as HTMLInputElement).checked;
    start(value, event.submitter?.id === "start-shock");
  };
}

let hover: number | undefined;
function position(clientX: number) {
  const rect = byId("history").querySelector(".plot")!.getBoundingClientRect();
  return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
}
function paintTip() {
  if (hover === undefined || !frames.length || byId("market").hidden) return;
  const frame = frames[Math.round(hover * (frames.length - 1))]!;
  const tip = document.createElement("span");
  tip.className = "tip";
  tip.style.left = (Math.max(.25, Math.min(.75, hover)) * 100) + "%";
  tip.textContent = t("Turn ","Ход ") + frame.turn + " · " + (frame.settlements[city]!.state==="active" ? priceFormat(frame.markets[city]![good].price) : "—");
  byId("history").querySelector(".plot")!.append(tip);
}
byId("history").addEventListener("pointermove", e => {
  if (!frames.length || e.pointerType === "touch") return;
  hover = position(e.clientX);
  byId("history").querySelector(".tip")?.remove();
  paintTip();
});
byId("history").addEventListener("pointerleave", () => {
  hover = undefined;
  byId("history").querySelector(".tip")?.remove();
});
byId("history").addEventListener("click", event => {
  if (frames.length) seekTo(Math.round(position(event.clientX) * (frames.length - 1)));
});
window.addEventListener("resize", () => {
  lastSelection = "";
  if (frames.length) paintTable(frames[index]!);
});
for (const event of ["pointerdown","keydown","input"]) {
  document.addEventListener(event, () => {
    if (!bookmark) return;
    bookmark = 0;
    render();
  }, true);
}
document.addEventListener("change", e => {
  const select = e.target as HTMLSelectElement;
  if (select.id !== "layer") return;
  layer = select.value as Layer;
  development = ["migration","resources","population","prosperity","infrastructure"].includes(layer);
  render();
});
document.addEventListener("input", e => {
  const input = e.target as HTMLInputElement;
  if (input.id === "seek") seekTo(input.valueAsNumber - Number(input.min));
});
document.addEventListener("pointerdown", e => {
  if ((e.target as Element).id === "seek") setPlayback(false);
});
document.addEventListener("click", e => {
  const button = (e.target as Element).closest("button");
  if (!button || button.disabled) return;
  const data = button.dataset;
  if (data.jump) {
    city = data.focus!;
    if (data.commodity) good = data.commodity as Good;
    layer = data.layer as Layer;
    (byId("layer") as HTMLSelectElement).value = layer;
    development = layer !== "prices" && layer !== "trade" && layer !== "industry";
    dialog.close();
    seekTo(Number(data.jump) - frames[0]!.turn);
    byId("atlas").scrollIntoView({block:"nearest"});
    return;
  }
  switch (button.id) {
    case "industry-view": return showTown(frames[index]?.industry?.[city]?.specialty);
    case "industry-layer":
      layer = layer === "industry" ? "trade" : "industry";
      (byId("layer") as HTMLSelectElement).value = layer;
      byId("atlas").scrollIntoView({block:"nearest"});
      return render();
    case "city-book": return showTown();
    case "open-book": case "bulletin": {
      if (!frames.length) return;
      dialog.innerHTML = control("close",t("Close","Закрыть")) + chronicle(frames,index,names(),ru);
      dialog.showModal();
      dialog.scrollTop = 0;
      return setPlayback(playing);
    }
    case "market-view": development = false; return render();
    case "development-view": development = true; return render();
    case "info": return about();
    case "seed": return chooseSeed();
    case "random":
      dynamic = (byId("industry-toggle") as HTMLInputElement).checked;
      dialog.close();
      return start(randomSeed());
    case "latest": return seekTo(frames.length - 1);
    case "close": return dialog.close();
    case "zoom-in": return zoomMap(.5);
    case "zoom-out": return zoomMap(-.5);
    case "center": return zoomMap(0);
    case "run": return setPlayback(!playing);
    case "back": return seekTo(index - 1);
    case "step": setPlayback(false); return advance(true);
    case "rewind": return seekTo(0);
    case "lang-ru": case "lang-en":
      ru = button.id === "lang-ru";
      try { localStorage.setItem(preference,ru ? "ru":"en"); } catch { /* session only */ }
      mount();
      byId(button.id).focus({preventScroll:true});
      setPlayback(playing);
      break;
  }
  if (data.speed) {
    speed = Number(data.speed);
    return setPlayback(playing);
  }
  if (data.city) {
    city = data.city;
    if (layer === "industry" && button.classList.contains("pin")) {
      const district = frames[index]?.industry?.[city];
      if (district) {
        const order = (e.target as Element).closest(".project-seal") && district.project;
        good = order ? order.good : district.specialty;
        render();
        return showTown(good);
      }
    }
  }
  if (data.good) {
    development = false;
    good = data.good as Good;
    if (layer !== "prices" && layer !== "production") {
      layer = "trade";
      (byId("layer") as HTMLSelectElement).value = layer;
    }
  }
  if (data.metric) metric = data.metric as Metric;
  render();
});
document.addEventListener("keydown", event => {
  if (dialog.open || event.repeat || event.altKey || event.ctrlKey || event.metaKey ||
      (event.target as Element).closest("input,button,a,select")) return;
  if (event.code === "Space") {
    event.preventDefault();
    setPlayback(!playing);
  } else if (event.key === "ArrowLeft") seekTo(index - 1);
  else if (event.key === "ArrowRight") { setPlayback(false); advance(true); }
});
dialog.addEventListener("close", () => setPlayback(playing));
document.addEventListener("visibilitychange", () => setPlayback(playing));
start(requestedSeed ?? randomSeed());
