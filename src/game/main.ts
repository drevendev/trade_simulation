/// <reference lib="dom" />
import { cities, goods, historyLimit, parseSeed, type City, type Good, type Frame } from "./model";
import { control, icon } from "./art";
import { zoomMap, paintMap } from "./map";
import { graph, spark, type Metric } from "./history";

declare const VALLEY_WORKER: string;
const workerUrl = URL.createObjectURL(new Blob([VALLEY_WORKER], { type: "text/javascript" }));
const frames: Frame[] = [];
let worker: Worker;
let pending = false;
let waitingStep = false;
let deferred: Frame | undefined;
let seed: number;
const randomSeed = () => crypto.getRandomValues(new Uint32Array(1))[0]!;
const byId = (id: string) => document.getElementById(id)!;
const dialog = document.querySelector("dialog")!;
const preference = "tradecraft.atlas.language";
const metrics = ["price","stock","produced","traded"] as const;
const speeds = [1,4,16];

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
  byId("links").innerHTML = `<button id="seed" title="${t("Change seed","Изменить сид")}">${icon("dice")}
    <span>${t("Seed","Сид")}</span><b id="seed-value">${seed}</b>${icon("down")}</button>
    <a href="./research.html" aria-label="${t("Research","Исследования")}"><span>${t("Research","Исследования")}</span> ${icon("external")}</a>
    <button id="info" aria-label="${t("About the simulation","О симуляции")}">${icon("info")}</button>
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
      ${control("rewind",t("Oldest visible turn","К началу графика"))}${control("back",t("Previous turn","Предыдущий ход"))}
      <button id="run"></button>${control("step",t("Next turn","Следующий ход"))}
    </div>
    <label for="seek">${label} <strong id="turn"></strong> </label>
    <input id="seek" type="range" min="1" max="1" step="1" value="1" aria-label="${label}">
    <button id="latest"></button>
    <div class="speeds" role="group" aria-label="${t("Playback speed","Скорость")}">
      ${speeds.map(s => `<button id="speed-${s}" data-speed="${s}">${s}×</button>`).join("")}
    </div>`;
  const labels = { price:t("Prices","Цены"), stock:t("Stocks","Запасы"), produced:t("Output","Выпуск"), traded:t("Local trade","Оборот") };
  byId("markets-title").textContent = t("Markets", "Рынки");
  byId("metrics").setAttribute("aria-label", t("Compare markets", "Сравнение рынков"));
  byId("metrics").innerHTML = metrics.map(m =>
    `<button id="metric-${m}" data-metric="${m}">${labels[m]}</button>`).join("");
  byId("history").setAttribute("role","group");
  byId("history").setAttribute("aria-label",t("Select a turn on the price chart or use the playback slider","Выберите ход на графике цены или ползунком времени"));
  byId("table").innerHTML = `<thead><tr><th>${t("City","Город")}</th>${goods.map(g =>
    `<th>${ru && g === "tools" ? '<abbr title="Инструменты">Инстр.</abbr>' : items[g]}</th>`).join("")}<th title="${t("Household savings per resident","Сбережения на человека")}">${t("Cash / head","На чел.")}</th></tr></thead>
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
    byId("cash-" + c).textContent = fmt(frame.cash[c],1);
    for (const g of goods) {
      const id = `cell-${c}-${g}`;
      const value = frame.markets[c][g][metric];
      const number = fmt(value,metric === "price" ? 2 : 1);
      const cell = byId(id);
      cell.setAttribute("aria-label", [names()[c], commodities()[g], number].join(", "));
      cell.innerHTML = `<span>${number}</span>` + spark(frames,index,c,g,metric);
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
  byId("history").innerHTML = graph(frames,index,city,good,fmt);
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
  byId("exchange").innerHTML = `<h3>${t(item + " in transit","В пути") + (ru ? " / " + item : "")}</h3>
    <div><span>${t("Inbound","Сюда")}</span><span>${partners(connections.incoming)}</span><b>${fmt(local.imported)}</b></div>
    <div><span>${t("Outbound","Отсюда")}</span><span>${partners(connections.outgoing)}</span><b>${fmt(local.exported)}</b></div>`;
}

function render() {
  const frame = frames[index];
  if (!frame) return;
  const { turn } = frame;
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
  latest.textContent = latest.disabled ? (playing ? t("Live","Идёт") : t("Paused","Пауза")) : t("Latest","К концу");
  (byId("back") as HTMLButtonElement).disabled = index === 0;
  (byId("rewind") as HTMLButtonElement).disabled = index === 0;
  for (const g of goods) mark("good-" + g, good === g);
  byId("key").innerHTML = `<span class="key-line">${icon("arrow")}</span>${t("To capital","В столицу")}
    <span class="key-line">${icon("arrow")}</span>${t("From capital","Из столицы")}`;
  const connections = paintMap(frame,city,good,names(),priceFormat);
  paintTable(frame);
  paintCity(frame,connections);
  paintTip();
}

function append(frame: Frame) {
  frames.push(frame);
  if (frames.length > historyLimit) frames.shift();
  index = frames.length - 1;
  document.body.classList.remove("starting");
  render();
}

function advance(manual = false) {
  if (index < frames.length - 1) {
    index++;
    render();
  } else if (deferred) {
    append(deferred);
    deferred = undefined;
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

function start(value: number) {
  worker?.terminate();
  seed = value;
  frames.length = index = 0;
  deferred = undefined;
  pending = true;
  byId("fault").hidden = true;
  byId("seed-value").textContent = String(seed);
  byId("turn").textContent = "…";
  document.body.classList.add("starting");
  const current = worker = new Worker(workerUrl);
  current.onmessage = ({ data }: MessageEvent<Frame>) => {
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
  current.postMessage(seed);
  setPlayback(true);
}

function seekTo(position: number) {
  index = Math.max(0, Math.min(frames.length - 1, position));
  setPlayback(false);
}

function about() {
  const title = t("How the valley works","Как устроена долина");
  dialog.innerHTML = control("close",t("Close","Закрыть")) + `<h2 id="modal-title">${title}</h2>` +
    t(`<p>Four cities, 400 residents and 12 workshops share one currency. The TypeScript engine runs here in your browser. Open the seed menu to run the same world again or start a new one.</p>
       <p>Each year lasts 48 turns. Seasons, local conditions and prices change how much workshops can produce. Households earn wages, buy goods and consume them. Cash per head is household savings per resident.</p>
       <p>Arrows point to buyers. Wider lines carry more goods. Shipments arrive next turn. Supply, demand and local trade show the market left after dispatch. Stocks are unsold workshop goods.</p>
       <p>Click a city or a table cell. The graph holds the last ${historyLimit} turns, the small charts up to 30. Select a past turn to pause. Play catches up and continues the simulation.</p>`,
      `<p>В четырёх городах живут 400 человек и работают 12 мастерских. Валюта общая. Движок на TypeScript считает каждый ход в браузере. В меню сида можно повторить мир или создать новый.</p>
       <p>Год длится 48 ходов. Время года, местные условия и цены влияют на объём производства. Жители получают зарплату, покупают и потребляют товары. В последнем столбце указаны сбережения на человека.</p>
       <p>Стрелка указывает на покупателя. Чем толще линия, тем больше груз. Доставка занимает один ход. Спрос, предложение и оборот показаны для местного рынка после отправок. Запасы — непроданные товары мастерских.</p>
       <p>Выберите город или ячейку таблицы. График хранит до ${historyLimit} последних ходов, линии в таблице — до 30. Выберите прошлый ход для паузы. После продолжения симуляция дойдёт до последнего хода и продолжит расчёт.</p>`) +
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
      <div><button id="random" type="button">${icon("dice")}${t("Random seed","Случайный сид")}</button>
      <button id="start-seed" type="submit">${icon("play")}${t("Start","Начать")}</button></div>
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
    start(value);
  };
}

let hover: number | undefined;
function position(clientX: number) {
  const rect = byId("history").querySelector(".plot")!.getBoundingClientRect();
  return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
}
function paintTip() {
  if (hover === undefined || !frames.length) return;
  const frame = frames[Math.round(hover * (frames.length - 1))]!;
  const tip = document.createElement("span");
  tip.className = "tip";
  tip.style.left = (Math.max(.25, Math.min(.75, hover)) * 100) + "%";
  tip.textContent = t("Turn ","Ход ") + frame.turn + " · " + priceFormat(frame.markets[city][good].price);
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
  switch (button.id) {
    case "info": return about();
    case "seed": return chooseSeed();
    case "random": dialog.close(); return start(randomSeed());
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
  else if (event.key === "ArrowRight") { setPlayback(false); advance(true); }
});
dialog.addEventListener("close", () => setPlayback(playing));
document.addEventListener("visibilitychange", () => setPlayback(playing));
seed = randomSeed();
mount();
start(seed);
