import { icon } from "./art";
import { workshop } from "./illuminations";
import { constructionTime, goods, inputs, type Good, type Frame, type Plant } from "./model";
import { trend } from "./trends";

export const trades = (ru: boolean): Record<Good,string> => ru ? {
  food:"Пекарня", grain:"Мельница", wood:"Лесопилка", iron:"Железный рудник",
  copper:"Медный рудник", stone:"Каменоломня", tools:"Кузница", cloth:"Ткацкая мастерская",
} : {
  food:"Bakery", grain:"Gristmill", wood:"Sawmill", iron:"Iron mine",
  copper:"Copper mine", stone:"Quarry", tools:"Smithy", cloth:"Weaving hall",
};

const net = (p: Plant) => p.revenue - p.wages - p.purchases;

// Cargo recorded on turn t is delivered on t+1 in the valley. Compare only
// completed intervals within the current occupation and visible history.
export function deliveries(past: Frame[], city: string, good: Good) {
  const start = past.at(-1)!.settlements[city]!.founded;
  const period = past.slice(-13).filter(f => f.turn >= start);
  let local = 0, imported = 0, exported = 0;
  const sellers = new Map<string, number>(), buyers = new Map<string, number>();
  const received = new Map<string, number>(), sent = new Map<string, number>();
  for (let i = 1; i < period.length; i++) {
    local += period[i]!.markets[city]![good].produced;
    for (const lot of period[i-1]!.cargo) {
      if (lot.good !== good) continue;
      if (lot.to === city) {
        sellers.set(lot.from, (sellers.get(lot.from) ?? 0) + lot.quantity);
        received.set(lot.from,period[i-1]!.turn);
        imported += lot.quantity;
      }
      if (lot.from === city) {
        buyers.set(lot.to, (buyers.get(lot.to) ?? 0) + lot.quantity);
        sent.set(lot.to,period[i-1]!.turn);
        exported += lot.quantity;
      }
    }
  }
  return { local, imported, exported, sellers, buyers, received, sent, turns: period.length - 1 };
}

export function industryBook(root: HTMLElement, past: Frame[], city: string, names: Record<string,string>,
  items: Record<Good,string>, ru: boolean, link: string, initial?: Good) {
  const t = (en: string, russian: string) => ru ? russian : en;
  const fmt = (n: number, precision = 1) => ru ? n.toFixed(precision).replace(".",",") : n.toFixed(precision);
  const sign = (n: number) => (n > 0 ? "+" : "") + fmt(n,2);
  const percent = (n: number) => fmt(n*100,0) + "%";
  const label = trades(ru);
  const now = past.at(-1)!;
  const { plants, specialty, project } = now.industry![city]!;
  const workforce = goods.reduce((n,g) => n + plants[g].workers, 0);
  const workers = t("Workers","Работники");
  const utilization = t("Utilisation","Загрузка");
  const eventNames = ru ? {
    expanded:"Расширение оплачено", building:"Начало расширения", contracted:"Сокращение мощностей",
    closed:"Остановка", reopened:"Возобновление работы", cancelled:"Заказ отменён",
  } : {
    expanded:"Expansion paid", building:"Work ordered", contracted:"Capacity cut",
    closed:"Suspended", reopened:"Restarted", cancelled:"Order withdrawn",
  };
  const time = t("Turn","Ход");
  const badge = (g: Good) => `<i class="insignia">${icon(g)}</i>`;
  const reason = (why: "surplus" | "demand") => why === "demand" ?
    t("Local shortfall","Нехватка местной продукции") : t("Operating surplus","Избыток выручки");
  function construction() {
    if (!project) return "";
    const { delay, good, start } = project;
    const cost = t("Timber 0.5 · Stone 0.25 · Tools 0.125","Лес 0,5 · Камень 0,25 · Инструменты 0,125");
    const status = delay ? t("Waiting for " + (delay === "cash" ? "funds" : items[delay].toLowerCase()),
      "Не хватает " + ({ cash:"денег", wood:"древесины", stone:"камня", tools:"инструментов" })[delay]) :
      reason(project.reason) + " · " + (now.turn-start) + "/" + constructionTime;
    return `<button id="works-order" data-select="${good}">${icon("tools")}<span>
      <b>${t("Expansion","Расширение")} · ${label[good]}</b>
      <strong>${status}</strong><small>${cost}</small></span>${icon("arrow")}</button>`;
  }
  root.innerHTML = `<section class="district">
    <div class="leader">${badge(specialty)}<div>
      <small>${t("Leading industry","Специализация")}</small><h3>${label[specialty]}</h3></div>
      <button id="industry-map" data-jump="${now.turn}" data-focus="${city}" data-layer="industry"
        data-commodity="${specialty}">${icon("layers")}${t("Map","Карта")}</button></div>
    <div class="roll"><strong>${t("Workshops","Предприятия")}</strong><span>${workers}</span><span>${utilization}</span></div>
    <nav class="plants">${goods.map(g => {
      const p = plants[g];
      return `<button data-plant="${g}" class="${p.active ? "" : "dormant"}" title="${label[g]}">
        ${icon(g)}<span>${label[g]}</span><b>${fmt(p.workers)}</b>
        <em>${p.event === "closed" || p.active ? percent(p.utilized) : t("Idle","Простой")}</em>
        <i style="width:${percent(p.utilized)}"></i></button>`;
    }).join("")}</nav>
    <div class="payroll">${icon("people")} ${t("Total labour","Всего занято")} <b>${fmt(workforce)}</b></div>
    <small class="method">${t("Full-time equivalents. Specialisation follows relative output per resident and exports.",
      "Занятость в полных ставках. Специализация зависит от выпуска на жителя относительно соседей и от экспорта.")}</small>
    ${construction()}</section><section id="plant-view"></section>`;
  const holder = root.querySelector<HTMLElement>("#plant-view")!;
  const buttons = root.querySelectorAll<HTMLButtonElement>("[data-plant]");
  const partner = (flows: Map<string,number>, dates: Map<string,number>, g: Good) =>
    [...flows].sort((a,b) => b[1]-a[1]).map(([id,q]) =>
      `<button data-jump="${dates.get(id)}" data-focus="${id}" data-layer="trade" data-commodity="${g}"
        title="${t("Last dispatch · Turn ","Последняя отправка · Ход ")}${dates.get(id)}">${names[id]} <b>${fmt(q)}</b></button>`).join("") || "—";
  function supply(g: Good) {
    const trade = deliveries(past, city, g);
    if (!trade.turns) return `<small>${t("Deliveries appear after the first trading interval.","Поставки появятся после первого торгового хода.")}</small>`;
    const sources = Object.keys(inputs[g]) as Good[];
    const inputRows = (sources.length ? sources : [g]).map(raw => {
      const { local, imported, sellers, received } = deliveries(past, city, raw);
      const share = local+imported ? percent(imported/(local+imported)) : "—";
      return `<div class="flows"><span>${icon(raw)}${items[raw]}</span>
        <strong>${share}</strong><div>${partner(sellers,received,raw)}</div></div>`;
    }).join("");
    return `<div class="connections"><h3>${t("Trade","Торговля")} <small>${t("Last","За")} ${trade.turns} ${t(trade.turns === 1 ? "turn" : "turns","ход.")}</small></h3>
      <div class="flows subtitle"><span>${t("Supply","Снабжение")}</span><span>${t("Import","Импорт")}</span><span>${t("Delivered by","Поставщики")}</span></div>
      ${inputRows}
      <div class="flows"><span>${icon("arrow")}${t("Exports","Экспорт")}</span>
        <strong>${fmt(trade.exported)}</strong><div>${partner(trade.buyers,trade.sent,g)}</div></div>
      <small>${t("Import share of output + deliveries. Select a partner to see the last dispatch.",
        "Доля импорта в выпуске и поставках. Нажмите на город, чтобы увидеть последнюю отправку.")}</small></div>`;
  }
  function journal(g: Good) {
    const events = past.slice().reverse().flatMap(f => {
      const d = f.industry?.[city], p = d?.plants[g], event = p?.event;
      if (!p || !event) return [];
      const detail = event === "expanded" ? fmt(p.investment,2) + t(" d"," пенс.") :
        event === "building" ? reason(d!.project!.reason) :
        event === "cancelled" ? t("24 turns on hold","24 хода ожидания") :
        event === "reopened" ? t("Shortage","Дефицит") : t("Losses and unsold stock","Убытки и затоваривание");
      return [`<button data-jump="${f.turn}" data-focus="${city}" data-layer="industry" data-commodity="${g}">
        <time>${time} ${f.turn}</time><span>${eventNames[event]} · ${detail}</span>${icon("arrow")}</button>`];
    }).slice(0,3).join("");
    return events ? `<div class="decisions">${events}</div>` : "";
  }
  function inspect(g: Good) {
    buttons.forEach(b => b.setAttribute("aria-pressed", String(g === b.dataset.plant)));
    const p = plants[g], m = now.markets[city]![g];
    const current = past.slice(-48).filter(f => f.turn >= now.settlements[city]!.founded);
    const chart = (name: string, value: string, read: (f: Frame) => number) =>
      `<div><span>${name}</span><b>${value}</b>${trend(current.map(read),false).svg}</div>`;
    const limits = { inputs:t("Short of inputs","Не хватает сырья"), labour:t("Short of labour","Не хватает рабочих"),
      deposit:t("Limited by deposits","Истощение залежей") };
    const status = p.event ? eventNames[p.event] : !p.active ? t("Suspended","Приостановлено") : p.limit ? limits[p.limit] :
      m.produced > 0 ? t("Operating","В работе") : t("No output","Нет выпуска");
    const cost = (title: string, n: number) => `<div>${title}<b>${fmt(n,2)}</b></div>`;
    holder.innerHTML = `<div class="plant-heading">${workshop(g)}
      <div><small>${items[g]} · ${time} ${now.turn}</small><h3>${label[g]}</h3>
        <strong class="${p.active ? "" : "idle"}">${status}</strong></div>
      ${now.turn <= 1200 ? `<a id="plant-link" href="${link}&amp;plant=${g}" target="_blank" rel="noopener">${t("Link","Ссылка")} ${icon("external")}</a>` : ""}</div>
      <div class="industrial-charts" title="${time} ${current[0]!.turn}–${now.turn}">
        ${chart(t("Output","Выпуск"),fmt(m.produced),f => f.markets[city]![g].produced)}
        ${chart(workers,fmt(p.workers),f => f.industry![city]!.plants[g].workers)}
        ${chart(utilization,percent(p.utilized),f => f.industry![city]!.plants[g].utilized)}
        ${chart(t("Capital","Капитал"),fmt(p.capital,2),f => f.industry![city]!.plants[g].capital)}
      </div>
      <div class="cashflow">
        <h3>${t("Operating balance","Операционный итог")} <small>${t("pence","пенсы")}</small>
          <strong class="${net(p) < 0 ? "idle" : ""}">${sign(net(p))}</strong></h3>
        <div>${cost(t("Sales","Выручка"),p.revenue)}${cost(t("Inputs","Закупки"),p.purchases)}
          ${cost(t("Wages","Зарплаты"),p.wages)}${cost(t("Investment","Вложения"),p.investment)}</div>
        <small>${t("Sales less purchases and wages this turn. Investment is separate.",
          "Выручка за ход за вычетом закупок и зарплат. Вложения учтены отдельно.")}</small>
      </div>${supply(g)}${journal(g)}`;
  }
  root.querySelectorAll<HTMLButtonElement>("[data-plant],[data-select]").forEach(b => {
    b.onclick = () => inspect((b.dataset.plant ?? b.dataset.select) as Good);
  });
  inspect(initial ?? specialty);
}
