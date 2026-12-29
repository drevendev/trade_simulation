/// <reference lib="dom" />
import { advance, capacity, cities, dispatch, duration, goal, goods, lastDay, newGame, quote,
  type City, type Good, type Game } from "./economy";
import { advanceTutorial, startTutorial, type TutorialStep } from "./platform/tutorial";
import { decode, encode } from "./save";
import { cargo, coin, crest, icon, trend } from "./art";
import { compass, paintMap, zoomMap } from "./map";

const byId = (id: string) => document.getElementById(id)!;
const dialog = document.querySelector("dialog")!;
const saveKey = "tradecraft.valley";
let game = newGame();
let from: City = "farm", to: City = "capital", good: Good = "grain";
let qty = 20;
let view = "markets";
let speed = 1;
let timer: number | undefined;
let en = false;
let saveStatus: "ok" | "broken" | "unavailable" = "ok";
try {
  en = localStorage.getItem(saveKey + ".english") === "yes";
  const stored = localStorage.getItem(saveKey);
  if (stored) {
    try { game = decode(stored); } catch { saveStatus = "broken"; }
  }
} catch { saveStatus = "unavailable"; }

function save() {
  if (saveStatus === "broken") return;
  try {
    localStorage.setItem(saveKey, encode(game));
    saveStatus = "ok";
  } catch { saveStatus = "unavailable"; }
}
const t = (ru: string, english: string) => en ? english : ru;
const cityNames = () => en ?
  { capital: "Highcourt", forest: "Pinewood", forge: "Ironfell", farm: "Goldfield" } :
  { capital: "Вышеград", forest: "Сосновск", forge: "Горн", farm: "Златополь" };
const goodsNames = () => en ?
  { grain: "Grain", wood: "Timber", tools: "Tools" } :
  { grain: "Зерно", wood: "Лес", tools: "Инструменты" };
const specialty = { capital: "tools", forest: "wood", forge: "tools", farm: "grain" } as const;
const days = (n: number) => t(n === 1 ? "1 день" : n + " дня", n === 1 ? "1 day" : n + " days");
const number = (n: number) => n.toLocaleString(en ? "en-US" : "ru-RU");
const profit = (n: number) => `<b class="${n < 0 ? "loss" : "gain"}">${n > 0 ? "+" : ""}${number(n)}</b>`;
const running = () => timer !== undefined;
const onRoad = () => game.trips.filter(trip => trip.revenue === null);
const ended = () => game.day === lastDay;
const labels = (text: string) => `aria-label="${text}" title="${text}"`;

function paintHud() {
  const title = running() ? t("Пауза", "Pause") : t("Запустить время", "Run simulation");
  byId("hud").innerHTML = `
    <h1>${icon("logo")}Tradecraft</h1>
    <div class="wallet">${coin}<div><small>${t("Капитал","Capital")}</small><strong id="gold">${number(game.cash)}</strong></div></div>
    <div class="goal">${icon(game.cash >= goal ? "check" : "target")}<div><small>${t("Цель","Goal")}</small><strong>${number(goal)}</strong></div></div>
    <div class="time">
      <span class="date">${icon("calendar")}<b>${t("День","Day")} ${game.day}</b> / ${lastDay}</span>
      <button id="run" ${labels(title)} aria-pressed="${running()}" ${ended() ? "disabled" : ""}>${icon(running() ? "pause" : "play")}</button>
      <button id="speed" ${labels(t("Скорость времени", "Time speed"))}>${speed}×</button>
      <button id="step" ${ended() ? "disabled" : ""}>${icon("step")}${t("День вперёд", "Next day")}</button>
    </div>
    <div class="actions">
      <button id="lang" ${labels(t("Switch to English", "Перейти на русский"))}>${t("EN","RU")}</button>
      <button id="reset" ${labels(t("Новая игра", "New game"))}>${icon("reset")}</button>
      <button id="help" ${labels(t("Как играть", "How to play"))}>${icon("help")}</button>
    </div>`;
}

function guide() {
  if (saveStatus === "unavailable") return t("Сохранение недоступно. Игра идёт до закрытия страницы.", "Storage unavailable. Progress lasts until you close this page.");
  if (saveStatus === "broken") return t("Запись повреждена. Начните новую игру, чтобы заменить её.", "Invalid save. Start a new game to replace it.");
  if (ended()) return t("Торги завершены. Откройте итоги партии.", "Trading closed. Check your results.");
  const steps: TutorialStep<Game>[] = [
    { id: "send", kind: "action", title: "", body: t("На карте выберите город закупки. Груз продастся по цене в день прибытия.", "Pick a supplier on the map. Cargo sells at the price on arrival."), complete: s => s.trips.length > 0 },
    { id: "sell", kind: "action", title: "", body: t("Нажмите «День вперёд». Груз продастся по цене прибытия.", "Choose Next day. Cargo sells at the price on arrival."), complete: s => s.trips.some(trip => trip.revenue !== null) },
  ];
  const progress = advanceTutorial(steps, startTutorial(steps), game);
  return steps.find(step => step.id === progress.stepId)?.body ??
    t("Цена меняется каждый день. Крупные поставки снижают её.", "Prices change daily. Large deliveries drive them down.");
}

function paintTrade() {
  const names = cityNames(), items = goodsNames();
  const role = {
    capital: t("Столица","Capital city"), farm: t("Зерновой край", "Farmland"),
    forest: t("Лесной край","Lumber town"), forge: t("Кузнечный край","Ironworks"),
  };
  byId("trade").innerHTML = `
    <div class="vista ${from}"><div>
      <small>${icon(crest[from])}${role[from]}</small><h2>${names[from]}</h2>
    </div></div>
    <div id="order">
      <div class="local">
        <h3>${t("Городской рынок","Town market")}</h3>
        <div class="columns"><span>${t("Товар","Goods")}</span><span>${t("Запас","Stock")}</span><span>${t("Спрос","Demand")}</span><span>${t("Цена","Price")}</span></div>
        ${goods.map(g => {
          const market = game.markets[from][g];
          return `<button id="good-${g}" class="columns" data-good="${g}" aria-pressed="${g === good}">
            <span>${cargo(g)}${items[g]}</span><span>${market.stock}</span><span>${market.demand}</span><b>${market.price} ${coin}</b>
          </button>`;
        }).join("")}
      </div>
      <div class="destinations">
        <h3>${t("Куда везём", "Destination")}</h3>
        <div class="targets">
        ${cities.filter(c => c !== from).map(c => `<button id="to-${c}" data-to="${c}" aria-pressed="${c === to}">
          <strong>${names[c]}</strong><span>${game.markets[c][good].price} ${coin}<i></i> ${days(duration(from,c))}</span>
        </button>`).join("")}
        </div>
      </div>
      <div class="load">
        <h3><label for="quantity">${t("Количество","Quantity")}</label></h3>
        <div class="counter">
          <button id="less" ${labels(t("Уменьшить","Decrease"))}>${icon("minus")}</button>
          <input type="number" id="quantity" min="1" max="50" value="${qty}" inputmode="numeric">
          <button id="more" ${labels(t("Увеличить","Increase"))}>${icon("plus")}</button>
          <button id="max">${t("Макс.","Max")}</button>
        </div>
      </div>
      <div id="bill"></div>
      <div class="guidance">${icon("book")}<span>${guide()}</span></div>
    </div>`;
  paintBill();
}
function paintBill() {
  const {cost, freight, estimate, reason, max} = quote(game, from, to, good, qty);
  const warning = {
    stock: t(`В наличии ${game.markets[from][good].stock}. Уменьшите партию.`, `Only ${game.markets[from][good].stock} in stock. Reduce quantity.`),
    funds: t(`Нужно ${number(cost)}, есть ${number(game.cash)}.`, `Need ${number(cost)}, have ${number(game.cash)}.`),
    quantity: t("Укажите от 1 до 50 единиц.", "Choose 1 to 50 units."),
    full: t("Все караваны в пути. Переведите день.", "All caravans are away. Advance a day."),
    late: t("Не успеет к 30-му дню.", "Cannot arrive by day 30."),
    same: t("Выберите другой город.", "Choose a different town."),
  };
  const button = byId("bill");
  button.innerHTML = `<div class="sum"><span>${t("Закупка", "Purchase")}</span><strong>${number(cost - freight)} ${coin}</strong></div>
      <div class="sum"><span>${t("Перевозка", "Freight")}</span><strong>${number(freight)} ${coin}</strong></div>
      <div class="sum forecast"><span>${t("Прогноз прибыли","Est. profit")}</span><strong>${profit(estimate - cost)} ${coin}</strong></div>
      ${ended() ? `<button id="results" class="primary">${t("Итоги партии", "Results")}</button>` : `
      <button id="send" class="primary" ${reason ? "disabled" : ""}>
        ${icon("wagon")}${t("Отправить караван", "Send caravan")}<span>${number(cost)} ${coin}</span>
      </button>`}`;
  const note = document.querySelector<HTMLElement>(".guidance")!;
  note.classList.toggle("warning", !!reason && !ended());
  note.querySelector("span")!.textContent = reason && !ended() ? warning[reason] : guide();
  (byId("max") as HTMLButtonElement).disabled = !max;
  (byId("more") as HTMLButtonElement).disabled = qty >= 50;
  (byId("less") as HTMLButtonElement).disabled = qty <= 1;
}

function paintLedger() {
  const names = cityNames(), items = goodsNames();
  const traffic = onRoad();
  const tabs = [
    ["markets",icon("chart"),t("Цены в городах","Market prices")],
    ["traffic",icon("wagon"),t("Караваны","Caravans") + ` <em>${traffic.length}/${capacity}</em>`],
    ["log",icon("book"),t("Журнал","Ledger")],
  ];
  byId("tabs").innerHTML = tabs.map(([id, art, text]) =>
    `<button id="tab-${id}" data-tab="${id}" aria-pressed="${view === id}">${art}${text}</button>`).join("") +
    `<a href="./research.html">${t("Исследования", "Research")} ${icon("arrow")}</a>`;
  const root = byId("table");
  if (view === "markets") {
    root.innerHTML = `<table class="markets"><thead><tr><th>${t("Город","Town")}</th>${goods.map(g => `<th>${cargo(g)}${items[g]}</th>`).join("")}</tr></thead>
      <tbody>${cities.map(c => `<tr class="${c === from ? "chosen" : ""}">
        <th><button id="row-${c}" data-city="${c}">${icon(crest[c])}${names[c]}</button></th>
        ${goods.map(g => {
          const m = game.markets[c][g];
          return `<td><button id="cell-${c}-${g}" data-city="${c}" data-good="${g}" aria-pressed="${from === c && g === good}"
            title="${names[c]}, ${items[g]}"><b>${m.price}</b> ${trend(m.history)}</button></td>`;
        }).join("")}
      </tr>`).join("")}</tbody></table>`;
  } else {
    const trips = view === "traffic" ? traffic : [...game.trips].reverse();
    const columns = [t("Маршрут","Route"), t("Груз","Cargo"), t("Дни","Days"),t("Затраты","Outlay"), t("Продажа","Sale"), t("Прибыль","Profit")];
    root.innerHTML = trips.length ? `<table class="receipts"><thead><tr>${columns.map(col => `<th>${col}</th>`).join("")}</tr></thead>
      <tbody>${trips.map(trip => `<tr>
        <th>${names[trip.from]} ${icon("arrow")} ${names[trip.to]}</th>
        <td>${cargo(trip.good)}${trip.qty} <span>${items[trip.good]}</span></td>
        <td data-label="${columns[2]}">${trip.depart} → ${trip.arrival}</td><td data-label="${columns[3]}">${number(trip.cost)}</td>
        ${trip.revenue === null ? `<td colspan="2">${t("В пути до дня ","Arrives day ")}${trip.arrival}</td>` :
          `<td data-label="${columns[4]}">${number(trip.revenue)}</td><td data-label="${columns[5]}">${profit(trip.revenue - trip.cost)}</td>`}
      </tr>`).join("")}</tbody></table>` :
      `<p class="empty">${icon(view === "traffic" ? "wagon" : "book")}${view === "traffic" ?
        t("Все три каравана свободны. Выберите товар и город назначения.","All three caravans are ready. Choose goods and a destination.") :
        t("Здесь появятся расходы на рейсы, выручка и прибыль.","Your shipment costs, sales and profit will appear here.")}</p>`;
  }
}

function render(launched = false) {
  const focus = document.activeElement?.id;
  const scroll = byId("table").scrollTop;
  document.documentElement.lang = en ? "en" : "ru";
  document.title = "Tradecraft — " + t("Торговая долина", "Merchant Valley");
  paintHud();
  paintMap(from, to, cityNames(), onRoad(), game.day, launched ? game.trips.at(-1) : undefined);
  paintTrade();
  paintLedger();
  byId("table").scrollTop = scroll;
  if (focus) byId(focus)?.focus({ preventScroll: true });
}

function controls() {
  byId("map-tools").innerHTML = `<div class="zoom">
    <button id="zoom-in" ${labels(t("Приблизить","Zoom in"))}>${icon("plus")}</button>
    <button id="zoom-out" ${labels(t("Отдалить","Zoom out"))}>${icon("minus")}</button>
    <button id="center" ${labels(t("Вся карта","Fit map"))}>${icon("focus")}</button>
  </div>${compass}`;
  zoomMap(0);
}

let hide: number;
function notice(message: string) {
  const node = byId("notice");
  clearTimeout(hide);
  node.textContent = message;
  hide = window.setTimeout(() => { node.textContent = ""; }, 4200);
}

function stop() {
  window.clearInterval(timer);
  timer = undefined;
}
function start() {
  stop();
  if (!ended()) timer = window.setInterval(nextDay, 3600 / speed);
}
function nextDay() {
  if (ended()) return;
  game = advance(game);
  const arriving = game.trips.filter(trip => trip.arrival === game.day);
  if (arriving.length) {
    const received = arriving.reduce((sum, trip) => sum + trip.revenue!, 0);
    const net = received - arriving.reduce((sum, trip) => sum + trip.cost, 0);
    notice(t(`Продано на ${number(received)}. Прибыль ${number(net)}.`, `Sales ${number(received)}. Profit ${number(net)}.`));
    if (view === "traffic" && !onRoad().length) view = "log";
  } else notice("");
  save();
  if (ended()) stop();
  render();
  if (ended()) modal("results");
}

function modal(kind: string) {
  notice("");
  const restart = kind === "reset";
  const won = game.cash >= goal;
  let title = restart ? t("Начать заново?", "Start over?") :
    won ? t("Цель достигнута!", "Goal reached!") : t("Торговый сезон окончен", "Season complete");
  let copy = restart ? t("Текущая партия и её сохранение будут заменены.", "This will replace the current game and save.") :
    `<p>${t("Итоговый капитал", "Final capital")} <strong>${number(game.cash)} ${coin}</strong></p>
    <p>${t("Цель", "Goal")} ${number(goal)} ${coin}</p>
    <p>${t("Доставлено караванов","Caravans delivered")} ${game.trips.length}</p>
    <p>${t("Чистая прибыль", "Net profit")} ${profit(game.cash - 1000)} ${coin}</p>`;
  if (kind === "help") {
    title = t("Как играть", "How to play");
    copy = t(`<p>К концу 30-го дня накопите <b>2 000 монет</b>. На старте у вас 1 000 монет и три каравана.</p>
      <p>Выберите на карте город закупки, затем товар и город продажи. В таблице цен можно сразу выбрать город и товар. Линии показывают последние 11 дней, числа рядом — изменение за день.</p>
      <p>За отправку сразу спишутся закупка и перевозка. Один караван везёт до 50 единиц. Перевозка за единицу стоит одну монету плюс ещё одну за каждый день пути.</p>
      <p>Переведите день или запустите часы. Груз продастся автоматически по <b>цене в день прибытия</b>. Чем больше привезёте, тем сильнее может упасть цена. Проверьте результат в журнале.</p>`,
      `<p>Finish day 30 with <b>2,000 coins</b>. You start with 1,000 coins and three caravans.</p>
      <p>Pick a town on the map, then cargo and a destination. Or choose a town and goods directly in the prices table. Lines show 11 days of prices. Figures beside them show the daily change.</p>
      <p>Pay for goods and freight at dispatch. A caravan holds 50 units. Freight per unit is one coin plus one per travel day.</p>
      <p>Step one day or run the clock. Cargo sells automatically at the <b>price on arrival</b>. Large deliveries can drive it down. Check your ledger for the result.</p>`) +
      `<a href="./research.html">${t("Открыть архив симуляций","Open research runs")} →</a>`;
  }
  dialog.innerHTML = `<button id="close" ${labels(t("Закрыть","Close"))}>${icon("close")}</button>
    <h2 id="modal-title">${title}</h2><div>${copy}</div>
    ${kind === "help" ? "" : `<button id="confirm" class="primary">${t("Новая игра","New game")}</button>
      <button id="cancel">${restart ? t("Отмена","Cancel") : t("К итогам на карте","View map")}</button>`}`;
  dialog.showModal();
}

function send() {
  const next = dispatch(game, from, to, good, qty);
  if (next === game) return;
  game = next;
  const trip = game.trips.at(-1)!;
  const town = cityNames()[to];
  notice(t(`${town} ждёт груз на ${trip.arrival}-й день. Списано ${number(trip.cost)}.`,
    `Due at ${town} on day ${trip.arrival}. Paid ${number(trip.cost)}.`));
  view = "traffic";
  save();
}

document.addEventListener("focusin", e => {
  if ((e.target as Element).id === "quantity" && running()) {
    stop();
    paintHud();
  }
});

document.addEventListener("input", e => {
  const target = e.target as HTMLInputElement;
  if (target.id !== "quantity") return;
  qty = target.valueAsNumber || 0;
  stop();
  paintHud();
  paintBill();
});

document.addEventListener("click", e => {
  const button = (e.target as Element).closest("button");
  if (!button || button.disabled) return;
  const {city, good: selected, to: destination, tab} = button.dataset;
  if (tab) {
    view = tab;
    byId("table").scrollTop = 0;
  } else if (city || selected || destination) {
    stop();
    if (city) {
      const previous = from;
      from = city as City;
      if (from === to) to = previous;
      good = specialty[from];
    }
    if (selected) good = selected as Good;
    if (destination) to = destination as City;
    notice("");
  } else switch (button.id) {
    case "zoom-in": return zoomMap(0.5);
    case "zoom-out": return zoomMap(-0.5);
    case "center": return zoomMap(0);
    case "run": running() ? stop() : start(); break;
    case "speed":
      speed = speed === 4 ? 1 : speed * 2;
      if (running()) start();
      break;
    case "step": stop(); return nextDay();
    case "less": case "more": case "max":
      stop();
      qty = button.id === "max" ? quote(game, from, to, good, qty).max :
        Math.max(1, Math.min(50, Math.trunc(qty) + (button.id === "more" ? 1 : -1)));
      break;
    case "send": stop(); send(); break;
    case "lang":
      en = !en;
      try { localStorage.setItem(saveKey + ".english", en ? "yes" : "no"); } catch { /* session only */ }
      notice("");
      controls();
      break;
    case "results": case "help": case "reset":
      stop();
      render();
      return modal(button.id);
    case "close": case "cancel": return dialog.close();
    case "confirm":
      dialog.close();
      game = newGame();
      from = "farm"; to = "capital"; good = "grain"; qty = 20;
      speed = 1;
      view = "markets";
      zoomMap(0);
      saveStatus = "ok";
      save();
      break;
  }
  render(button.id === "send");
  if (tab || button.id === "send") byId("table").scrollTop = 0;
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden && running()) { stop(); render(); }
});
controls();
render();
