import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";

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

it("autoplays, pauses on manual controls and wraps the recording at 4×", async () => {
  await openPage(1280, async page => {
    // Advance the clock deterministically, independent of how long Chromium takes to load assets.
    await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
    await page.clock.pauseAt(new Date("2026-01-01T00:01:00Z"));
    await page.goto(root);
    const run = page.locator("#run");
    const seek = page.locator('input#seek[type="range"]');
    const check = async (turn: number, playing: boolean) => {
      expect(await page.locator("#turn").innerText()).toBe(String(turn));
      expect(await seek.inputValue()).toBe(String(turn));
      expect(await run.getAttribute("aria-pressed")).toBe(String(playing));
    };

    await check(1, true);
    expect(await seek.getAttribute("min")).toBe("1");
    expect(await seek.getAttribute("max")).toBe("300");
    await page.clock.runFor(1600);
    await check(2, true);
    await run.click();
    await page.clock.runFor(3200);
    await check(2, false);
    await run.click();
    await page.locator("#step").press("Enter");
    await check(3, false);
    await run.click();
    await page.locator("#back").click();
    await check(2, false);
    await run.click();
    await page.locator("#rewind").click();
    await check(1, false);
    await run.click();
    await page.locator("#speed-4").click();
    expect(await page.locator("#speed-4").getAttribute("aria-pressed")).toBe("true");
    await seek.press("End");
    await check(300, false);
    await run.click();
    await page.clock.runFor(400);
    await check(1, true);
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
    await page.goto(root);
    await page.locator("#seek").press("End");
    await click("rewind");
    expect(await html.getAttribute("lang")).toBe("en");
    expect(await page.locator("#send, #gold, #quantity, #reset, #results").count()).toBe(0);
    expect(await page.locator("svg#history, #history svg").first().isVisible()).toBe(true);
    await click("city-capital");
    await click("good-food");
    expect(await name.innerText()).toContain("Highcourt");
    expect(await price.innerText()).toContain("1.97");
    expect(await page.locator("#flow-forest").getAttribute("class")).toContain("reverse");
    expect(await page.locator("#flow-farm").isVisible()).toBe(true);
    expect(await page.locator("#exchange").innerText()).toContain("47.5");
    await click("metric-stock");
    expect(await page.locator("#cell-capital-food").innerText()).toBe("0.0");
    await click("metric-traded");
    expect(await page.locator("#cell-capital-food").innerText()).toBe("9.5");
    await click("metric-price");
    await page.locator("#history .plot").click();
    expect(Number(await page.locator("#turn").innerText())).toBeGreaterThan(145);
    expect(await page.locator("#run").getAttribute("aria-pressed")).toBe("false");
    await click("rewind");
    await click("step");
    expect(await price.innerText()).toContain("2.01");
    await click("back");
    await fits();

    await click("city-forest");
    await click("good-tools");
    expect(await page.locator("#city-forest").getAttribute("aria-pressed")).toBe("true");
    expect(await name.innerText()).toContain("Pinewood");
    expect(await price.innerText()).toContain("11.00");
    await click("city-capital");
    await click("cell-forest-wood");
    expect(await name.innerText()).toContain("Pinewood");
    expect(await price.innerText()).toContain("0.90");
    expect(await page.locator("#flow-farm").isVisible()).toBe(false);
    await page.locator("#seek").press("End");
    expect(await price.innerText()).toContain("0.17");

    await click("zoom-in");
    expect(await page.locator("#zoom-out").isEnabled()).toBe(true);
    await click("center");
    expect(await page.locator("#zoom-out").isDisabled()).toBe(true);
    await click("lang-ru");
    expect(await html.getAttribute("lang")).toBe("ru");
    expect(await name.innerText()).toMatch(/[А-Яа-я]/);
    await fits();
    await page.reload();
    expect(await html.getAttribute("lang")).toBe("ru");
    expect(await page.locator("#run").getAttribute("aria-pressed")).toBe("true");
    await click("run");
    await click("lang-en");
    expect(await html.getAttribute("lang")).toBe("en");
    await click("info");
    expect(await page.locator("dialog").innerText()).toContain("300 turns");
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
