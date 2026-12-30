import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { maxSeed } from "./model";
import { createSimulation } from "./simulation";

const root = "https://example.test/trade_simulation/";
let browser: Browser;
beforeAll(async () => { browser = await chromium.launch({ args: ["--no-sandbox"] }); }, 60_000);
afterAll(async () => { await browser?.close(); });

// Serve the checked-in Pages files, with no origin-root or network fallback.
async function openPage(width: number, run: (page: Page) => Promise<void>) {
  const page = await browser.newPage({ viewport: { width, height: 844 } });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(5000);
  try {
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      const name = url.pathname.slice(new URL(root).pathname.length) || "index.html";
      if (url.href.startsWith(root) && /^(play\/)?[\w-]+\.[\w]+$/.test(name)) {
        const path = fileURLToPath(new URL("../../docs/" + name, import.meta.url));
        if (existsSync(path)) return route.fulfill({ path });
      }
      errors.push(url.href);
      return route.fulfill({ status: 404 });
    });
    await run(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
}

// Control only the page's interval. The real worker completes asynchronously
// and the page must display its reply before we advance the clock again.
async function waitForTurn(page: Page, turn: number) {
  await page.locator(`#turn:text-is("${turn}")`).waitFor();
  expect(await page.locator('input#seek[type="range"]').inputValue()).toBe(String(turn));
}

async function openAtlas(page: Page) {
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  await page.clock.pauseAt(new Date("2026-01-01T00:01:00Z"));
  await page.goto(root);
  await waitForTurn(page, 1);
  expect(page.workers().length).toBeGreaterThan(0);
  expect(await page.locator("#run").getAttribute("aria-pressed")).toBe("true");
}

async function startSeed(page: Page, seed: number) {
  await page.locator("#seed").click();
  await page.locator("#seed-input").fill(String(seed));
  await page.locator("#start-seed").click();
  await waitForTurn(page, 1);
  expect(await page.locator("#seed-value").textContent()).toBe(String(seed));
  expect(await page.locator("#run").getAttribute("aria-pressed")).toBe("true");
}

it("autoplays the live worker, pauses for inspection and steps past the latest turn", async () => {
  await openPage(1280, async page => {
    await openAtlas(page);
    const run = page.locator("#run");
    const seek = page.locator("#seek");
    const check = async (turn: number, playing: boolean) => {
      await waitForTurn(page, turn);
      expect(await run.getAttribute("aria-pressed")).toBe(String(playing));
    };

    expect(await seek.getAttribute("min")).toBe("1");
    expect(await seek.getAttribute("max")).toBe("1");
    await page.clock.runFor(1000);
    await check(2, true);
    await run.click();
    await page.clock.runFor(3000);
    await check(2, false);
    await page.locator("#step").press("Enter");
    await check(3, false);
    expect(await seek.getAttribute("max")).toBe("3");
    await run.click();
    await page.locator("#back").click();
    await check(2, false);
    await page.locator("#rewind").click();
    await check(1, false);
    await seek.press("End");
    await check(3, false);
    await page.locator("#speed-4").click();
    expect(await page.locator("#speed-4").getAttribute("aria-pressed")).toBe("true");
    await run.click();
    await page.clock.runFor(250);
    await check(4, true);
    await page.locator("#speed-16").click();
    await page.clock.runFor(63);
    await check(5, true);
    await run.click();
    await page.locator("#history .plot").click();
    await check(3, false);
    expect(await seek.getAttribute("max")).toBe("5");
  });
}, 30_000);

it("validates the seed, restarts reproducibly and chooses fresh worlds on random and reload", async () => {
  await openPage(1280, async page => {
    await openAtlas(page);
    const seed = page.locator("#seed-value");
    const firstSeed = await seed.textContent();
    expect(firstSeed).toMatch(/^\d+$/);
    await page.clock.runFor(1000);
    await waitForTurn(page, 2);
    await page.locator("#seed").click();
    await page.locator("#seed-input").fill(String(maxSeed + 1));
    await page.locator("#seed-input").press("Enter");
    expect(await page.locator("dialog").isVisible()).toBe(true);
    await page.clock.runFor(2000);
    await waitForTurn(page, 2);
    expect(await seed.textContent()).toBe(firstSeed);
    await page.keyboard.press("Escape");

    await startSeed(page, 42);
    await page.clock.runFor(1000);
    await waitForTurn(page, 2);
    const table = page.locator("#table");
    const secondTurn = await table.innerText();
    await startSeed(page, 42);
    expect(await page.locator("#seek").getAttribute("max")).toBe("1");
    await page.clock.runFor(1000);
    await waitForTurn(page, 2);
    expect(await table.innerText()).toBe(secondTurn);

    await page.locator("#seed").click();
    await page.locator("#random").click();
    await waitForTurn(page, 1);
    expect(await seed.textContent()).toMatch(/^\d+$/);
    expect(await seed.textContent()).not.toBe("42");
    expect(await page.locator("#run").getAttribute("aria-pressed")).toBe("true");
    await page.reload();
    await waitForTurn(page, 1);
    expect(await seed.textContent()).toMatch(/^\d+$/);
    expect(await seed.textContent()).not.toBe(firstSeed);
  });
}, 30_000);

it.each([1280, 390])("links the map, price history and market table at %ipx", async width => {
  await openPage(width, async page => {
    const click = (id: string) => page.locator("#" + id).click();
    const fits = async () => expect(await page.evaluate(async () => {
      await document.fonts.ready;
      return document.documentElement.scrollWidth <= window.innerWidth;
    })).toBe(true);
    const price = page.locator("#price");
    const name = page.locator("#city-name");
    const html = page.locator("html");
    const advance = createSimulation(42);
    const first = advance();
    const second = advance();
    await openAtlas(page);
    await page.clock.runFor(1000);
    await waitForTurn(page, 2);
    await startSeed(page, 42);
    await page.clock.runFor(1000);
    await waitForTurn(page, 2);
    await click("rewind");
    await waitForTurn(page, 1);
    expect(await html.getAttribute("lang")).toBe("en");
    expect(await page.locator("#send, #gold, #quantity, #reset, #results").count()).toBe(0);
    expect(await page.locator("svg#history, #history svg").first().isVisible()).toBe(true);
    await click("city-capital");
    await click("good-food");
    expect(await name.innerText()).toContain("Highcourt");
    const food = first.markets.capital.food;
    expect(await price.innerText()).toBe(food.price.toFixed(2));
    expect(await page.locator("#exchange").innerText()).toContain(food.imported.toFixed(1));
    for (const city of ["farm", "forest", "forge"] as const) {
      const { imported, exported } = first.markets[city].food;
      const road = page.locator("#flow-" + city);
      expect(await road.isVisible()).toBe(imported !== exported);
      if (imported !== exported) {
        expect(await road.evaluate(el => el.classList.contains("reverse"))).toBe(imported > exported);
      }
    }
    for (const metric of ["stock", "traded", "produced"] as const) {
      await click("metric-" + metric);
      expect(await page.locator("#cell-capital-food").innerText()).toBe(food[metric].toFixed(1));
    }
    await click("metric-price");
    expect(await page.locator("#run").getAttribute("aria-pressed")).toBe("false");
    await click("step");
    expect(await price.innerText()).toBe(second.markets.capital.food.price.toFixed(2));
    await click("back");
    await fits();

    await click("city-forest");
    await click("good-tools");
    expect(await page.locator("#city-forest").getAttribute("aria-pressed")).toBe("true");
    expect(await name.innerText()).toContain("Pinewood");
    expect(await price.innerText()).toBe(first.markets.forest.tools.price.toFixed(2));
    await click("city-capital");
    await click("cell-forest-wood");
    expect(await name.innerText()).toContain("Pinewood");
    expect(await price.innerText()).toBe(first.markets.forest.wood.price.toFixed(2));
    await page.locator("#seek").press("End");
    expect(await price.innerText()).toBe(second.markets.forest.wood.price.toFixed(2));

    await click("zoom-in");
    expect(await page.locator("#zoom-out").isEnabled()).toBe(true);
    await click("center");
    expect(await page.locator("#zoom-out").isDisabled()).toBe(true);
    await click("lang-ru");
    expect(await html.getAttribute("lang")).toBe("ru");
    expect(await name.innerText()).toMatch(/[А-Яа-я]/);
    await fits();
    await page.reload();
    await waitForTurn(page, 1);
    expect(await html.getAttribute("lang")).toBe("ru");
    expect(await page.locator("#run").getAttribute("aria-pressed")).toBe("true");
    await click("run");
    await click("lang-en");
    expect(await html.getAttribute("lang")).toBe("en");
    await click("info");
    expect(await page.locator("dialog").innerText()).toContain("TypeScript");
    await page.keyboard.press("Escape");
    expect(await page.locator("#run").getAttribute("aria-pressed")).toBe("false");
    await page.locator('a[href="./research.html"]:visible').first().click();
    await page.waitForURL(root + "research.html");
    await page.locator("#showcase-title").waitFor();
  });
}, 30_000);

it.each(["?m4=x", "#chapter-m3"])("keeps the original viewer deep link %s", async suffix => {
  await openPage(1280, async page => {
    await page.goto(root + suffix, { waitUntil: "commit" });
    await page.waitForURL(root + "research.html" + suffix);
    await page.locator("#showcase-title").waitFor();
    if (suffix === "#chapter-m3") await page.locator("#m3-heading").waitFor();
  });
});
