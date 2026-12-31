import type { Frame } from "./model";
import type { SupplyShockComparison } from "./shockComparison";
import type { WorkerResponse } from "./workerProtocol";

// Observations travel with the exact control frame, including when a reply
// is deferred during pause. Weak keys do not retain evicted history frames.
export function createShockHistory() {
  const observations = new WeakMap<Frame, SupplyShockComparison>();
  return {
    record(reply: WorkerResponse): Frame {
      if (!("comparison" in reply)) return reply;
      if (reply.frame.turn !== reply.comparison.turn) throw new RangeError("Mismatched shock reply");
      observations.set(reply.frame, reply.comparison);
      return reply.frame;
    },
    observation: (frame: Frame) => observations.get(frame),
  };
}

export function shockReadout(row: SupplyShockComparison, ru: boolean,
  fmt: (n: number, precision?: number) => string, townName: (id: string) => string) {
  const t = (en: string, russian: string) => ru ? russian : en;
  const phase = row.phase === "before" ? t("Before disruption", "До шока") :
    row.phase === "shock" ? t("Disruption active", "Шок действует") :
    t("Disruption ended; recovery not assumed", "Шок завершён; восстановление не гарантировано");
  const values = (v: SupplyShockComparison["control"]) => [
    v.price === null ? "—" : fmt(v.price, 2),
    fmt(v.produced), fmt(v.imported), fmt(v.exported),
    v.partners.map(townName).join(", ") || "—",
    String(v.population), (v.netMigration > 0 ? "+" : "") + v.netMigration,
  ];
  const labels = [
    t("Price per unit", "Цена за единицу"), t("Output", "Выпуск"),
    t("Inbound in transit", "Входящие в пути"), t("Outbound in transit", "Исходящие в пути"),
    t("Shipment partners", "Партнёры по поставкам"),
    t("Residents", "Жители"), t("Net migration", "Сальдо миграции"),
  ];
  const normal = values(row.control), disturbed = values(row.experiment);
  return { phase, columns: [t("Control", "Контроль"), t("Shock", "Шок")],
    rows: labels.map((label, i) => [label, normal[i]!, disturbed[i]!] as const) };
}
