/// <reference lib="dom" />
import { cities, goods, parseRecording, type City, type Good, type Frame } from "./recording";
import { control, icon } from "./art";
import { zoomMap, paintMap } from "./map";
import { graph, spark, trace, type Metric } from "./history";

declare const RECORDED_CSV: string;
const frames = parseRecording(RECORDED_CSV);
const byId = (id: string) => document.getElementById(id)!;
const dialog = document.querySelector("dialog")!;
const preference = "tradecraft.atlas.language";
const metrics = ["price","stock","traded"] as const;
const speeds = [1,2,4];

let ru = false;
try { ru = localStorage.getItem(preference) === "ru"; } catch { /* use English */ }
let city: City = "capital";
let good: Good = "food";
let metric: Metric = "price";
let index = 0;
let speed = 1;
let playing = true;
let timer: number | undefined;
const t = (en: string, russian: string) => ru ? russian : en;
const names = () => ru ?
  { capital: "Вышеград", forest: "Сосновск", forge: "Горн", farm: "Златополь" } :
  { capital: "Highcourt", forest: "Pinewood", forge: "Ironfell", farm: "Goldfield" };
const commodities = () => ru ?
  { food: "Еда", wood: "Лес", tools: "Инструменты" } :
  { food: "Food", wood: "Timber", tools: "Tools" };
const priceFormat = (n: number) => fmt(n, 2);
function fmt(n: number, precision = 1) {
  const number = n.toFixed(precision);
  return ru ? number.replace(".",",") : number;
}
function mark(id: string, selected: boolean) {
  byId(id).setAttribute("aria-pressed", String(selected));
}
const money = (n: number) => n.toLocaleString(ru ? "ru-RU" : "en-US", {minimumFractionDigits:2, maximumFractionDigits:2});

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
  byId("links").innerHTML = `<a href="./research.html">${t("Research","Исследования")} ${icon("external")}</a>
    <button id="info" aria-label="${t("About this recorded run","Об этой записи")}">${icon("info")}<span>${t("Recorded run","Запись симуляции")}</span></button>
    <div class="langs"><button id="lang-en" lang="en" aria-label="English" aria-pressed="${!ru}">EN</button>
    <button id="lang-ru" lang="ru" aria-label="Русский" aria-pressed="${ru}">RU</button></div>`;
  byId("atlas").setAttribute("aria-label", t("Trade map","Карта торговли"));
  byId("zoom").innerHTML = control("plus",t("Zoom in","Приблизить"),"zoom-in") +
    control("minus",t("Zoom out","Отдалить"),"zoom-out") +
    control("center",t("Fit map","Вся карта"));
  zoomMap(0);
  const label = t("Turn", "Ход");
  byId("transport").setAttribute("aria-label", t("Simulation playback","Воспроизведение симуляции"));
  byId("transport").innerHTML = `
    <div class="player">
      ${control("rewind",t("First turn","В начало"))}${control("back",t("Previous turn","Предыдущий ход"))}
      <button id="run"></button>${control("step",t("Next turn","Следующий ход"))}
    </div>
    <label for="seek">${label} <strong id="turn"></strong> <span>/ ${frames.length}</span></label>
    <input id="seek" type="range" min="1" max="${frames.length}" step="1" value="1" aria-label="${label}">
    <div class="speeds" role="group" aria-label="${t("Playback speed","Скорость")}">
      ${speeds.map(s => `<button id="speed-${s}" data-speed="${s}">${s}×</button>`).join("")}
    </div>`;
  const labels = { price:t("Prices","Цены"), stock:t("Stocks","Запасы"), traded:t("Local trade","Местный оборот") };
  byId("markets-title").textContent = t("Markets", "Рынки");
  byId("metrics").setAttribute("aria-label", t("Compare markets", "Сравнение рынков"));
  byId("metrics").innerHTML = metrics.map(m =>
    `<button id="metric-${m}" data-metric="${m}">${labels[m]}</button>`).join("");
  byId("history").setAttribute("role","group");
  byId("history").setAttribute("aria-label",t("Select a turn on the price chart or use the playback slider","Выберите ход на графике цены или ползунком времени"));
  byId("table").innerHTML = `<thead><tr><th>${t("City","Город")}</th>${goods.map(g =>
    `<th>${ru && g === "tools" ? '<abbr title="Инструменты">Инстр.</abbr>' : items[g]}</th>`).join("")}<th>${t("Treasury","Казна")}</th></tr></thead>
    <tbody>${cities.map(c => `<tr id="row-${c}"><th><button data-city="${c}">${names()[c]}</button></th>
      ${goods.map(g => `<td><button id="cell-${c}-${g}" data-city="${c}" data-good="${g}"><span></span></button></td>`).join("")}
      <td id="cash-${c}"></td></tr>`).join("")}</tbody>`;
  byId("quantities").innerHTML = `<h3>${t("Supply and demand","Предложение и спрос")}</h3>
    <div class="legend"><span>${t("Supply","Предложение")}</span><span>${t("Demand","Спрос")}</span></div>
    ${goods.map(g => `<button class="bars" id="bars-${g}" data-good="${g}">
      <span>${items[g]}</span><span class="measure"><i></i><i></i></span>
      <span class="readings"><b></b><b></b></span></button>`).join("")}`;
}

function paintTable(frame: Frame) {
  metrics.forEach(m => mark("metric-" + m, metric === m));
  for (const c of cities) {
    byId("row-" + c).classList.toggle("selected",c === city);
    byId("cash-" + c).textContent = money(frame.markets[c].food.city_money);
    for (const g of goods) {
      const id = `cell-${c}-${g}`;
      const value = frame.markets[c][g][metric];
      const number = fmt(value,metric === "price" ? 2 : 1);
      const cell = byId(id);
      cell.setAttribute("aria-label", [names()[c], commodities()[g], number].join(", "));
      cell.innerHTML = `<span>${number}</span>` + spark(trace(frames,c,g,metric),index);
      mark(id, c === city && good === g);
    }
  }
}

function paintCity(frame: Frame, connections: { incoming: string[]; outgoing: string[] }) {
  const all = frame.markets[city];
  const local = all[good];
  const item = commodities()[good];
  const role = {
    capital: t("River capital","Речная столица"), forest: t("Timber district","Лесной край"),
    forge: t("Ironworks","Кузницы"), farm: t("Farmland","Пашни"),
  };
  byId("identity").innerHTML = `<div><small>${role[city]}</small><h2 id="city-name">${names()[city]}</h2></div>
    <div class="coverage"><small>${t(item + " needs met","Потребность закрыта")}</small><strong>${fmt(100 * local.satisfaction,1)}%</strong></div>`;
  const previous = frames[index - 1]?.markets[city][good].price;
  const change = previous === undefined ? 0 : (local.price / previous - 1) * 100;
  const movement = previous === undefined ? "—" : (change > 0 ? "+" : "") + fmt(change,1) + "%";
  const priceLabel = t(item + " price", { food: "Цена еды", wood: "Цена леса", tools: "Цена инструментов" }[good]);
  byId("quote").innerHTML = `<h3>${priceLabel}</h3>
    <strong id="price">${priceFormat(local.price)}</strong>
    <span class="change ${change < 0 ? "fall" : ""}" title="${t("Change since last turn","Изменение с прошлого хода")}">${movement}</span>`;
  byId("history").innerHTML = graph(trace(frames,city,good,"price"), local, frame, fmt);
  const quantityMax = Math.max(1,...goods.flatMap(g => [all[g].supply,all[g].demand]));
  for (const g of goods) {
    const id = "bars-" + g;
    mark(id, g === good);
    const bar = byId(id);
    const { supply, demand } = all[g];
    [supply,demand].forEach((value,i) => {
      bar.querySelectorAll("i")[i]!.style.width = 100 * value / quantityMax + "%";
      bar.querySelectorAll("b")[i]!.textContent = fmt(value);
    });
    bar.setAttribute("aria-label", commodities()[g] + t(", supply ", ", предложение ") + fmt(supply) +
      t(", demand ",", спрос ") + fmt(demand));
  }

  const partners = (ids: string[]) => ids.map(id => names()[id as City]).join(", ") || "—";
  byId("exchange").innerHTML = `<h3>${t(item + " trade","Торговля") + (ru ? " / " + item : "")}</h3>
    <div><span>${t("Imports","Импорт")}</span><span>${partners(connections.incoming)}</span><b>${fmt(local.imported)}</b></div>
    <div><span>${t("Exports","Экспорт")}</span><span>${partners(connections.outgoing)}</span><b>${fmt(local.exported)}</b></div>`;
}

function render() {
  const frame = frames[index]!;
  const seek = byId("seek") as HTMLInputElement;
  byId("turn").textContent = String(frame.turn);
  seek.value = String(frame.turn);
  seek.style.setProperty("--through", 100*index/(frames.length-1) + "%");
  (byId("back") as HTMLButtonElement).disabled = index === 0;
  (byId("step") as HTMLButtonElement).disabled = index === frames.length - 1;
  for (const g of goods) mark("good-" + g, good === g);
  byId("key").innerHTML = `<span class="key-line">${icon("arrow")}</span>${t("To capital","В столицу")}
    <span class="key-line">${icon("arrow")}</span>${t("From capital","Из столицы")}`;
  const connections = paintMap(frame,city,good,names(),priceFormat);
  paintTable(frame);
  paintCity(frame,connections);
}

function setPlayback(play: boolean) {
  window.clearInterval(timer);
  playing = play;
  const active = playing && !document.hidden && !dialog.open;
  if (active) timer = window.setInterval(() => {
    index = (index + 1) % frames.length;
    render();
  },1600/speed);
  byId("land").classList.toggle("playing", active);
  byId("land").style.setProperty("--period", 1.4 / speed + "s");
  const button = byId("run");
  const label = play ? t("Pause","Пауза") : t("Play","Продолжить");
  button.title = label;
  button.setAttribute("aria-label",label);
  button.innerHTML = icon(play ? "pause" : "play");
  mark("run",play);
  speeds.forEach(s => mark("speed-" + s, speed === s));
}
function seekTo(position: number) {
  setPlayback(false);
  index = Math.min(frames.length - 1, Math.max(0,position));
  render();
}

function about() {
  const title = t("About this run","Об этом прогоне");
  dialog.innerHTML = control("close",t("Close","Закрыть")) + `<h2 id="modal-title">${title}</h2>` +
    t(`<p>These 300 turns come from the original C# simulation with seed 42. The recording loops automatically. Select a town or a market cell to inspect it. Drag the timeline or click the price chart to pause at a turn.</p>
       <p>Map labels show the selected commodity’s price. Arrows point towards the buyer. Their width reflects units traded at the outer town. No arrow means no trade on that road.</p>
       <p>Exports count units bought at origin. Imports count units sold at destination after transport losses. Some goods can remain unsold. Local trade excludes shipments.</p>
       <p>The main chart shows all 300 prices. Each market cell shows a 30-turn window with the current turn marked. Supply and demand bars share a scale within the selected city and turn. Price changes are relative to the preceding turn.</p>`,
      `<p>Это 300 ходов исходной симуляции на C# с начальным значением 42. Запись повторяется. Нажмите на город или ячейку рынка, чтобы изучить показатели. Ползунок и график цены останавливают запись на выбранном ходу.</p>
       <p>На карте указаны цены выбранного товара. Стрелка указывает на покупателя, её толщина зависит от объёма торговли в городе за пределами столицы. Если стрелки нет, на этом пути не было торговли.</p>
       <p>Экспорт учитывает объём закупки в городе отправления, импорт — продажи после потерь в пути. Часть товара может остаться непроданной. Местный оборот не включает поставки из других городов.</p>
       <p>На графике цен видны все 300 ходов. В таблице показаны отрезки по 30 ходов с отметкой текущего. У полос спроса и предложения общая шкала для выбранного города и хода. Изменение цены рассчитано к предыдущему ходу.</p>`) +
    `<a href="./run.csv" download>${t("Download the recording","Скачать данные")} (CSV)</a>`;
  dialog.showModal();
  setPlayback(playing);
}

byId("history").addEventListener("click", event => {
  const rect = byId("history").querySelector(".plot")!.getBoundingClientRect();
  seekTo(Math.round((event.clientX - rect.left) / rect.width * (frames.length - 1)));
});
document.addEventListener("input", e => {
  const input = e.target as HTMLInputElement;
  if (input.id === "seek") seekTo(input.valueAsNumber - 1);
});
document.addEventListener("pointerdown", e => {
  if ((e.target as Element).id === "seek") setPlayback(false);
});
document.addEventListener("click", e => {
  const button = (e.target as Element).closest("button");
  if (!button || button.disabled) return;
  const data = button.dataset;
  switch (button.id) {
    case "info": return about();
    case "close": return dialog.close();
    case "zoom-in": return zoomMap(.5);
    case "zoom-out": return zoomMap(-.5);
    case "center": return zoomMap(0);
    case "run": return setPlayback(!playing);
    case "back": return seekTo(index - 1);
    case "step": return seekTo(index + 1);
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
  if (data.city) city = data.city as City;
  if (data.good) good = data.good as Good;
  if (data.metric) metric = data.metric as Metric;
  render();
});
document.addEventListener("keydown", event => {
  if (dialog.open || event.repeat || event.altKey || event.ctrlKey || event.metaKey ||
      (event.target as Element).closest("input,button,a")) return;
  if (event.code === "Space") {
    event.preventDefault();
    setPlayback(!playing);
  } else if (event.key === "ArrowLeft") seekTo(index - 1);
  else if (event.key === "ArrowRight") seekTo(index + 1);
});
dialog.addEventListener("close", () => setPlayback(playing));
document.addEventListener("visibilitychange", () => setPlayback(playing));
mount();
render();
setPlayback(true);
