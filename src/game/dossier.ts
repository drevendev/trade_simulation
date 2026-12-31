import type { Town } from "./geography";
import { type Frame, type Good, natural } from "./model";
import { control, icon } from "./art";
import { industryBook } from "./industryView";
import { heraldry, skyline } from "./illuminations";
import { investigate } from "./enquiry";
import { measures, reading, trend, type Measure } from "./trends";

export function openDossier(dialog: HTMLDialogElement, past: Frame[], town: Town, seed: number,
  founded: number, names: Record<string,string>, items: Record<Good,string>, ru: boolean, plant?: Good) {
  const t = (en: string, russian: string) => ru ? russian : en;
  const fmt = (n: number, digits = 1) => ru ? n.toFixed(digits).replace(".", ",") : n.toFixed(digits);
  const label = t("Turn", "Ход");
  const date = (turn: number) => t("Year ", "Год ") + Math.ceil(turn / 48) + " · " + label + " " + turn;
  const { id } = town;
  const now = past.at(-1)!;
  const district = now.industry?.[id];
  const permalink = (turn: number) => "?" + new URLSearchParams({
    seed:String(seed), town:id, turn:String(turn), lang:ru ? "ru" : "en", ...(now.industry ? {industry:"1"} : {}),
  });
  const link = (turn: number, title: string) => turn > 0 && turn <= 1200
    ? `<a href="${permalink(turn)}" target="_blank" rel="noopener">${title}</a>` : title;
  const s = now.settlements[id]!;
  const active = s.state === "active";
  const history = past.filter(f => f.settlements[id]!.state !== "wild");
  const first = history[0]!.turn;
  const records = history.map(f => f.settlements[id]!);
  const findings = investigate(history,town,names,ru);
  const started = founded ? t("Founded","Основание") + " · " + date(founded) :
    t("Settled before the first census","Существует с начала летописи");
  const returned = s.founded > founded ? t("Resettled","Повторное заселение") + " · " + date(s.founded) : "";
  const camp = s.population < 28 || (s.founded > 0 && now.turn - s.founded < 18);
  const labels = ru ? {population:"Население", prosperity:"Достаток", works:"Инфраструктура", cash:"Сбережения"} :
    {population:"Population", prosperity:"Prosperity", works:"Infrastructure", cash:"Savings per head"};
  const value = (m: Measure, n: number | undefined) => n === undefined || !Number.isFinite(n) ? "—" :
    m === "population" ? String(n) : m === "cash" ? fmt(n, 2) : fmt(n)+"%";
  const categories = ru ? {all:"Все", people:"Люди", supply:"Снабжение", works:"Стройки", trade:"Торговля"} :
    {all:"All", people:"People", supply:"Supply", works:"Works", trade:"Trade"};
  const kinds = {people:"people", supply:"food", works:"tools", trade:"arrow"} as const;
  const layers = {people:"migration", supply:"prices", works:"infrastructure", trade:"trade"};
  const entries = findings.map(f => `<button data-jump="${f.turn}" data-kind="${f.kind}" data-focus="${id}"
    data-layer="${f.kind === "trade" && !f.good ? "infrastructure" : layers[f.kind]}" ${f.good ? `data-commodity="${f.good}"` : ""}>
    <time>${label}<b>${f.turn}</b></time><i>${icon(f.good ?? kinds[f.kind])}</i>
    <span><b>${f.title}</b><small>${f.detail}</small></span>${icon("arrow")}</button>`).join("");
  const signature = [...natural].sort((a,b) => town.resources[b] - town.resources[a]).slice(0,3);
  const annual = records.slice(-48);
  const delta = (n: number) => n > 0 ? "+" + n : n;
  const growth = annual.reduce((n, a) => n + a.growth, 0);
  const moves = annual.reduce((n, a) => n + a.netMigration, 0);
  const advantages = !active ? t("Workshops are dormant. Settlers can reopen them.","Мастерские законсервированы. Переселенцы могут запустить их снова.") :
    s.works === 0 ? t("No infrastructure bonus. Stone and tools are needed to rebuild.",
      "Бонусов от инфраструктуры пока нет. Для строительства нужны камень и инструменты.") :
    `${t("Housing bonus","Вместимость жилья")} <b>+${fmt(.68*s.works*town.population)}</b><br>
      ${t("Seasonal capacity before limits","Мощность до ограничений")} <b>+${fmt(13*s.works)} ${t("pp","п. п.")}</b>`;

  const rows = measures.map(m => {
    const data = records.map(a => reading(a,m));
    return `<button data-series="${m}" aria-pressed="false">
      <span>${labels[m]}</span><b>${value(m,data.at(-1))}</b>${trend(data,true).svg}</button>`;
  }).join("");
  const needs = active && s.founded !== now.turn ? `<section class="needs">
    <h3>${t("Household needs","Потребности жителей")}</h3>
    ${(["food","cloth","stone","tools"] as const).map(g => `<div>${icon(g)}${items[g]}
      <meter min="0" max="1" value="${s.coverage[g]}"></meter><b>${fmt(100*s.coverage[g],0)}%</b></div>`).join("")}
    <p>${t("Construction completed","Выполнено работ")} <b>${fmt(100*Math.min(s.coverage.stone,s.coverage.tools))}%</b> ·
      ${t("limited by the scarcer of stone and tools.","темп задаёт более дефицитный материал.")}</p></section>` : "";

  dialog.innerHTML = `<div class="dossier">
    <div class="panorama">
      ${skyline(town,s,seed,camp,district?.specialty)}${heraldry(town,seed)}
      <div class="placard"><small>${active ? date(now.turn) : t("Abandoned","Покинуто")+" · "+date(now.turn)}</small>
        <h2 id="modal-title">${names[id]}</h2><span id="founded">${link(founded,started)}</span>${returned ? `<span>${link(s.founded,returned)}</span>` : ""}</div>
      ${control("close",t("Close","Закрыть"))}
    </div>
    ${district ? `<nav class="record-tabs">
      <button id="record-overview">${t("Overview","Обзор")}</button>
      <button id="record-industry">${icon(district.specialty)}${t("Industry","Промышленность")}</button>
    </nav><div id="industries" hidden></div>` : ""}
    <div class="book-pages">
      <section class="town-survey">
        <nav class="series-tabs" aria-label="${t("City indicators","Показатели города")}">${rows}</nav>
        <div class="trend-heading"><strong id="measure-name"></strong>
          <span>${label} <b id="inspect-turn"></b> · <output for="town-cursor" id="reading"></output></span></div>
        <div id="town-trend"></div>
        <div class="inspect-controls">
          <span>${first}</span><input id="town-cursor" type="range" min="${first}" max="${now.turn}" value="${now.turn}"
            aria-label="${t("Inspect a turn","Выбрать ход")}" ${first === now.turn ? "disabled" : ""}><span>${now.turn}</span>
          <button id="visit-turn" data-focus="${id}">${t("View on map","На карте")} ${icon("arrow")}</button>
        </div>
        <div id="turn-note"></div>
        <div class="census"><span>${t("Last","За")} ${annual.length} ${t(annual.length===1?"turn":"turns","ход.")}</span>
          <span>${t("Natural change","Прирост")} <b>${delta(growth)}</b></span>
          <span>${t("Migration","Миграция")} <b>${delta(moves)}</b></span></div>
        <div class="local-facts"><section><h3>${t("Local advantages","Преимущества")}</h3>
          <div class="endowments">${signature.map(g => `<span>${icon(g)}${items[g]} <b>${fmt(town.resources[g]*100,0)}%</b></span>`).join("")}</div>
          <small>${t("Relative resource abundance","Богатство природных ресурсов")}</small><p>${advantages}</p></section>${needs}</div>
      </section>
      <section class="inquiry">
        <h3>${t("What changed here?","Что изменилось?")}</h3>
        <nav aria-label="${t("Filter events","Фильтр событий")}">${Object.entries(categories).map(([k,name]) =>
          `<button data-filter="${k}" aria-pressed="${k==="all"}">${name}</button>`).join("")}</nav>
        <div id="findings">${entries}<p id="no-events" ${entries ? "hidden" : ""}>
          ${t("No events of this kind in the visible period.","За этот период таких событий нет.")}</p></div>
        <small>${t("Select an event to revisit it on the map.","Выберите событие, чтобы увидеть его на карте.")}
        ${now.turn <= 1200 ? link(now.turn,t("Link to this record","Ссылка на карточку")) : ""}</small>
      </section>
    </div>
  </div>`;

  const root = dialog.querySelector<HTMLElement>(".dossier")!;
  const byId = (id: string) => root.querySelector<HTMLElement>("#"+id)!;
  const cursor = byId("town-cursor") as HTMLInputElement;
  const plot = byId("town-trend");
  const visit = byId("visit-turn");
  const controls = root.querySelectorAll<HTMLButtonElement>("[data-series]");
  function explain(i: number, m: Measure) {
    const here = records[i]!;
    const turn = history[i]!.turn;
    const change = findings.find(f => f.turn === turn && f.kind === "people");
    if (m === "population" && change) return change.title + " · " + change.detail;
    if (here.state !== "active") return t("The settlement is deserted. Its market is closed.",
      "Поселение опустело. Рынок закрыт.");
    if (here.founded === turn) return t("The first market session will take place next turn.",
      "Первые торги пройдут на следующем ходу.");
    if (m === "population") return t("Natural change","Прирост") + " " + delta(here.growth) +
      " · " + t("Migration","Миграция") + " " + delta(here.netMigration) + " · " +
      t("Housing capacity","Вместимость жилья") + " " + fmt(town.population * (.79 + .68 * here.works),0);
    if (m === "cash") return t("Household savings per resident","Сбережения на человека") +
      " · " + fmt(here.cash * here.population,2) + " ÷ " + here.population;
    const { stone, tools, food, cloth } = here.coverage;
    const built = Math.min(stone,tools);
    if (m === "works") {
      const prior = records[i-1];
      return t("Work completed","Выполнено работ") + " " + fmt(100*built) + "%" +
        (prior ? " · " + t("Upkeep needed","Для поддержания") + " " + fmt(60+34*prior.works) + "%" : "") +
        (stone === tools ? "" : " · " + t("Limiting input","Ограничение") + " — " + items[stone<tools?"stone":"tools"].toLowerCase());
    }
    return t("Needs met","Обеспеченность") + " " + fmt(52*food + 24*cloth + 24*built) + "% · " +
      t("Food counts for 52%, cloth 24% and construction 24%.","Веса в расчёте — еда 52%, ткань 24%, стройка 24%.");
  }
  const events = root.querySelectorAll<HTMLButtonElement>("#findings button");
  function chart(m: Measure) {
    controls.forEach(b => b.setAttribute("aria-pressed", String(b.dataset.series === m)));
    const data = records.map(a => reading(a,m));
    const { svg, low, high, points } = trend(data,false);
    const axis = !Number.isFinite(high) ? "" : high === low ? `<span>${value(m,high)}</span>` :
      `<span>${value(m,high)}</span><span>${value(m,low)}</span>`;
    const dates = [...new Set(findings.filter(f => f.kind === "people").map(f => f.turn))];
    const ticks = dates.map(turn => `<span class="milestone" style="left:${(turn-first)*100/Math.max(1,now.turn-first)}%"></span>`);
    plot.innerHTML = `<div>${axis}</div><div class="plot-field">${ticks.join("")}${svg}<i></i></div>`;
    plot.dataset.measure = m;
    byId("measure-name").textContent = labels[m];
    const area = plot.querySelector<HTMLElement>(".plot-field")!;
    const marker = area.querySelector("i")!;
    function inspect(turn: number) {
      const i = turn-first;
      const point = points[i];
      marker.style.left = (history.length === 1 ? 50 : 100*i/(history.length-1)) + "%";
      marker.classList.toggle("absent",!point);
      marker.style.setProperty("--height", (point?.y ?? 0) + "%");
      byId("inspect-turn").textContent = String(turn);
      byId("reading").textContent = value(m,data[i]);
      byId("turn-note").textContent = explain(i,m);
      cursor.setAttribute("aria-valuetext", label+" "+cursor.value+" · "+value(m,data[cursor.valueAsNumber-first]));
      visit.dataset.jump = cursor.value;
      visit.dataset.layer = ({population:"population",prosperity:"prosperity",works:"infrastructure",cash:"prosperity"})[m];
      events.forEach(b => b.classList.toggle("at-cursor", Number(b.dataset.jump) === turn));
    }
    const restore = () => inspect(cursor.valueAsNumber);
    cursor.oninput = restore;
    events.forEach(b => {
      b.onpointerenter = e => { if (e.pointerType === "mouse") inspect(Number(b.dataset.jump)); };
      b.onfocus = () => inspect(Number(b.dataset.jump));
      b.onblur = b.onpointerleave = restore;
    });
    area.onclick = event => {
      const rect = area.getBoundingClientRect();
      cursor.valueAsNumber = first + Math.round((event.clientX - rect.left) / rect.width * (now.turn-first));
      restore();
    };
    restore();
  }
  controls.forEach(b => b.onclick = () => chart(b.dataset.series as Measure));
  chart("population");
  const filters = root.querySelectorAll<HTMLButtonElement>("[data-filter]");
  filters.forEach(button => button.onclick = () => {
    filters.forEach(b => b.setAttribute("aria-pressed", String(b === button)));
    const filter = button.dataset.filter;
    root.querySelectorAll<HTMLButtonElement>("[data-kind]").forEach(b =>
      b.hidden = filter !== "all" && b.dataset.kind !== filter);
    byId("no-events").hidden = !!root.querySelector("[data-kind]:not([hidden])");
    byId("findings").scrollTop = 0;
  });
  if (district) {
    const overview = byId("record-overview"), industry = byId("record-industry");
    const panel = byId("industries");
    const survey = root.querySelector<HTMLElement>(".book-pages")!;
    const show = (open: boolean) => {
      survey.hidden = open;
      panel.hidden = !open;
      overview.setAttribute("aria-pressed", String(!open));
      industry.setAttribute("aria-pressed", String(open));
      if (open && !panel.childElementCount) industryBook(panel, history, id, names, items, ru, permalink(now.turn), plant);
      (open ? panel : survey).scrollTop = 0;
    };
    overview.onclick = () => show(false);
    industry.onclick = () => show(true);
    show(!!plant);
  }
  dialog.showModal();
  dialog.scrollTop = 0;
}
