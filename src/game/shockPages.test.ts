import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { build } from "vite";
import { generateWorld } from "./geography";
import { createSupplyShockComparison } from "./shockComparison";
import type { SupplyShock } from "./valley";

const root = "https://example.test/trade_simulation/";
let browser: Browser;
let script: string;

// Same entries, target and inline-worker mechanism as build.mjs. Do not
// overwrite docs/play/trade.js: other tests exercise the checked-in artifact.
async function bundle(entry: string, define = {}) {
  const result = await build({
    configFile: false, define,
    build: {
      lib: { entry: "src/game/" + entry + ".ts", name: "Tradecraft", formats: ["iife"] },
      write: false, minify: entry === "worker", target: "es2022",
    },
  });
  const output = (Array.isArray(result) ? result[0] : result) as {
    output: { type: string; code?: string }[];
  };
  const chunk = output.output.find(item => item.type === "chunk");
  if (!chunk?.code) throw Error("Missing atlas bundle");
  return chunk.code;
}

beforeAll(async () => {
  const worker = await bundle("worker");
  script = await bundle("main", { VALLEY_WORKER: JSON.stringify(worker) });
  browser = await chromium.launch({ args: ["--no-sandbox"] });
}, 120_000);
afterAll(async () => { await browser?.close(); });

async function turn(page: Page, n: number) {
  await page.locator(`#turn:text-is("${n}")`).waitFor({ timeout: 15_000 });
  expect(await page.locator("#seek").inputValue()).toBe(String(n));
}

it.each([1280, 390])("renders the actual paired shock and retained turns at %ipx", async width => {
  const page = await browser.newPage({ viewport: { width, height: 844 } });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      const name = url.pathname.slice(new URL(root).pathname.length) || "index.html";
      if (url.href.startsWith(root) && name === "play/trade.js")
        return route.fulfill({ contentType: "application/javascript", body: script });
      if (url.href.startsWith(root) && /^(play\/)?[\w-]+\.[\w]+$/.test(name)) {
        const path = fileURLToPath(new URL("../../docs/" + name, import.meta.url));
        if (existsSync(path)) return route.fulfill({ path });
      }
      errors.push(url.href);
      return route.fulfill({ status: 404 });
    });
    await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
    await page.clock.pauseAt(new Date("2026-01-01T00:01:00Z"));
    await page.goto(root);
    await turn(page, 1);
    const panel = page.locator("#shock-panel");
    expect(await panel.isVisible()).toBe(false);
    await page.locator("#seed").click();
    await page.locator("#seed-input").fill("42");
    await page.locator("#start-shock").click();
    await turn(page, 1);
    await panel.waitFor({ state: "visible" });
    expect(page.workers().length).toBeGreaterThan(0);

    const land = generateWorld(42);
    const town = land.towns.find(t => !t.frontier)!;
    const shock: SupplyShock = { city: town.id, good: "grain", startTurn: 12, endTurnExclusive: 24, capacityFactor: .1 };
    const next = createSupplyShockComparison(land, shock);
    const expected = Array.from({ length: 25 }, () => next());
    let difference = false;
    async function check(n: number, ru = false) {
      const row = expected[n - 1]!;
      const format = (v: number, digits = 1) => ru ? v.toFixed(digits).replace(".", ",") : v.toFixed(digits);
      const values = (v: typeof row.control) => [
        v.price === null ? "—" : format(v.price, 2), format(v.produced), format(v.imported),
        format(v.exported), v.partners.map(id => {
          const t = land.towns.find(t => t.id === id);
          return t ? (ru ? t.name.ru : t.name.en) : id;
        }).join(", ") || "—", String(v.population), (v.netMigration > 0 ? "+" : "") + v.netMigration,
      ];
      expect(await panel.locator("tbody tr").count()).toBe(7);
      const actual = await panel.locator("tbody tr").evaluateAll(rows =>
        rows.map(row => Array.from(row.querySelectorAll("td"), cell => cell.textContent)));
      const control = values(row.control), experiment = values(row.experiment);
      expect(actual).toEqual(control.map((v, i) => [v, experiment[i]]));
      expect(await panel.locator("h3").innerText()).toContain(ru ? town.name.ru : town.name.en);
      const phase = n < 12 ? (ru ? "До шока" : "Before disruption") :
        n < 24 ? (ru ? "Шок действует" : "Disruption active") :
          (ru ? "Шок завершён; восстановление не гарантировано" : "Disruption ended; recovery not assumed");
      expect(await panel.innerText()).toContain((ru ? "Ход " : "Turn ") + n + " · " + phase);
      if (n < 12) expect(control).toEqual(experiment);
      if (n >= 12 && n < 24) difference ||= control[1] !== experiment[1];
    }
    await check(1);
    await page.locator("#speed-4").click();
    for (let n = 2; n <= 25; n++) {
      await page.clock.runFor(250);
      await turn(page, n);
      await check(n);
    }
    expect(difference).toBe(true);
    await page.locator("#run").click();
    expect(await page.locator("#run").getAttribute("aria-pressed")).toBe("false");
    await page.clock.runFor(1000);
    await turn(page, 25);
    await page.locator("#back").click();
    await turn(page, 24);
    await check(24);
    await page.locator("#back").click();
    await turn(page, 23);
    await check(23);
    await page.locator("#lang-ru").click();
    await check(23, true);
    expect(await page.locator("html").getAttribute("lang")).toBe("ru");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.locator("#rewind").click();
    await turn(page, 1);
    await check(1, true);
    await page.locator("#seed").click();
    await page.locator("#seed-input").fill("42");
    await page.locator("#start-seed").click();
    await turn(page, 1);
    expect(await panel.isVisible()).toBe(false);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}, 120_000);
