import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

const html = readFileSync(new URL("../../docs/research.html", import.meta.url), "utf8");
const showcase = readFileSync(new URL("../../docs/showcase.js", import.meta.url), "utf8");
const m4 = readFileSync(new URL("../../docs/m4.js", import.meta.url), "utf8");
const fields = ["outputProduced", "grossWagesPaid", "capitalBuilt", "householdPurchaseQuantity"] as const;

function fixture() {
  const saved = JSON.parse(readFileSync(new URL("../../docs/m4-preview.json", import.meta.url), "utf8"));
  return {
    ...saved,
    scenario: { ...saved.scenario, ticksExecuted: 0 },
    samples: [],
    totals: { outputProduced: 0, grossWagesPaid: 0, capitalBuilt: 0, householdPurchaseQuantity: 0 },
  };
}

async function render(payload: ReturnType<typeof fixture>) {
  const dom = new JSDOM(html, { url: "https://example.test/", runScripts: "outside-only" });
  try {
    const { window } = dom;
    const select = window.document.getElementById("showcase-milestone") as HTMLSelectElement;
    select.value = "m4";
    Object.defineProperty(window, "fetch", { value: async () => ({
      ok: true, text: async () => JSON.stringify(payload),
    }) });
    window.eval(showcase);
    window.eval(m4);
    await setImmediate();
    return dom;
  } catch (error) {
    dom.window.close();
    throw error;
  }
}

describe("M4 zero-tick realized-flow provenance", () => {
  it.each(fields)("rejects a positive %s total even below the summation tolerance", async field => {
    const payload = fixture();
    payload.totals[field] = 1e-12;
    const dom = await render(payload);
    try {
      const doc = dom.window.document;
      expect(doc.getElementById("m4-preview-body")?.textContent).toContain("M4 preview error");
      expect(doc.getElementById("m4-preview-body")?.textContent).toContain(field);
      expect(doc.getElementById("spotlight-readout")?.textContent).toContain("could not be displayed");
      expect((doc.getElementById("spotlight-play") as HTMLButtonElement).disabled).toBe(true);
    } finally { dom.window.close(); }
  });

  it("distinguishes a valid empty zero-flow run from an error", async () => {
    const dom = await render(fixture());
    try {
      const doc = dom.window.document;
      expect(doc.getElementById("m4-preview-body")?.textContent).toContain("M4 preview empty");
      expect(doc.getElementById("spotlight-readout")?.textContent).toContain("no observed ticks");
    } finally { dom.window.close(); }
  });

  it("retains positive-length sparse runs without inventing sampled flows", async () => {
    const payload = fixture();
    payload.scenario.ticksExecuted = 3;
    for (const field of fields) payload.totals[field] = 2;
    const dom = await render(payload);
    try {
      const doc = dom.window.document;
      expect(doc.getElementById("m4-preview-body")?.textContent).toContain("M4 preview empty");
      expect(doc.getElementById("spotlight-readout")?.textContent).toContain("no observed ticks");
    } finally { dom.window.close(); }
  });
});
