import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

const html = readFileSync(new URL("../../docs/research.html", import.meta.url), "utf8");
const showcase = readFileSync(new URL("../../docs/showcase.js", import.meta.url), "utf8");
const saved = () => JSON.parse(readFileSync(new URL("../../docs/m3-preview.json", import.meta.url), "utf8"));

function fixture() {
  const artifact = saved();
  return {
    ...artifact,
    scenario: { ...artifact.scenario, ticksExecuted: 0 },
    ticks: [] as ReturnType<typeof saved>["ticks"],
    totals: {
      clearedQuantity: 0, sellerNetReceipt: 0, buyerGrossCost: 0,
      consumptionTaxCollected: 0, allocationCount: 0,
    },
    settlementIdentity: {
      buyerGrossCost: 0, sellerNetReceiptPlusTax: 0, residual: 0, moneyEpsilon: 1e-9,
    },
  };
}

async function render(payload: ReturnType<typeof fixture>) {
  const dom = new JSDOM(html, { url: "https://example.test/", runScripts: "outside-only" });
  try {
    const { window } = dom;
    const script = Array.from(window.document.scripts).find(
      script => script.textContent?.includes("function settlementVisual(preview, tick)"),
    );
    if (!script?.textContent) throw new Error("M3 detail script not found");
    const select = window.document.getElementById("showcase-milestone") as HTMLSelectElement;
    select.value = "m3";
    expect(select.value).toBe("m3");
    Object.defineProperty(window, "fetch", { value: async () => ({
      ok: true, text: async () => JSON.stringify(payload),
    }) });
    window.eval(showcase);
    // The real detail script hands the raw recording to the showcase first;
    // each validator must reject it independently before rendering its view.
    window.eval(script.textContent);
    await setImmediate();
    return dom;
  } catch (error) {
    dom.window.close();
    throw error;
  }
}

type Mutation = (payload: ReturnType<typeof fixture>) => void;
const invalidCases: [string, Mutation][] = [
  ["quantity", p => { p.totals.clearedQuantity = 1e-12; }],
  ["seller receipt", p => { p.totals.sellerNetReceipt = 1e-12; }],
  ["buyer debit", p => { p.totals.buyerGrossCost = 1e-12; }],
  ["tax", p => { p.totals.consumptionTaxCollected = 1e-12; }],
  ["balanced flows and receipt", p => {
    p.totals.buyerGrossCost = p.totals.sellerNetReceipt = 1e-12;
    p.settlementIdentity.buyerGrossCost = p.settlementIdentity.sellerNetReceiptPlusTax = 1e-12;
  }],
  ["receipt debit", p => { p.settlementIdentity.buyerGrossCost = 1e-12; }],
  ["receipt credit", p => { p.settlementIdentity.sellerNetReceiptPlusTax = 1e-12; }],
  ["positive residual", p => { p.settlementIdentity.residual = 1e-12; }],
  ["negative residual", p => { p.settlementIdentity.residual = -1e-12; }],
];

describe("M3 exact zero-tick realized-flow provenance", () => {
  it.each(invalidCases)("rejects sub-tolerance %s in both views", async (_name, mutate) => {
    const payload = fixture();
    mutate(payload);
    const dom = await render(payload);
    try {
      const doc = dom.window.document;
      const body = doc.getElementById("m3-preview-body");
      expect(body?.textContent).toContain("M3 local market could not be read");
      expect(body?.querySelector("svg, table")).toBeNull();
      expect(doc.getElementById("spotlight-readout")?.textContent).toContain("could not be displayed");
      expect((doc.getElementById("spotlight-play") as HTMLButtonElement).disabled).toBe(true);
    } finally { dom.window.close(); }
  });

  it("rejects a zero-tick run with an observation and balanced sub-tolerance flows", async () => {
    const payload = fixture();
    const [observation] = saved().ticks;
    expect(observation?.tick).toBe(1);
    payload.ticks.push({
      ...observation, clearedQuantity: 0, sellerNetReceipt: 0, buyerGrossCost: 0,
      consumptionTaxCollected: 0, allocationCount: 0,
    });
    payload.totals.buyerGrossCost = payload.totals.sellerNetReceipt = 1e-12;
    payload.settlementIdentity.buyerGrossCost = payload.settlementIdentity.sellerNetReceiptPlusTax = 1e-12;
    const dom = await render(payload);
    try {
      const doc = dom.window.document;
      const body = doc.getElementById("m3-preview-body");
      expect(body?.textContent).toContain("M3 local market could not be read");
      expect(body?.textContent).toContain("M3 zero-tick run carries observations");
      expect(body?.querySelector("svg, table")).toBeNull();
      expect(doc.getElementById("spotlight-readout")?.textContent).toContain("could not be displayed");
      expect((doc.getElementById("spotlight-play") as HTMLButtonElement).disabled).toBe(true);
    } finally { dom.window.close(); }
  });

  it.each([0, 3])("retains a valid empty observation set with %i executed ticks", async ticksExecuted => {
    const payload = fixture();
    payload.scenario.ticksExecuted = ticksExecuted;
    if (ticksExecuted > 0) payload.totals.clearedQuantity = 2;
    const dom = await render(payload);
    try {
      const doc = dom.window.document;
      expect(doc.getElementById("m3-preview-body")?.textContent).toContain("No ticks in this M3 run");
      expect(doc.getElementById("spotlight-readout")?.textContent).toContain("no observed ticks");
    } finally { dom.window.close(); }
  });

  it("preserves complete positive-length history with summation noise", async () => {
    const payload = saved();
    expect(payload.ticks.length).toBe(payload.scenario.ticksExecuted);
    expect(payload.ticks.length).toBeGreaterThan(1);
    payload.totals.clearedQuantity += 1e-12;
    const dom = await render(payload);
    try {
      const doc = dom.window.document;
      expect(doc.querySelectorAll("#m3-charts svg")).toHaveLength(2);
      expect((doc.getElementById("spotlight-play") as HTMLButtonElement).disabled).toBe(false);
    } finally { dom.window.close(); }
  });
});
