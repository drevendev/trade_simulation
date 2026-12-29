import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createReadStream, existsSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { fileURLToPath } from "node:url";
import * as path from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import type { M4Preview } from "./m4Preview";
import type { M3Preview } from "./m3Preview";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const docsDir = path.join(repoRoot, "docs");
const artifact = (): M4Preview => JSON.parse(readFileSync(path.join(docsDir, "m4-preview.json"), "utf8"));

let server: Server;
let browser: Browser;
let baseUrl: string;

beforeAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/m4-preview-empty.json") {
        const empty = { ...artifact(), samples: [] };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(empty));
        return;
      }
      if (url.pathname === "/m4-preview-malformed.json") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("{not-json");
        return;
      }
      if (url.pathname === "/m4-preview-wrong.json") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ milestone: "M4", requirement: "REQ-VISUALIZATION-009", samples: [{ tick: 0 }] }));
        return;
      }
      if (url.pathname === "/m4-preview-missing-ticks.json") {
        const preview = artifact();
        const malformed = { ...preview, scenario: { ...preview.scenario, ticksExecuted: undefined } };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(malformed));
        return;
      }
      if (url.pathname === "/m4-preview-missing-food-name.json") {
        const preview = artifact();
        const malformed = { ...preview, region: { ...preview.region, foodGoodName: undefined } };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(malformed));
        return;
      }
      const relative = url.pathname === "/" ? "research.html" : url.pathname.replace(/^\//, "");
      const filePath = path.join(docsDir, relative);
      if (!filePath.startsWith(docsDir) || !existsSync(filePath)) {
        res.writeHead(404); res.end(); return;
      }
      const type = filePath.endsWith(".json") ? "application/json"
        : filePath.endsWith(".js") ? "text/javascript"
          : filePath.endsWith(".css") ? "text/css"
            : filePath.endsWith(".svg") ? "image/svg+xml"
              : filePath.endsWith(".csv") ? "text/csv" : "text/html";
      res.writeHead(200, { "Content-Type": type });
      createReadStream(filePath).pipe(res);
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 3000;
      baseUrl = `http://127.0.0.1:${port}/research.html`;
      resolve();
    });
    server.on("error", reject);
  });
  browser = await chromium.launch({ args: ["--no-sandbox"] });
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await new Promise<void>((resolve, reject) => server?.close(error => error ? reject(error) : resolve()));
});

async function pageAt(query = "", width = 1280, openChapter = true): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  await page.goto(`${baseUrl}${query}`);
  await page.waitForFunction(() => !(document.getElementById("m4-preview-body")?.textContent ?? "").includes("Loading the M4 economy"));
  if (openChapter) await page.locator("#chapter-m4 > summary").click();
  return page;
}

describe("REQ-VISUALIZATION-009: M4 Pages render", () => {
  it("starts with the real M4 sample timeline while M0–M4 and legacy stay folded", async () => {
    const page = await pageAt("", 1280, false);
    try {
      expect(await page.locator("#showcase-player").isVisible()).toBe(true);
      expect(await page.locator("#spotlight-tick").isEnabled()).toBe(true);
      // The first observation should fit above the fold on a desktop.
      const metrics = await page.locator("#spotlight-metrics").boundingBox();
      expect(metrics!.y + metrics!.height).toBeLessThanOrEqual(page.viewportSize()!.height);
      // The first frame must show genuine production, not the zero-output ending.
      const firstSample = artifact().samples[0]!;
      expect(firstSample.outputProduced).toBeGreaterThan(0);
      expect(await page.locator("#spotlight-tick").inputValue()).toBe("0");
      expect(await page.locator("#spotlight-readout").innerText()).toContain(`tick ${firstSample.tick}`);
      expect(await page.locator('[data-spotlight="outputProduced"] dd').innerText()).toContain(
        firstSample.outputProduced.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      );
      expect(await page.locator("#m4-preview").isVisible()).toBe(false);
      expect(await page.locator("#m3-preview").isVisible()).toBe(false);
      for (const id of ["chapter-m0", "chapter-m1", "chapter-m2", "chapter-m3", "chapter-m4", "chapter-legacy"]) {
        expect(await page.locator(`#${id}`).evaluate(node => (node as HTMLDetailsElement).open), id).toBe(false);
      }
      await page.locator('[data-open-chapter="chapter-m4"]').click();
      expect(await page.locator("#m4-preview").isVisible()).toBe(true);
      expect(await page.locator("#m4-preview-body").isVisible()).toBe(true);
    } finally { await page.close(); }
  }, 60_000);

  it("shows measured M4 endpoints without leaking them into other or unavailable recordings", async () => {
    const page = await pageAt("", 1280, false);
    try {
      const preview = artifact();
      const first = preview.samples[0]!, last = preview.samples.at(-1)!;
      const summary = page.locator("#m4-run-summary");
      expect(await page.locator("#showcase-title").innerText()).toBe("Explore how economies change.");
      const expectEndpoints = async (a: typeof first, b: typeof last) => {
        const text = await summary.innerText();
        expect(text).toContain(`Observed endpoints (ticks ${a.tick}–${b.tick})`);
        expect(text).toContain(`output ${a.outputProduced} → ${b.outputProduced} ${preview.region.goodsUnitLabel}/tick`);
        expect(text).toContain(`employment ${a.employedWorkers} → ${b.employedWorkers} ${preview.region.workerUnitLabel}`);
        expect(text).toContain(`essential-need coverage ${(a.essentialCoverage * 100).toFixed(1)}% → ${(b.essentialCoverage * 100).toFixed(1)}%`);
        expect(text).toContain("do not establish the cause or the path between samples");
      };
      await expectEndpoints(first, last);
      await page.locator("#showcase-milestone").selectOption("m3");
      await page.waitForFunction(() =>
        (document.getElementById("m4-run-summary")?.textContent ?? "").startsWith("Selected market:"));
      expect(await summary.innerText()).not.toContain("Observed endpoints");
      await page.locator("#showcase-milestone").selectOption("m4");
      await expectEndpoints(first, last);
      await page.evaluate(() => {
        (window as unknown as { showcaseSavedRun: { failure: (mode: string, message: string) => void } })
          .showcaseSavedRun.failure("m4", "unavailable recording");
      });
      expect(await summary.innerText()).not.toContain("Observed endpoints");
      expect(await page.locator("#spotlight-tick").isDisabled()).toBe(true);
    } finally { await page.close(); }
  }, 60_000);

  it("derives endpoint copy from a different validated sparse recording", async () => {
    const page = await browser.newPage();
    try {
      const preview = artifact();
      const samples = preview.samples.slice(1, 3);
      await page.route("**/m4-preview.json", route => route.fulfill({
        status: 200, contentType: "application/json", body: JSON.stringify({ ...preview, samples }),
      }));
      await page.goto(baseUrl);
      await page.waitForFunction(() =>
        !(document.getElementById("m4-preview-body")?.textContent ?? "").includes("Loading the M4 economy"));
      expect(await page.locator("#spotlight-tick").isEnabled()).toBe(true);
      const text = await page.locator("#m4-run-summary").innerText();
      expect(text).toContain(`Observed endpoints (ticks ${samples[0]!.tick}–${samples[1]!.tick})`);
      expect(text).toContain(`output ${samples[0]!.outputProduced} → ${samples[1]!.outputProduced}`);
      expect(text).not.toContain("ticks 0–59");
    } finally { await page.close(); }
  }, 60_000);

  it("distinguishes tiny positive need coverage from zero in summary and scrubber", async () => {
    const page = await browser.newPage();
    try {
      const preview = artifact();
      const samples = preview.samples.slice(0, 3).map((sample, index) => ({
        ...sample, essentialCoverage: [0.0001, 0.25, 0][index]!,
      }));
      await page.route("**/m4-preview.json", route => route.fulfill({
        status: 200, contentType: "application/json", body: JSON.stringify({ ...preview, samples }),
      }));
      await page.goto(baseUrl);
      const slider = page.locator("#spotlight-tick");
      await page.waitForFunction(() =>
        !(document.getElementById("m4-preview-body")?.textContent ?? "").includes("Loading the M4 economy"));
      expect(await slider.isEnabled()).toBe(true);
      expect(await page.locator("#m4-run-summary").innerText()).toContain(
        "essential-need coverage <0.1% → 0.0%");
      const coverage = page.locator('[data-spotlight="essentialCoverage"] dd');
      for (const [index, expected] of ["<0.1%", "25.0%", "0.0%"].entries()) {
        await slider.evaluate((node, value) => {
          (node as HTMLInputElement).value = String(value);
          node.dispatchEvent(new Event("input", { bubbles: true }));
        }, index);
        expect(await coverage.innerText()).toContain(expected);
        if (index === 0) expect(await coverage.innerText()).not.toContain("0.0%");
      }
    } finally { await page.close(); }
  }, 60_000);

  it("distinguishes real tiny M4 output from zero and preserves ordinary values", async () => {
    const page = await pageAt("", 1280, false);
    try {
      const preview = artifact();
      const slider = page.locator("#spotlight-tick");
      const output = page.locator('[data-spotlight="outputProduced"] dd');
      for (const [tick, expected] of [[0, "148.50"], [10, "<0.01"], [15, "0.00"]] as const) {
        const index = preview.samples.findIndex(sample => sample.tick === tick);
        expect(index).toBeGreaterThanOrEqual(0);
        const sample = preview.samples[index]!;
        if (tick === 10) {
          expect(sample.outputProduced).toBeGreaterThan(0);
          expect(sample.outputProduced).toBeLessThan(0.005);
        }
        if (tick === 15) expect(sample.outputProduced).toBe(0);
        await slider.evaluate((node, value) => {
          (node as HTMLInputElement).value = String(value);
          node.dispatchEvent(new Event("input", { bubbles: true }));
        }, index);
        expect(await output.evaluate(node => node.firstChild?.textContent)).toBe(expected);
        expect(await output.locator("small").innerText()).toBe(preview.region.goodsUnitLabel + " / tick");
      }
    } finally { await page.close(); }
  }, 60_000);

  it("preserves tiny M3 quantities and money in the validated showcase projection", async () => {
    const page = await pageAt("", 1280, false);
    try {
      await page.waitForFunction(() =>
        !(document.getElementById("m3-preview-body")?.textContent ?? "").includes("Loading the M3 local market"));
      const m3 = JSON.parse(readFileSync(path.join(docsDir, "m3-preview.json"), "utf8")) as M3Preview;
      const totals = { ...m3.totals, clearedQuantity: 0.0001, sellerNetReceipt: 0.0002,
        consumptionTaxCollected: 0.0001, buyerGrossCost: 0.0003 };
      const tick = { ...m3.ticks[0]!, sellerNetPrice: 2, householdGrossPrice: 3,
        clearedQuantity: totals.clearedQuantity, unmetDemandQuantity: 0,
        sellerNetReceipt: totals.sellerNetReceipt, buyerGrossCost: totals.buyerGrossCost,
        consumptionTaxCollected: totals.consumptionTaxCollected };
      const data = { ...m3, ticks: [tick], totals, settlementIdentity: {
        ...m3.settlementIdentity, buyerGrossCost: totals.buyerGrossCost,
        sellerNetReceiptPlusTax: totals.sellerNetReceipt + totals.consumptionTaxCollected,
        residual: totals.buyerGrossCost - (totals.sellerNetReceipt + totals.consumptionTaxCollected),
      }};
      await page.evaluate(payload => {
        (window as unknown as { showcaseSavedRun: { ready: (mode: string, data: unknown) => void } })
          .showcaseSavedRun.ready("m3", payload);
      }, data);
      await page.locator("#showcase-milestone").selectOption("m3");
      expect(await page.locator("#spotlight-tick").isEnabled()).toBe(true);
      const summary = await page.locator("#m4-run-summary").innerText();
      expect(summary).toContain("Cumulative clearing: <0.01 " + m3.market.quantityUnitLabel);
      expect(summary).toContain("buyers paid <0.01 " + m3.market.currencyCode);
      for (const [field, expected] of [
        ["clearedQuantity", "<0.01"], ["buyerGrossCost", "<0.01"],
        ["consumptionTaxCollected", "<0.01"], ["unmetDemandQuantity", "0.00"],
        ["sellerNetPrice", "2.00"],
      ] as const) {
        const card = page.locator('[data-spotlight="' + field + '"] dd');
        expect(await card.evaluate(node => node.firstChild?.textContent), field).toBe(expected);
      }
    } finally { await page.close(); }
  }, 60_000);

  it("scrubs real M4 samples and binds every metric and unit to the selected sample", async () => {
    const page = await pageAt("", 1280, false);
    try {
      const preview = artifact();
      const samples = preview.samples;
      const last = samples[samples.length - 1]!;
      const first = samples[0]!;
      expect(samples.length).toBeGreaterThan(1);

      const formatted = (value: number) => value.toLocaleString("en-US", {
        minimumFractionDigits: 2, maximumFractionDigits: 2,
      });
      const assertCards = async (sample: typeof first) => {
        const expected = [
          ["outputProduced", "Realized output", formatted(sample.outputProduced), `${preview.region.goodsUnitLabel} / tick`],
          ["employedWorkers", "Employment", formatted(sample.employedWorkers), preview.region.workerUnitLabel],
          ["essentialCoverage", "Essential-need coverage", `${(sample.essentialCoverage * 100).toFixed(1)}%`, "of target"],
          ["grossWagesPaid", "Gross wages paid", formatted(sample.grossWagesPaid), `${preview.region.currencyCode} / tick`],
          ["installedCapital", "Installed capital", formatted(sample.installedCapital), preview.region.capitalUnitLabel],
        ] as const;
        expect(await page.locator("#spotlight-metrics [data-spotlight]").count()).toBe(expected.length);
        for (const [field, label, value, unit] of expected) {
          const card = page.locator(`#spotlight-metrics [data-spotlight="${field}"]`);
          expect(await card.locator("dt").innerText(), field).toBe(label);
          expect(await card.locator("dd").innerText(), field).toContain(value);
          expect(await card.locator("dd small").innerText(), field).toBe(unit);
        }
      };

      // Before any interaction the active, actual M4 sample is selected.
      expect(await page.locator("#spotlight-tick").inputValue()).toBe("0");
      expect(await page.locator("#spotlight-readout").innerText()).toContain(`tick ${first.tick}`);
      await assertCards(first);
      // The full unchanged history, including its near-empty final tick, remains scrub-able.
      await page.locator("#spotlight-tick").evaluate(node => {
        const slider = node as HTMLInputElement;
        slider.value = slider.max;
        slider.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(await page.locator("#spotlight-readout").innerText()).toContain(`tick ${last.tick}`);
      await assertCards(last);
      expect(await page.locator("#spotlight-tick").getAttribute("max")).toBe(String(samples.length - 1));
    } finally { await page.close(); }
  }, 60_000);

  it("announces actual recorded ticks instead of sample indices when scrubbing", async () => {
    const page = await pageAt("", 1280, false);
    try {
      const slider = page.locator("#spotlight-tick");
      const m4 = artifact().samples;
      expect(m4.length).toBeGreaterThan(1);
      expect(await slider.getAttribute("aria-valuetext"))
        .toBe(`Tick ${m4[0]!.tick}, sample 1 of ${m4.length}`);

      await slider.evaluate((node, index) => {
        const input = node as HTMLInputElement;
        input.value = String(index);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }, m4.length - 1);
      expect(await slider.getAttribute("aria-valuetext"))
        .toBe(`Tick ${m4[m4.length - 1]!.tick}, sample ${m4.length} of ${m4.length}`);

      const m3: M3Preview = JSON.parse(readFileSync(path.join(docsDir, "m3-preview.json"), "utf8"));
      expect(m3.ticks.length).toBeGreaterThan(1);
      await page.locator("#showcase-milestone").selectOption("m3");
      await page.waitForFunction(() =>
        (document.getElementById("m4-run-summary")?.textContent ?? "").startsWith("Selected market:"));
      const last = m3.ticks.length;
      expect(await slider.getAttribute("aria-valuetext"))
        .toBe(`Tick ${m3.ticks[last - 1]!.tick}, sample ${last} of ${last}`);
      await slider.evaluate(node => {
        const input = node as HTMLInputElement;
        input.value = "0";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(await slider.getAttribute("aria-valuetext"))
        .toBe(`Tick ${m3.ticks[0]!.tick}, sample 1 of ${last}`);

      await page.evaluate(() => {
        (window as unknown as { showcaseSavedRun: {
          failure: (mode: string, message: string) => void;
        } }).showcaseSavedRun.failure("m3", "unavailable recording");
      });
      expect(await slider.isDisabled()).toBe(true);
      expect(await slider.getAttribute("aria-valuetext")).toBeNull();
    } finally { await page.close(); }
  }, 60_000);

  it("plays only recorded samples after explicit opt-in, then pauses on user input and run changes", async () => {
    const page = await pageAt("", 1280, false);
    try {
      const play = page.locator("#spotlight-play");
      const slider = page.locator("#spotlight-tick");
      const readout = page.locator("#spotlight-readout");
      expect(await readout.getAttribute("aria-live")).toBe("polite");
      expect(await play.isEnabled()).toBe(true);
      expect(await play.getAttribute("aria-pressed")).toBe("false");
      expect(await play.getAttribute("aria-label")).toBe("Recorded tick playback");
      expect(await page.getByRole("button", { name: "Recorded tick playback", exact: true }).count()).toBe(1);
      expect(await slider.inputValue()).toBe("0");
      // Nothing advances on its own. Play operates on actual artifact samples.
      await page.waitForTimeout(1000);
      expect(await slider.inputValue()).toBe("0");
      await play.click();
      expect(await readout.getAttribute("aria-live")).toBe("off");
      expect(await play.getAttribute("aria-pressed")).toBe("true");
      expect(await play.getAttribute("aria-label")).toBe("Recorded tick playback");
      expect(await page.getByRole("button", { name: "Recorded tick playback", exact: true }).count()).toBe(1);
      await page.waitForFunction(() => Number((document.getElementById("spotlight-tick") as HTMLInputElement).value) > 0);
      const index = Number(await slider.inputValue());
      const sample = artifact().samples[index]!;
      expect(await page.locator("#spotlight-readout").innerText()).toContain(`tick ${sample.tick}`);
      await play.click();
      expect(await readout.getAttribute("aria-live")).toBe("polite");
      expect(await play.getAttribute("aria-pressed")).toBe("false");
      expect(await play.getAttribute("aria-label")).toBe("Recorded tick playback");
      expect(await page.getByRole("button", { name: "Recorded tick playback", exact: true }).count()).toBe(1);
      await slider.evaluate(node => {
        const input = node as HTMLInputElement;
        input.value = "0";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(await readout.getAttribute("aria-live")).toBe("polite");
      expect(await slider.getAttribute("aria-valuetext")).toContain("sample 1 of");
      await page.waitForTimeout(1000);
      expect(await slider.inputValue()).toBe("0");
      await play.click();
      await page.locator("#showcase-milestone").selectOption("m3");
      expect(await readout.getAttribute("aria-live")).toBe("polite");
      expect(await play.getAttribute("aria-pressed")).toBe("false");
      expect(await play.getAttribute("aria-label")).toBe("Recorded tick playback");
      expect(await page.getByRole("button", { name: "Recorded tick playback", exact: true }).count()).toBe(1);
      expect(await play.isEnabled()).toBe(true);
      await page.locator("#showcase-milestone").selectOption("m4");
      expect(await play.getAttribute("aria-pressed")).toBe("false");
      expect(await play.getAttribute("aria-label")).toBe("Recorded tick playback");
      expect(await page.getByRole("button", { name: "Recorded tick playback", exact: true }).count()).toBe(1);
      // The saved run stays navigable without a running timer.
      expect(await slider.isEnabled()).toBe(true);
    } finally { await page.close(); }
  }, 60_000);

  it("finishes at the last recorded sample and restarts only after another Play click", async () => {
    const page = await pageAt("", 1280, false);
    try {
      const slider = page.locator("#spotlight-tick");
      const play = page.getByRole("button", { name: "Recorded tick playback", exact: true });
      const samples = artifact().samples;
      expect(samples.length).toBeGreaterThan(2);
      const finalIndex = samples.length - 1;
      // Start one sample before the end to exercise the actual timer boundary.
      await slider.evaluate((node, index) => {
        const input = node as HTMLInputElement;
        input.value = String(index);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }, finalIndex - 1);
      await play.click();
      expect(await play.getAttribute("aria-pressed")).toBe("true");
      await page.waitForFunction(() => {
        const button = document.getElementById("spotlight-play");
        const input = document.getElementById("spotlight-tick") as HTMLInputElement;
        return button?.getAttribute("aria-pressed") === "false" && input.value === input.max;
      });
      expect(await page.locator("#spotlight-readout").innerText()).toContain(`tick ${samples[finalIndex]!.tick}`);
      await page.waitForTimeout(1100);
      expect(await slider.inputValue()).toBe(String(finalIndex));
      expect(await play.getAttribute("aria-pressed")).toBe("false");

      // Replaying the terminal sample requires an explicit click and starts
      // at the first REAL sample, not an interpolated or synthetic tick.
      await play.click();
      expect(await play.getAttribute("aria-pressed")).toBe("true");
      expect(await slider.inputValue()).toBe("0");
      expect(await page.locator("#spotlight-readout").innerText()).toContain(`tick ${samples[0]!.tick}`);
      await page.waitForFunction(() => Number(
        (document.getElementById("spotlight-tick") as HTMLInputElement).value,
      ) > 0);
      await play.click();
      expect(await play.getAttribute("aria-pressed")).toBe("false");
    } finally { await page.close(); }
  }, 60_000);

  it("stops playback when active saved observations are replaced, but not for an unrelated run", async () => {
    const page = await pageAt("", 1280, false);
    try {
      const play = page.getByRole("button", { name: "Recorded tick playback", exact: true });
      const slider = page.locator("#spotlight-tick");
      const m4 = artifact();
      expect(m4.samples.length).toBeGreaterThan(2);
      const m3 = JSON.parse(readFileSync(path.join(docsDir, "m3-preview.json"), "utf8")) as M3Preview;
      const update = async (mode: "m3" | "m4", data: M3Preview | M4Preview) => page.evaluate(
        (payload) => {
          const player = window as unknown as {
            showcaseSavedRun: { ready: (mode: string, data: unknown) => void };
          };
          player.showcaseSavedRun.ready(payload.mode, payload.data);
        }, { mode, data },
      );

      await play.click();
      expect(await play.getAttribute("aria-pressed")).toBe("true");
      // An unrelated milestone finishing its fetch must not interrupt M4.
      await update("m3", m3);
      expect(await play.getAttribute("aria-pressed")).toBe("true");

      // A refreshed active recording must cancel the interval before render()
      // resets the sample index: never continue playing a different sample set.
      await update("m4", { ...m4, samples: m4.samples.slice(0, 3) });
      expect(await play.getAttribute("aria-pressed")).toBe("false");
      expect(await slider.getAttribute("max")).toBe("2");
      expect(await slider.inputValue()).toBe("0");
      await page.waitForTimeout(1100);
      expect(await slider.inputValue()).toBe("0");
      expect(await play.isEnabled()).toBe(true);
    } finally { await page.close(); }
  }, 60_000);

  it("does not claim source validation while a selected M3 request is pending or fails", async () => {
    const page = await browser.newPage();
    let releaseM3: (() => void) | undefined;
    const delayedM3 = new Promise<void>(resolve => { releaseM3 = resolve; });
    try {
      await page.route("**/m3-preview.json", async route => {
        await delayedM3;
        await route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
      });
      await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() =>
        (document.getElementById("m4-run-summary")?.textContent ?? "").startsWith("Selected scenario:"));
      const source = page.locator("#showcase-source");
      const validM4 = "Selected validated m4-preview.json artifact. Detailed charts and exact values live in the M4 chapter.";
      expect(await source.innerText()).toBe(validM4);
      expect(await page.locator('[data-spotlight="outputProduced"]').count()).toBe(1);

      await page.locator("#showcase-milestone").selectOption("m3");
      expect(await page.locator("#showcase-mode-subtitle").innerText()).toBe("Prices · market clearing · payments");
      expect(await source.innerText()).toBe("Awaiting M3 artifact validation.");
      expect(await page.locator("#spotlight-tick").isDisabled()).toBe(true);
      expect(await page.locator("#spotlight-play").isDisabled()).toBe(true);
      expect(await page.locator("#spotlight-metrics [data-spotlight]").count()).toBe(0);

      releaseM3?.();
      await page.waitForFunction(() =>
        (document.getElementById("m4-run-summary")?.textContent ?? "").startsWith("No validated M3"));
      expect(await source.innerText()).toBe("No validated M3 artifact is available for this selection.");
      expect(await page.locator("#spotlight-tick").isDisabled()).toBe(true);
      expect(await page.locator("#spotlight-metrics [data-spotlight]").count()).toBe(0);

      await page.locator("#showcase-milestone").selectOption("m4");
      expect(await source.innerText()).toBe(validM4);
      expect(await page.locator("#spotlight-tick").isEnabled()).toBe(true);
      expect(await page.locator('[data-spotlight="outputProduced"]').count()).toBe(1);
    } finally {
      releaseM3?.();
      await page.close();
    }
  }, 60_000);

  it("switches all spotlight numbers and units between the validated M4 and M3 runs", async () => {
    const page = await pageAt("", 1280, false);
    try {
      const m3 = JSON.parse(readFileSync(path.join(docsDir, "m3-preview.json"), "utf8")) as M3Preview;
      await page.waitForFunction(() => !(document.getElementById("m3-preview-body")?.textContent ?? "").includes("Loading the M3 local market"));
      expect(await page.locator("#showcase-milestone").inputValue()).toBe("m4");
      expect(await page.locator("#showcase-mode-subtitle").innerText()).toBe("Physical production · labor · essential needs");
      await page.locator("#showcase-milestone").selectOption("m3");
      expect(await page.locator("#showcase-mode-tag").innerText()).toBe("M3 MARKET RUN");
      expect(await page.locator("#showcase-mode-subtitle").innerText()).toBe("Prices · market clearing · payments");
      expect(await page.locator("#showcase-source").innerText()).toBe(
        "Validated m3-preview.json artifact. Detailed charts and settlement receipts live in the M3 chapter.");
      expect(await page.locator("#m4-run-summary").innerText()).toContain(m3.market.regionName);
      expect(await page.locator("#m4-run-summary").innerText()).toContain(m3.market.currencyCode);
      expect(await page.locator("#spotlight-tick").isEnabled()).toBe(true);
      expect(await page.locator("#spotlight-metrics [data-spotlight]").count()).toBe(6);
      expect(await page.locator('[data-spotlight="installedCapital"]').count()).toBe(0);

      const assertM3 = async (index: number) => {
        const tick = m3.ticks[index]!;
        expect(await page.locator("#spotlight-readout").innerText()).toContain(`tick ${tick.tick}`);
        const price = page.locator('[data-spotlight="sellerNetPrice"]');
        expect(await price.locator("dd").innerText()).toContain(tick.sellerNetPrice.toLocaleString("en-US", {
          minimumFractionDigits: 2, maximumFractionDigits: 2,
        }));
        expect(await price.locator("dd small").innerText()).toBe(`${m3.market.currencyCode} / ${m3.market.quantityUnitLabel}`);
        const cleared = page.locator('[data-spotlight="clearedQuantity"]');
        expect(await cleared.locator("dd").innerText()).toContain(tick.clearedQuantity.toLocaleString("en-US", {
          minimumFractionDigits: 2, maximumFractionDigits: 2,
        }));
        expect(await cleared.locator("dd small").innerText()).toBe(`${m3.market.quantityUnitLabel} / tick`);
      };
      await assertM3(m3.ticks.length - 1);
      await page.locator("#spotlight-tick").evaluate(node => {
        const input = node as HTMLInputElement;
        input.value = "0";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await assertM3(0);
      expect(await page.locator("#spotlight-tick").getAttribute("max")).toBe(String(m3.ticks.length - 1));

      await page.locator("#showcase-milestone").selectOption("m4");
      expect(await page.locator("#showcase-mode-tag").innerText()).toBe("M4 SAVED RUN");
      expect(await page.locator("#showcase-mode-subtitle").innerText()).toBe("Physical production · labor · essential needs");
      expect(await page.locator("#m4-run-summary").innerText()).toContain("Selected scenario:");
      expect(await page.locator("#spotlight-metrics [data-spotlight]").count()).toBe(5);
      expect(await page.locator('[data-spotlight="sellerNetPrice"]').count()).toBe(0);
      expect(await page.locator("#chapter-m3").evaluate(node => (node as HTMLDetailsElement).open)).toBe(false);
    } finally { await page.close(); }
  }, 60_000);

  it("does not leak M4 metrics into a malformed M3 selection and recovers independently", async () => {
    const page = await browser.newPage();
    try {
      await page.route("**/m3-preview.json", route => route.fulfill({
        status: 200, contentType: "application/json",
        body: JSON.stringify({ milestone: "M3", requirement: "REQ-VISUALIZATION-006", ticks: [{ tick: 1 }], market: {} }),
      }));
      await page.goto(baseUrl);
      await page.waitForFunction(() => !(document.getElementById("m4-preview-body")?.textContent ?? "").includes("Loading the M4 economy"));
      await page.locator("#showcase-milestone").selectOption("m3");
      await page.waitForFunction(() => !(document.getElementById("m3-preview-body")?.textContent ?? "").includes("Loading the M3 local market"));
      expect(await page.locator("#spotlight-tick").isDisabled()).toBe(true);
      expect(await page.locator("#spotlight-metrics").innerText()).toContain("No verified sampled values");
      expect(await page.locator('[data-spotlight="outputProduced"]').count()).toBe(0);
      expect(await page.locator("#showcase-mode-subtitle").innerText()).toBe("Prices · market clearing · payments");
      await page.locator("#showcase-milestone").selectOption("m4");
      expect(await page.locator("#showcase-mode-subtitle").innerText()).toBe("Physical production · labor · essential needs");
      expect(await page.locator("#spotlight-tick").isEnabled()).toBe(true);
      expect(await page.locator('[data-spotlight="outputProduced"]').count()).toBe(1);
    } finally { await page.close(); }
  }, 60_000);

  it.each(["clearedQuantity", "buyerGrossCost", "consumptionTaxCollected"] as const)(
    "refuses M3 %s samples that exceed the claimed whole-run total",
    async field => {
      const page = await browser.newPage();
      try {
        const m3 = JSON.parse(readFileSync(path.join(docsDir, "m3-preview.json"), "utf8")) as M3Preview;
        const contradictory = {
          ...m3,
          totals: { ...m3.totals, [field]: m3.ticks[0]![field] / 2 },
        };
        await page.route("**/m3-preview.json", route => route.fulfill({
          status: 200, contentType: "application/json", body: JSON.stringify(contradictory),
        }));
        await page.goto(baseUrl);
        await page.waitForFunction(() =>
          !(document.getElementById("m4-preview-body")?.textContent ?? "").includes("Loading the M4 economy"));
        await page.locator("#showcase-milestone").selectOption("m3");
        await page.waitForFunction(() =>
          !(document.getElementById("m3-preview-body")?.textContent ?? "").includes("Loading the M3 local market"));
        expect(await page.locator("#spotlight-tick").isDisabled()).toBe(true);
        expect(await page.locator("#spotlight-readout").innerText()).toContain("observation exceeds whole-run total");
        expect(await page.locator('[data-spotlight="clearedQuantity"]').count()).toBe(0);
        await page.locator("#showcase-milestone").selectOption("m4");
        expect(await page.locator("#spotlight-tick").isEnabled()).toBe(true);
        expect(await page.locator('[data-spotlight="outputProduced"]').count()).toBe(1);
      } finally { await page.close(); }
    }, 60_000,
  );

  it.each(["clearedQuantity", "buyerGrossCost", "consumptionTaxCollected"] as const)(
    "refuses M3 %s sampled subtotals exceeding a whole-run total even when every tick fits",
    async field => {
      const page = await browser.newPage();
      try {
        const m3 = JSON.parse(readFileSync(path.join(docsDir, "m3-preview.json"), "utf8")) as M3Preview;
        const observed = m3.ticks.reduce((sum, tick) => sum + tick[field], 0);
        const largestTick = Math.max(...m3.ticks.map(tick => tick[field]));
        expect(observed).toBeGreaterThan(largestTick);
        const impossibleTotal = largestTick + (observed - largestTick) / 2;
        expect(m3.ticks.every(tick => tick[field] <= impossibleTotal)).toBe(true);
        const contradictory = { ...m3, totals: { ...m3.totals, [field]: impossibleTotal } };
        await page.route("**/m3-preview.json", route => route.fulfill({
          status: 200, contentType: "application/json", body: JSON.stringify(contradictory),
        }));
        await page.goto(baseUrl);
        await page.waitForFunction(() =>
          !(document.getElementById("m4-preview-body")?.textContent ?? "").includes("Loading the M4 economy"));
        await page.locator("#showcase-milestone").selectOption("m3");
        await page.waitForFunction(() =>
          !(document.getElementById("m3-preview-body")?.textContent ?? "").includes("Loading the M3 local market"));
        expect(await page.locator("#spotlight-tick").isDisabled()).toBe(true);
        expect(await page.locator("#spotlight-readout").innerText()).toContain("observations exceed whole-run total");
        expect(await page.locator("#spotlight-metrics").innerText()).toContain("No verified sampled values");
        await page.locator("#showcase-milestone").selectOption("m4");
        expect(await page.locator("#spotlight-tick").isEnabled()).toBe(true);
        expect(await page.locator('[data-spotlight="outputProduced"]').count()).toBe(1);
      } finally { await page.close(); }
    }, 60_000,
  );

  it.each(["tick", "cumulative", "receipt"] as const)(
    "refuses %s M3 cash conservation contradictions in both the spotlight and detailed chapter",
    async mismatch => {
      const page = await browser.newPage();
      try {
        const m3 = JSON.parse(readFileSync(path.join(docsDir, "m3-preview.json"), "utf8")) as M3Preview;
        const forged = mismatch === "tick"
          ? { ...m3, ticks: m3.ticks.map((tick, index) => index === 0
              ? { ...tick, sellerNetReceipt: tick.sellerNetReceipt + 7 }
              : index === 1 ? { ...tick, sellerNetReceipt: tick.sellerNetReceipt - 7 } : tick) }
          : mismatch === "cumulative"
            ? { ...m3, totals: { ...m3.totals, sellerNetReceipt: m3.totals.sellerNetReceipt + 7 } }
            : { ...m3, settlementIdentity: { ...m3.settlementIdentity,
                buyerGrossCost: m3.settlementIdentity.buyerGrossCost + 7 } };
        await page.route("**/m3-preview.json", route => route.fulfill({
          status: 200, contentType: "application/json", body: JSON.stringify(forged),
        }));
        await page.goto(baseUrl);
        await page.waitForFunction(() =>
          !(document.getElementById("m4-preview-body")?.textContent ?? "").includes("Loading the M4 economy"));
        await page.locator("#showcase-milestone").selectOption("m3");
        await page.waitForFunction(() =>
          !(document.getElementById("m3-preview-body")?.textContent ?? "").includes("Loading the M3 local market"));
        const expected = mismatch === "tick" ? "tick settlement mismatch"
          : mismatch === "cumulative" ? "cumulative settlement mismatch" : "settlement receipt mismatch";
        expect(await page.locator("#spotlight-readout").innerText()).toContain(expected);
        expect(await page.locator("#spotlight-tick").isDisabled()).toBe(true);
        expect(await page.locator("#m3-preview-body").textContent()).toContain(expected);
        expect(await page.locator("#m3-preview-body svg").count()).toBe(0);
        await page.locator("#showcase-milestone").selectOption("m4");
        expect(await page.locator("#spotlight-tick").isEnabled()).toBe(true);
        expect(await page.locator('[data-spotlight="outputProduced"]').count()).toBe(1);
      } finally { await page.close(); }
    }, 60_000,
  );

  it.each(["physical", "money"] as const)(
    "rejects inflated %s M3 totals when all executed ticks are observed",
    async kind => {
      const page = await browser.newPage();
      try {
        const m3 = JSON.parse(readFileSync(path.join(docsDir, "m3-preview.json"), "utf8")) as M3Preview;
        expect(m3.ticks.map(tick => tick.tick)).toEqual(
          Array.from({ length: m3.scenario.ticksExecuted }, (_, index) => index + 1));
        const totals = kind === "physical"
          ? { ...m3.totals, clearedQuantity: m3.totals.clearedQuantity + 10 }
          : { ...m3.totals, sellerNetReceipt: m3.totals.sellerNetReceipt + 10,
              buyerGrossCost: m3.totals.buyerGrossCost + 10 };
        const forged = { ...m3, totals, settlementIdentity: {
          ...m3.settlementIdentity,
          buyerGrossCost: totals.buyerGrossCost,
          sellerNetReceiptPlusTax: totals.sellerNetReceipt + totals.consumptionTaxCollected,
          residual: totals.buyerGrossCost - (totals.sellerNetReceipt + totals.consumptionTaxCollected),
        }};
        await page.route("**/m3-preview.json", route => route.fulfill({
          status: 200, contentType: "application/json", body: JSON.stringify(forged),
        }));
        await page.goto(baseUrl);
        await page.waitForFunction(() =>
          (document.getElementById("m4-run-summary")?.textContent ?? "").startsWith("Selected scenario:"));
        await page.locator("#showcase-milestone").selectOption("m3");
        await page.waitForFunction(() =>
          !(document.getElementById("m3-preview-body")?.textContent ?? "").includes("Loading the M3 local market"));
        expect(await page.locator("#spotlight-readout").innerText()).toContain("M3 complete history total mismatch");
        expect(await page.locator("#spotlight-tick").isDisabled()).toBe(true);
        expect(await page.locator("#spotlight-metrics [data-spotlight]").count()).toBe(0);
        expect(await page.locator("#m3-preview-body").textContent()).toContain("M3 complete history total mismatch");
        expect(await page.locator("#m3-preview-body svg").count()).toBe(0);
        await page.locator("#showcase-milestone").selectOption("m4");
        expect(await page.locator("#spotlight-tick").isEnabled()).toBe(true);
      } finally { await page.close(); }
    }, 60_000,
  );

  it.each(["physical", "money", "consistent"] as const)(
    "validates M3 zero-executed-tick history: %s",
    async kind => {
      const page = await browser.newPage();
      try {
        const m3 = JSON.parse(readFileSync(path.join(docsDir, "m3-preview.json"), "utf8")) as M3Preview;
        const totals = {
          clearedQuantity: kind === "physical" ? 10 : 0,
          sellerNetReceipt: kind === "money" ? 10 : 0,
          buyerGrossCost: kind === "money" ? 10 : 0,
          consumptionTaxCollected: 0,
          allocationCount: 0,
        };
        const fixture = {
          ...m3, scenario: { ...m3.scenario, ticksExecuted: 0 }, ticks: [], totals,
          settlementIdentity: {
            ...m3.settlementIdentity,
            buyerGrossCost: totals.buyerGrossCost,
            sellerNetReceiptPlusTax: totals.sellerNetReceipt,
            residual: 0,
          },
        };
        await page.route("**/m3-preview.json", route => route.fulfill({
          status: 200, contentType: "application/json", body: JSON.stringify(fixture),
        }));
        await page.goto(baseUrl);
        await page.locator("#showcase-milestone").selectOption("m3");
        await page.waitForFunction(() =>
          !(document.getElementById("m3-preview-body")?.textContent ?? "").includes("Loading the M3 local market"));
        const detail = await page.locator("#m3-preview-body").textContent();
        const readout = await page.locator("#spotlight-readout").innerText();
        if (kind === "consistent") {
          expect(detail).toContain("No ticks in this M3 run");
          expect(readout).toBe("This run has no observed ticks");
        } else {
          expect(detail).toContain("M3 complete history total mismatch");
          expect(readout).toContain("M3 complete history total mismatch");
        }
        expect(await page.locator("#spotlight-tick").isDisabled()).toBe(true);
        expect(await page.locator("#spotlight-metrics [data-spotlight]").count()).toBe(0);
        expect(await page.locator("#m3-preview-body svg").count()).toBe(0);
      } finally { await page.close(); }
    }, 60_000,
  );

  it.each(["physical", "money"] as const)(
    "rejects impossible sparse M3 %s subtotals in both views",
    async kind => {
      const page = await browser.newPage();
      try {
        const m3 = JSON.parse(readFileSync(path.join(docsDir, "m3-preview.json"), "utf8")) as M3Preview;
        const ticks = m3.ticks.filter((_, index) => index % 2 === 0);
        expect(ticks.length).toBeLessThan(m3.scenario.ticksExecuted);
        const totals = { ...m3.totals };
        const fields = kind === "physical"
          ? ["clearedQuantity"] as const
          : ["sellerNetReceipt", "buyerGrossCost", "consumptionTaxCollected"] as const;
        for (const field of fields) {
          const sampled = ticks.reduce((sum, tick) => sum + tick[field], 0);
          totals[field] = sampled / 2;
          expect(ticks.every(tick => tick[field] <= totals[field])).toBe(true);
        }
        const forged = { ...m3, ticks, totals, settlementIdentity: {
          ...m3.settlementIdentity,
          buyerGrossCost: totals.buyerGrossCost,
          sellerNetReceiptPlusTax: totals.sellerNetReceipt + totals.consumptionTaxCollected,
          residual: totals.buyerGrossCost - (totals.sellerNetReceipt + totals.consumptionTaxCollected),
        }};
        await page.route("**/m3-preview.json", route => route.fulfill({
          status: 200, contentType: "application/json", body: JSON.stringify(forged),
        }));
        await page.goto(baseUrl);
        await page.waitForFunction(() =>
          (document.getElementById("m4-run-summary")?.textContent ?? "").startsWith("Selected scenario:"));
        await page.locator("#showcase-milestone").selectOption("m3");
        await page.waitForFunction(() =>
          !(document.getElementById("m3-preview-body")?.textContent ?? "").includes("Loading the M3 local market"));
        expect(await page.locator("#spotlight-readout").innerText()).toContain("M3 observations exceed whole-run total");
        expect(await page.locator("#spotlight-tick").isDisabled()).toBe(true);
        expect(await page.locator("#m3-preview-body").textContent()).toContain("M3 observations exceed whole-run total");
        expect(await page.locator("#m3-preview-body svg").count()).toBe(0);
        await page.locator("#showcase-milestone").selectOption("m4");
        expect(await page.locator("#spotlight-tick").isEnabled()).toBe(true);
      } finally { await page.close(); }
    }, 60_000,
  );

  it("accepts genuinely sparse M3 samples with totals covering more unobserved flow", async () => {
    const page = await browser.newPage();
    try {
      const m3 = JSON.parse(readFileSync(path.join(docsDir, "m3-preview.json"), "utf8")) as M3Preview;
      const sparse = { ...m3, ticks: m3.ticks.filter((_, index) => index % 2 === 0) };
      expect(sparse.ticks.length).toBeLessThan(m3.ticks.length);
      expect(sparse.ticks.reduce((sum, tick) => sum + tick.consumptionTaxCollected, 0))
        .toBeLessThan(m3.totals.consumptionTaxCollected);
      await page.route("**/m3-preview.json", route => route.fulfill({
        status: 200, contentType: "application/json", body: JSON.stringify(sparse),
      }));
      await page.goto(baseUrl);
      await page.waitForFunction(() =>
        !(document.getElementById("m4-preview-body")?.textContent ?? "").includes("Loading the M4 economy"));
      await page.locator("#showcase-milestone").selectOption("m3");
      await page.waitForFunction(() =>
        !(document.getElementById("m3-preview-body")?.textContent ?? "").includes("Loading the M3 local market"));
      expect(await page.locator("#spotlight-tick").isEnabled()).toBe(true);
      expect(await page.locator('[data-spotlight="consumptionTaxCollected"]').count()).toBe(1);
      expect(await page.locator("#spotlight-tick").getAttribute("max")).toBe(String(sparse.ticks.length - 1));
      expect(await page.locator("#m3-preview-body svg").count()).toBeGreaterThan(0);
    } finally { await page.close(); }
  }, 60_000);
  it("fails closed on invalid M3 tax totals and impossible sampled tax receipts without affecting M4", async () => {
    for (const invalid of ["negative-total", "sample-exceeds-total"] as const) {
      const page = await browser.newPage();
      try {
        const m3 = JSON.parse(readFileSync(path.join(docsDir, "m3-preview.json"), "utf8")) as M3Preview;
        const contradictory = invalid === "negative-total"
          ? { ...m3, totals: { ...m3.totals, consumptionTaxCollected: -1 } }
          : { ...m3, ticks: m3.ticks.map((tick, index) => index === 0
            ? { ...tick, consumptionTaxCollected: m3.totals.consumptionTaxCollected + 1 } : tick) };
        await page.route("**/m3-preview.json", route => route.fulfill({
          status: 200, contentType: "application/json", body: JSON.stringify(contradictory),
        }));
        await page.goto(baseUrl);
        await page.waitForFunction(() =>
          !(document.getElementById("m4-preview-body")?.textContent ?? "").includes("Loading the M4 economy"));
        await page.locator("#showcase-milestone").selectOption("m3");
        await page.waitForFunction(() =>
          !(document.getElementById("m3-preview-body")?.textContent ?? "").includes("Loading the M3 local market"));
        expect(await page.locator("#spotlight-tick").isDisabled()).toBe(true);
        expect(await page.locator("#spotlight-readout").innerText()).toContain(
          invalid === "negative-total" ? "invalid M3 totals" : "observation exceeds whole-run total");
        expect(await page.locator('[data-spotlight="consumptionTaxCollected"]').count()).toBe(0);
        await page.locator("#showcase-milestone").selectOption("m4");
        expect(await page.locator("#spotlight-tick").isEnabled()).toBe(true);
        expect(await page.locator('[data-spotlight="outputProduced"]').count()).toBe(1);
      } finally { await page.close(); }
    }
  }, 60_000);

  it.each(["outputProduced", "grossWagesPaid"] as const)(
    "rejects M4 %s observed subtotals exceeding a claimed whole-run total",
    async field => {
      const page = await browser.newPage();
      try {
        const preview = artifact();
        const subtotal = preview.samples.reduce((sum, sample) => sum + sample[field], 0);
        const largest = Math.max(...preview.samples.map(sample => sample[field]));
        expect(subtotal).toBeGreaterThan(largest);
        const forgedTotal = largest + (subtotal - largest) / 2;
        expect(preview.samples.every(sample => sample[field] <= forgedTotal)).toBe(true);
        const forged = { ...preview, totals: { ...preview.totals, [field]: forgedTotal } };
        await page.route("**/m4-preview.json", route => route.fulfill({
          status: 200, contentType: "application/json", body: JSON.stringify(forged),
        }));
        await page.goto(baseUrl);
        await page.waitForFunction(() =>
          (document.getElementById("m4-preview-body")?.textContent ?? "").includes("M4 preview error"));
        expect(await page.locator("#chapter-m4").getAttribute("open")).toBeNull();
        await page.locator("#chapter-m4 > summary").click();
        expect(await page.locator("#m4-preview-body").innerText()).toContain(`sampled ${field} exceeds totals.${field}`);
        expect(await page.locator("#m4-preview-body svg").count()).toBe(0);
        expect(await page.locator("#spotlight-tick").isDisabled()).toBe(true);
        expect(await page.locator("#spotlight-metrics").innerText()).toContain("No verified sampled values");
        await page.locator("#showcase-milestone").selectOption("m3");
        await page.waitForFunction(() =>
          (document.getElementById("m4-run-summary")?.textContent ?? "").startsWith("Selected market:"));
        expect(await page.locator('[data-spotlight="clearedQuantity"]').count()).toBe(1);
      } finally { await page.close(); }
    }, 60_000,
  );

  it.each(["outputProduced", "grossWagesPaid", "consistent"] as const)(
    "validates complete M4 flow history: %s",
    async variant => {
      const page = await browser.newPage();
      try {
        const preview = artifact();
        // Synthetic dense history: retain observed values, assign contiguous
        // tick IDs, and calculate the two reconstructable whole-run totals.
        const samples = preview.samples.map((sample, tick) => ({ ...sample, tick }));
        const totals = {
          ...preview.totals,
          outputProduced: samples.reduce((sum, sample) => sum + sample.outputProduced, 0),
          grossWagesPaid: samples.reduce((sum, sample) => sum + sample.grossWagesPaid, 0),
        };
        expect(samples.length).toBeGreaterThan(1);
        expect(totals.outputProduced).toBeGreaterThan(0);
        expect(totals.grossWagesPaid).toBeGreaterThan(0);
        const fixture = {
          ...preview,
          scenario: { ...preview.scenario, ticksExecuted: samples.length, sampleEveryTicks: 1 },
          samples,
          totals: variant === "consistent"
            ? totals
            : { ...totals, [variant]: totals[variant] + 10 },
        };
        await page.route("**/m4-preview.json", route => route.fulfill({
          status: 200, contentType: "application/json", body: JSON.stringify(fixture),
        }));
        await page.goto(baseUrl);
        await page.waitForFunction(() =>
          !(document.getElementById("m4-preview-body")?.textContent ?? "").includes("Loading the M4 economy"));
        await page.locator("#chapter-m4 > summary").click();
        if (variant === "consistent") {
          expect(await page.locator("#spotlight-tick").isEnabled()).toBe(true);
          expect(await page.locator("#spotlight-tick").getAttribute("max")).toBe(String(samples.length - 1));
          expect(await page.locator('[data-spotlight="outputProduced"]').count()).toBe(1);
          expect(await page.locator("#m4-preview-body svg").count()).toBeGreaterThan(0);
        } else {
          expect(await page.locator("#m4-preview-body").innerText())
            .toContain(`M4 complete history total mismatch: ${variant}`);
          expect(await page.locator("#m4-preview-body svg").count()).toBe(0);
          expect(await page.locator("#spotlight-tick").isDisabled()).toBe(true);
          expect(await page.locator("#spotlight-metrics [data-spotlight]").count()).toBe(0);
        }
      } finally { await page.close(); }
    }, 60_000,
  );

  it("accepts valid sparse M4 samples without requiring equality with whole-run flows", async () => {
    const page = await browser.newPage();
    try {
      const preview = artifact();
      const sparse = { ...preview, samples: preview.samples.filter((_, index) => index % 2 === 0) };
      expect(sparse.samples.length).toBeLessThan(preview.samples.length);
      expect(sparse.samples.reduce((sum, sample) => sum + sample.grossWagesPaid, 0))
        .toBeLessThan(preview.totals.grossWagesPaid);
      await page.route("**/m4-preview.json", route => route.fulfill({
        status: 200, contentType: "application/json", body: JSON.stringify(sparse),
      }));
      await page.goto(baseUrl);
      await page.waitForFunction(() =>
        !(document.getElementById("m4-preview-body")?.textContent ?? "").includes("Loading the M4 economy"));
      expect(await page.locator("#spotlight-tick").isEnabled()).toBe(true);
      expect(await page.locator("#spotlight-tick").getAttribute("max")).toBe(String(sparse.samples.length - 1));
      await page.locator("#chapter-m4 > summary").click();
      expect(await page.locator(".m4-chart").count()).toBeGreaterThan(0);
    } finally { await page.close(); }
  }, 60_000);

  it("does not invent endpoints for an empty validated recording", async () => {
    const page = await pageAt("?m4=m4-preview-empty.json", 1280, false);
    try {
      expect(await page.locator("#m4-run-summary").innerText()).not.toContain("Observed endpoints");
      expect(await page.locator("#spotlight-tick").isDisabled()).toBe(true);
    } finally { await page.close(); }
  }, 60_000);

  it("fails closed in the showcase when the selected saved run is invalid", async () => {
    const page = await pageAt("?m4=m4-preview-wrong.json", 1280, false);
    try {
      expect(await page.locator("#spotlight-tick").isDisabled()).toBe(true);
      expect(await page.locator("#spotlight-readout").innerText()).toContain("could not be displayed");
      expect(await page.locator("#spotlight-metrics").innerText()).toContain("No verified sampled values");
      expect(await page.locator('[data-spotlight="outputProduced"]').count()).toBe(0);
    } finally { await page.close(); }
  }, 60_000);

  it("opens chapters from deep links without forcing all other chapters open", async () => {
    const page = await pageAt("#m1-preview", 1280, false);
    try {
      expect(await page.locator("#chapter-m1").evaluate(node => (node as HTMLDetailsElement).open)).toBe(true);
      expect(await page.locator("#chapter-m4").evaluate(node => (node as HTMLDetailsElement).open)).toBe(false);
      expect(await page.locator("#m1-preview").isVisible()).toBe(true);
    } finally { await page.close(); }
  }, 60_000);

  it.each(["m3", "m4"] as const)("reveals a delayed %s exact-table fragment without opening other chapters", async mode => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/" + mode + "-preview.json", async route => {
      await gate;
      await route.continue();
    });
    try {
      await page.goto(baseUrl + "#" + mode + "-table", { waitUntil: "domcontentloaded" });
      expect(await page.locator("#" + mode + "-table").count()).toBe(0);
      expect(await page.locator("details.chapter[open]").count()).toBe(0);
      release();
      await page.waitForFunction(mode => {
        const table = document.getElementById(mode + "-table");
        const chapter = document.getElementById("chapter-" + mode) as HTMLDetailsElement | null;
        if (!table || !chapter?.open) return false;
        const rect = table.getBoundingClientRect();
        return rect.bottom > 0 && rect.top < window.innerHeight;
      }, mode);
      expect(await page.locator("details.chapter[open]").count()).toBe(1);
      expect(await page.locator("#" + mode + "-table").isVisible()).toBe(true);
    } finally { release(); await page.close(); }
  }, 60_000);

  it("ignores malformed and superseded fragments, then handles an encoded static link", async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/m4-preview.json", async route => {
      await gate;
      await route.continue();
    });
    try {
      await page.goto(baseUrl + "#%E0%A4%A", { waitUntil: "domcontentloaded" });
      expect(await page.locator("details.chapter[open]").count()).toBe(0);
      await page.evaluate(() => { location.hash = "#m4-table"; });
      await page.evaluate(() => { location.hash = "#unknown-chapter-target"; });
      release();
      await page.locator("#m4-table").waitFor({ state: "attached" });
      expect(await page.locator("details.chapter[open]").count()).toBe(0);
      await page.evaluate(() => { location.hash = "#%6d1-preview"; });
      await page.waitForFunction(() => (document.getElementById("chapter-m1") as HTMLDetailsElement).open);
      expect(await page.locator("details.chapter[open]").count()).toBe(1);
      expect(await page.locator("#m1-preview").isVisible()).toBe(true);
      expect(errors).toEqual([]);
    } finally { release(); await page.close(); }
  }, 60_000);

  it("renders three explanatory groups covering output, employment/needs, and inventory/capital with unlike units split", async () => {
    const page = await pageAt();
    try {
      expect(await page.locator(".m4-visual-group").count()).toBe(3);
      expect(await page.locator(".m4-chart").count()).toBe(5);
      const text = await page.locator("#m4-preview-body").innerText();
      for (const token of ["Output produced", "Gross wages paid", "Household purchases", "Production", "Work and needs", "Stocks and capital"]) {
        expect(text).toContain(token);
      }
      const preview = artifact();
      expect(text).toContain(preview.region.currencyCode);
      expect(text).toContain(preview.region.workerUnitLabel);
      expect(text).toContain(preview.region.capitalUnitLabel);
      expect(await page.locator("#m4-table tbody tr").count()).toBe(preview.samples.length);
      for (const svg of await page.locator(".m4-chart").all()) {
        expect((await svg.getAttribute("aria-label"))?.length ?? 0).toBeGreaterThan(35);
      }
    } finally { await page.close(); }
  }, 60_000);

  it("keeps every sampled artifact value available verbatim alongside the readable rounded display", async () => {
    const page = await pageAt();
    try {
      const preview = artifact();
      const fields = ["outputProduced", "employedWorkers", "grossWagesPaid", "essentialCoverage", "foodInventory", "installedCapital"] as const;
      for (const field of fields) {
        const exactValues = page.locator(`.m4-exact[data-field="${field}"]`);
        expect(await exactValues.count()).toBe(preview.samples.length);
        for (const [index, sample] of preview.samples.entries()) {
          const prefix = field === "essentialCoverage" ? "exact ratio " : "exact ";
          expect(await exactValues.nth(index).innerText()).toBe(`${prefix}${String(sample[field])}`);
        }
      }

      const tickFive = preview.samples.find(sample => sample.tick === 5);
      expect(tickFive).toBeDefined();
      const highPrecisionOutput = String(tickFive!.outputProduced);
      expect(highPrecisionOutput.split(".")[1]?.length ?? 0).toBeGreaterThan(4);
      expect(await page.locator("#m4-table").innerText()).toContain(highPrecisionOutput);
    } finally { await page.close(); }
  }, 60_000);

  it.each([1280, 360])("is readable without whole-page horizontal overflow at %ipx", async width => {
    const page = await pageAt("", width);
    try {
      expect(await page.locator("#m4-preview").isVisible()).toBe(true);
      expect(await page.locator(".m4-visual-group").first().isVisible()).toBe(true);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(1);
      const heading = await page.locator("#m4-heading").boundingBox();
      expect(heading).not.toBeNull();
      expect(heading!.x + heading!.width).toBeLessThanOrEqual(width + 1);
    } finally { await page.close(); }
  }, 60_000);

  it("shows an explicit empty state rather than an empty chart shell", async () => {
    const page = await pageAt("?m4=m4-preview-empty.json");
    try {
      const text = await page.locator("#m4-preview-body").innerText();
      expect(text).toContain("M4 preview empty");
      expect(text).toContain("No values are invented");
      expect(await page.locator(".m4-chart").count()).toBe(0);
    } finally { await page.close(); }
  }, 60_000);

  it("distinguishes unavailable, malformed JSON, malformed shape, and partial-malformation states", async () => {
    for (const [query, expected] of [
      ["?m4=missing-preview.json", "M4 preview unavailable"],
      ["?m4=m4-preview-malformed.json", "M4 preview error"],
      ["?m4=m4-preview-wrong.json", "M4 preview error"],
      ["?m4=m4-preview-missing-ticks.json", "M4 preview error"],
      ["?m4=m4-preview-missing-food-name.json", "M4 preview error"],
    ] as const) {
      const page = await pageAt(query);
      try {
        const text = await page.locator("#m4-preview-body").innerText();
        expect(text).toContain(expected);
        expect(text).not.toContain("undefined");
        expect(await page.locator(".m4-chart").count()).toBe(0);
      } finally { await page.close(); }
    }
  }, 60_000);

  it("preserves the selected M3 provenance when an unrelated M4 fetch fails late", async () => {
    const page = await browser.newPage();
    let releaseM4: (() => void) | undefined;
    const delayedM4 = new Promise<void>(resolve => { releaseM4 = resolve; });
    await page.route("**/m4-preview.json", async route => {
      await delayedM4;
      await route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
    });
    try {
      // M3 can load and become the active showcase while the independent M4
      // request is still outstanding. Failing M4 must not rewrite M3's status.
      await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
      await page.locator("#showcase-milestone").selectOption("m3");
      await page.waitForFunction(() =>
        (document.getElementById("m4-run-summary")?.textContent ?? "").startsWith("Selected market:")
      );
      const selectedSummary = await page.locator("#m4-run-summary").innerText();
      expect(await page.locator('#spotlight-metrics [data-spotlight="sellerNetPrice"]').count()).toBe(1);

      releaseM4?.();
      await page.waitForFunction(() =>
        (document.getElementById("m4-preview-body")?.textContent ?? "").includes("M4 preview unavailable")
      );
      expect(await page.locator("#m4-run-summary").innerText()).toBe(selectedSummary);
      expect(await page.locator('#spotlight-metrics [data-spotlight="sellerNetPrice"]').count()).toBe(1);
      expect(await page.locator("#showcase-milestone").inputValue()).toBe("m3");
    } finally {
      releaseM4?.();
      await page.close();
    }
  }, 60_000);

  it("keeps plain-English causal and one-way-observation copy in the published page", () => {
    const html = readFileSync(path.join(docsDir, "research.html"), "utf8");
    for (const phrase of ["Phase&nbsp;2", "Phase&nbsp;3", "Phase&nbsp;5", "Phase&nbsp;8", "Phase&nbsp;9", "Phase&nbsp;12", "Phase&nbsp;15", "one-way observation", "does not control the simulation"]) {
      expect(html).toContain(phrase);
    }
    expect(html).not.toContain("activity falls to zero");
    expect(html).toContain("The run length and observed outcomes below come from the selected validated artifact");
    expect(html).toContain('id="m4-run-summary"');
  });
});
