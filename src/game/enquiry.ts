import { goods, type Frame, type Good, type Settlement } from "./model";
import type { Town } from "./geography";

export interface Finding {
  turn: number;
  title: string;
  detail: string;
  kind: "people" | "supply" | "works" | "trade";
  good?: Good;
  partner?: string;
}

const pct = (x: number) => Math.round(100 * x) + "%";
const building = (s: Settlement) => Math.min(s.coverage.stone, s.coverage.tools);
const material = (s: Settlement) => s.coverage.stone < s.coverage.tools ? "stone" : "tools";

// Only inspect frames through the selected turn. The windows and cutoffs
// select noteworthy changes for the reader. They never drive the simulation.
export function investigate(frames: readonly Frame[], town: Town,
  names: Record<string, string>, ru: boolean): Finding[] {
  const findings: Finding[] = [];
  const { id } = town;
  const t = (en: string, russian: string) => ru ? russian : en;
  const label = ru ?
    { food:"Еда", grain:"Зерно", wood:"Лес", stone:"Камень", iron:"Железо", copper:"Медь", tools:"Инструменты", cloth:"Ткань" } :
    { food:"Food", grain:"Grain", wood:"Timber", stone:"Stone", iron:"Iron", copper:"Copper", tools:"Tools", cloth:"Cloth" };
  const num = (x: number) => ru ? x.toFixed(2).replace(".", ",") : x.toFixed(2);
  const wellbeing = t("Prosperity", "Достаток");
  const works = t("Infrastructure", "Инфраструктура");
  const local = (f: Frame) => f.settlements[id]!;
  let live = 0, lastPrice = -Infinity, lastShortage = -Infinity;

  frames.forEach((frame, i) => {
    const { turn } = frame;
    const s = local(frame);
    const previous = frames[i-1]?.turn === turn-1 ? frames[i-1] : undefined;
    const before = previous && local(previous);
    const note = (kind: Finding["kind"], title: string, detail: string, refs: Pick<Finding, "good" | "partner"> = {}) =>
      findings.push({ turn, kind, title, detail, ...refs });

    for (const { from, to, kind, people, reason, decision } of frame.events) {
      if (from !== id && to !== id) continue;
      const partner = from === id ? to : from;
      const route = `${names[from]} → ${names[to]} · ${people} ${t("people","чел.")}`;
      if (kind === "road" || kind === "disuse") {
        const open = kind === "road";
        const detail = open ? reason === "land"
          ? t("The road connects the new settlement to its founders.", "Дорога связала поселение с родным городом.")
          : t("Builders connected markets with different prices.", "Цены на рынках различались. Строители проложили дорогу.")
          : reason === "upkeep"
            ? t("One end of the road is now uninhabited.", "На одном конце пути больше никто не живёт.")
            : t("Traffic stopped and upkeep fell short.", "Грузы перестали ходить. Дороге не хватало ухода.");
        const title = open ? t("Road opened", "Открыта дорога") : t("Road closed", "Закрыта дорога");
        note("trade", title + " · " + names[partner], detail, { partner });
      } else if (kind === "growth" || kind === "decline") {
        const rising = kind === "growth";
        const title = rising ? t("Infrastructure expanded", "Развитие инфраструктуры") : t("Infrastructure declined", "Износ инфраструктуры");
        const measured = s.state === "active" ? s : before;
        const detail = measured ? `${works} ${pct(measured.works)} · ${label.stone} ${pct(measured.coverage.stone)} · ${label.tools} ${pct(measured.coverage.tools)}`
          : t("A change of at least 20 percentage points in infrastructure.", "Инфраструктура изменилась минимум на 20 п. п.");
        note("works", title, s.state !== "active" && before ? t("Previous turn · ", "Прошлый ход · ") + detail : detail);
      } else if (kind === "founding" || kind === "return") {
        const founded = kind === "founding";
        note("people", names[to] + (founded ? t(" founded"," · основание") : t(" resettled"," · возвращение")),
          route + (founded ? t(". Settlers took a share of workshop capital.", " Переселенцы взяли часть капитала мастерских.")
            : t(". The old workshops reopened.", " Старые мастерские снова открылись.")), { partner });
      } else if (kind === "abandonment") {
        let detail = route;
        if (decision && decision.trigger !== "prospects") {
          detail += ` · ${t("Turn","Ход")} ${decision.turn} · `;
          detail += decision.trigger === "population"
            ? t(`Only ${decision.population} residents remained (minimum 12).`, `Осталось ${decision.population} чел. при минимуме 12.`)
            : t(`Distress ${num(decision.distress)} (threshold 9) · Infrastructure ${pct(decision.works)}.`,
              `Упадок ${num(decision.distress)} (порог 9) · Инфраструктура ${pct(decision.works)}.`);
          if (decision.turn < turn) detail += t(" Residents waited for the last deliveries.", " Жители дождались последних поставок.");
        }
        note("people", t("Last residents left", "Уехали последние жители") + " · " + names[from], detail, { partner });
      } else {
        const a = frame.settlements[from]!, b = frame.settlements[to]!;
        const detail = decision?.trigger === "prospects"
          ? `${t("Prospects","Привлекательность")} +${num(decision.gap)} · ${wellbeing} ${pct(decision.fromProsperity)} → ${pct(decision.toProsperity)} · ` +
            `${works} ${pct(a.works)} → ${pct(b.works)}. ${t("The score also reflects crowding.","Оценка учитывает и плотность населения.")}`
          : t("The move reflects prosperity, infrastructure and crowding.",
            "При переезде важны достаток, инфраструктура и плотность населения.");
        note("people", route, detail, { partner });
      }
    }

    // Founding follows the market phase. Zero coverage on that turn is not
    // a shortage, and a return must never be compared to the last occupation.
    if (!previous || s.founded === turn || s.state !== "active") {
      live = 0;
      lastPrice = lastShortage = -Infinity;
    }
    if (s.state !== "active" || s.founded === turn) return;
    live++;
    const market = frame.markets[id]!;

    if (live >= 4 && turn - lastShortage >= 6) {
      const recent = frames.slice(i-2, i+1).map(local);
      const start = local(frames[i-3]!);
      const low = (read: (city: Settlement) => number) =>
        read(start) >= .65 && recent.every(city => read(city) < .65);
      const food = low(city => city.coverage.food);
      const repairs = low(building);
      if (food || repairs || low(city => city.coverage.cloth)) {
        const good = food ? "food" : repairs ? material(s) : "cloth";
        const construction = !food && repairs;
        const title = construction ? t("Building supplies ran short", "Стройке не хватает материалов")
          : food ? t("Food shortage", "Нехватка еды") : t("Cloth shortage", "Нехватка ткани");
        const detail = construction ?
          `${label.stone} ${pct(s.coverage.stone)} · ${label.tools} ${pct(s.coverage.tools)} · ${t("Work completed","Выполнено работ")} ${pct(building(s))}.` :
          `${label[good]} ${pct(s.coverage[good])} · ${t("Weight in living standards","Вес в оценке уровня жизни")} ${food ? 52 : 24}% · ${wellbeing} ${pct(start.prosperity)} → ${pct(s.prosperity)}.`;
        note(construction ? "works" : "supply", title + t(" · 3 turns"," · 3 хода"), detail, { good });
        lastShortage = turn;
      }
    }

    if (live >= 7 && turn - lastPrice >= 18) {
      const old = frames[i-6]!.markets[id]!;
      const ratio = (g: Good) => market[g].price / old[g].price;
      const good = goods.filter(g => old[g].price > 0 && market[g].demand > market[g].supply && ratio(g) >= 1.5)
        .sort((a,b) => ratio(b) - ratio(a))[0];
      if (good) {
        const m = market[good];
        note("trade", `${label[good]} · +${pct(ratio(good) - 1)} ${t("in 6 turns","за 6 ходов")}`,
          `${t("Price","Цена")} ${num(old[good].price)} → ${num(m.price)} · ${t("Demand","Спрос")} ${num(m.demand)} · ${t("Supply","Предложение")} ${num(m.supply)}`, { good });
        lastPrice = turn;
      }
    }

    // Cargo observed at close is still in transit. In this scenario it
    // arrives next turn. Count inflows only, never the existing stockpile.
    if (live >= 13 && turn % 12 === 0) {
      function share(g: Good, end: number) {
        let imports = 0, output = 0;
        for (let j = end-5; j <= end; j++) {
          imports += frames[j-1]!.markets[id]![g].imported;
          output += frames[j]!.markets[id]![g].produced;
        }
        return imports + output > 0 ? imports / (imports + output) : undefined;
      }
      const change = goods.flatMap(good => {
        const a = share(good, i-6), b = share(good, i);
        return a !== undefined && b !== undefined && (a > .5) !== (b > .5) && Math.abs(a-b) >= .4
          ? [{ good, a, b, delta: Math.abs(a-b) }] : [];
      }).sort((a,b) => b.delta - a.delta)[0];
      if (change) {
        const { good, a, b } = change;
        const sources = new Map<string, number>();
        for (const f of frames.slice(i-6, i)) for (const lot of f.cargo) {
          if (lot.to === id && lot.good === good) sources.set(lot.from, (sources.get(lot.from) ?? 0) + lot.quantity);
        }
        const partner = [...sources].sort((a,b) => b[1] - a[1])[0]?.[0];
        const supply = t("Imports in new supply over two 6-turn periods", "Доля ввоза в поступлениях за два периода по 6 ходов");
        const source = partner ? t(" · Top supplier ", " · Главный поставщик ") + names[partner] : "";
        note("trade", label[good] + " · " + (b > a ? t("imports took the lead","преобладает ввоз")
          : t("local output took the lead","выросла доля местного выпуска")),
          `${supply} · ${pct(a)} → ${pct(b)}${source}`, partner ? { good, partner } : { good });
      }
    }

    if (i === frames.length-1 && turn - (findings.at(-1)?.turn ?? -Infinity) >= 6) {
      const good = material(s);
      note("supply", `${wellbeing} · ${pct(s.prosperity)}`, t(
        `Needs met · food ${pct(s.coverage.food)}, cloth ${pct(s.coverage.cloth)}, building ${pct(building(s))}. Food carries the most weight.`,
        `Обеспечение · еда ${pct(s.coverage.food)}, ткань ${pct(s.coverage.cloth)}, стройка ${pct(building(s))}. Еда сильнее всего влияет на достаток.`),
      { good: building(s) < s.coverage.food ? good : "food" });
    }
  });
  return findings.sort((a,b) => b.turn - a.turn);
}
