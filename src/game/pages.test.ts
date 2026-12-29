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

it.each([1280, 390])("plays, saves and resets a trade at %ipx", async width => {
  await openPage(width, async page => {
    const click = (id: string) => page.locator("#" + id).click();
    const gold = async () => Number((await page.locator("#gold").innerText()).replace(/[\s,]/g, ""));
    const fits = async () => expect(await page.evaluate(async () => {
      await document.fonts.ready;
      const table = document.querySelector("#table")!;
      return document.documentElement.scrollWidth <= window.innerWidth && table.scrollWidth <= table.clientWidth;
    })).toBe(true);

    await page.goto(root);
    expect(await page.locator("html").getAttribute("lang")).toBe("ru");
    expect(await page.locator(".valley").evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    expect(await gold()).toBe(1000);
    await fits();
    await click("send");
    expect(await gold()).toBe(800);
    await page.reload();
    expect(await gold()).toBe(800);
    expect(await page.locator(".caravan").count()).toBe(1);
    await click("step");
    expect(await gold()).toBe(1080);
    expect(await page.locator(".caravan").count()).toBe(0);
    await click("tab-log");
    const receipt = await page.locator(".receipts tbody td").allTextContents();
    expect(receipt.slice(-3)).toEqual(["200", "280", "+80"]);
    await fits();

    await click("reset");
    expect(await page.locator("dialog").isVisible()).toBe(true);
    await page.keyboard.press("Escape");
    expect(await gold()).toBe(1080);
    await click("reset");
    await click("cancel");
    expect(await gold()).toBe(1080);
    await click("reset");
    await click("confirm");
    expect(await gold()).toBe(1000);
    await click("city-forest");
    await click("to-forge");
    await click("good-wood");
    expect(await page.locator("#city-forest").getAttribute("aria-pressed")).toBe("true");
    const russian = await page.locator("#send").innerText();
    await click("lang");
    expect(await page.locator("html").getAttribute("lang")).toBe("en");
    expect(await page.locator("#send").innerText()).not.toBe(russian);
    await fits();
    await click("send");
    expect(await gold()).toBe(660); // 20 wood at 13 plus 4 freight per unit
    await page.locator('#tabs a[href="./research.html"]').click();
    await page.waitForURL(root + "research.html");
    await page.locator("#showcase-title").waitFor();
  });
}, 30_000);

it("keeps a rejected order unfunded, steps by keyboard and stops at the deadline", async () => {
  await openPage(320, async page => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(root);
    await page.locator("#quantity").fill("51");
    expect(await page.locator("#send").isDisabled()).toBe(true);
    await page.locator("#max").press("Enter");
    expect(await page.locator("#quantity").inputValue()).toBe("50");
    await page.locator("#send").press("Space");
    expect(await page.locator("#gold").textContent()).toBe("500");
    expect(await page.locator("#send").isDisabled()).toBe(true);
    await page.locator("#step").press("Enter");
    expect(await page.locator(".receipts tbody tr").count()).toBe(1);
    expect(await page.locator("#table").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.locator("#zoom-in").click();
    expect(await page.locator("#zoom-out").isEnabled()).toBe(true);
    await page.locator("#center").click();
    expect(await page.locator("#zoom-out").isDisabled()).toBe(true);
    for (let day = 2; day < 30; day++) await page.locator("#step").press("Enter");
    expect(await page.locator("dialog").isVisible()).toBe(true);
    await page.keyboard.press("Escape");
    expect(await page.locator("#step").isDisabled()).toBe(true);
    expect(await page.locator("#run").isDisabled()).toBe(true);
    expect(await page.locator("#results").isVisible()).toBe(true);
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
