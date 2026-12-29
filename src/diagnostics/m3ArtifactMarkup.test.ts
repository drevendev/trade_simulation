import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import type { M3Preview } from "./m3Preview";

const html = readFileSync(new URL("../../docs/research.html", import.meta.url), "utf8");

function artifact(): M3Preview {
  return JSON.parse(readFileSync(new URL("../../docs/m3-preview.json", import.meta.url), "utf8"));
}

async function renderDetail(payload: unknown) {
  // Execute the actual standalone detail script, without the showcase validator.
  const dom = new JSDOM(html, { url: "https://example.test/", runScripts: "outside-only" });
  try {
    const { window } = dom;
    const script = Array.from(window.document.scripts).find(
      script => script.textContent?.includes("function settlementVisual(preview, tick)"),
    );
    if (!script?.textContent) throw new Error("M3 detail script not found");
    Object.defineProperty(window, "fetch", { value: async () => ({
      ok: true,
      text: async () => JSON.stringify(payload),
    }) });
    window.eval(script.textContent);
    await setImmediate();
    return dom;
  } catch (error) {
    dom.window.close();
    throw error;
  }
}

describe("M3 standalone detail artifact markup boundary", () => {
  it.each(["ALP", 'A&B "<marker>"'])(
    "keeps currency label %s literal inside the settlement accessible name",
    async currencyCode => {
      const fixture = artifact();
      const dom = await renderDetail({ ...fixture, market: { ...fixture.market, currencyCode } });
      try {
        const split = dom.window.document.querySelector("#m3-settlement .split");
        expect(split).not.toBeNull();
        expect(split!.getAttribute("aria-label")).toContain(currencyCode + " paid by buyers");
        expect(split!.getAttributeNames().sort()).toEqual(["aria-label", "class", "role"]);
        expect(split!.querySelectorAll(":scope > i")).toHaveLength(2);
      } finally { dom.window.close(); }
    },
  );

  it.each([
    ["markup string", "<marker>"],
    ["zero", 0],
    ["fractional", 1.5],
    ["unsafe integer", Number.MAX_SAFE_INTEGER + 1],
    ["beyond the run", Number.MAX_SAFE_INTEGER],
    ["duplicate", 2],
    ["out of order", 1],
  ])("rejects a %s tick identity without rendering the detail", async (_name, invalid) => {
    const fixture = artifact();
    const second = fixture.ticks[1], third = fixture.ticks[2];
    if (!second || !third || second.tick !== 2 || third.tick !== 3) {
      throw new Error("M3 fixture must contain consecutive ticks 2 and 3");
    }
    const ticks = [{ ...second }, { ...third, tick: invalid }];
    const dom = await renderDetail({ ...fixture, ticks });
    try {
      const body = dom.window.document.getElementById("m3-preview-body")!;
      expect(body.textContent).toContain("invalid or unordered M3 tick");
      expect(body.querySelector("svg, table, marker")).toBeNull();
    } finally { dom.window.close(); }
  });

  it("keeps a valid sparse integer history renderable", async () => {
    const fixture = artifact();
    const first = fixture.ticks[0], last = fixture.ticks[fixture.ticks.length - 1];
    if (!first || !last || last.tick - first.tick < 2) {
      throw new Error("M3 fixture must span a genuinely sparse history");
    }
    const ticks = [first, last];
    const dom = await renderDetail({ ...fixture, ticks });
    try {
      const document = dom.window.document;
      expect(document.querySelector("#m3-tick-readout")?.textContent).toBe("tick " + last.tick);
      expect(Array.from(document.querySelectorAll("#m3-table tbody th"), n => n.textContent))
        .toEqual(ticks.map(tick => String(tick.tick)));
      expect(document.querySelectorAll("#m3-charts svg")).toHaveLength(2);
    } finally { dom.window.close(); }
  });
});
