import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, it } from "vitest";
import { generateWorld } from "./geography";
import { goods, maxSeed, type Frame, type Good } from "./model";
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
  page.setDefaultNavigationTimeout(10_000);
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
  await page.locator(`#turn:text-is("${turn}")`).waitFor({ timeout: 10_000 });
  expect(await page.locator('input#seek[type="range"]').inputValue()).toBe(String(turn));
}

async function checkTowns(page: Page, seed: number) {
  const { towns } = generateWorld(seed);
  const founders = towns.filter(t => !t.frontier);
  expect(await page.locator("#markers .pin:visible").count()).toBe(founders.length);
  expect(await page.locator("#table tbody tr:visible").count()).toBe(founders.length);
  expect(await page.locator("#market-count").innerText()).toBe(String(founders.length));
  for (const { id, name, frontier } of towns) {
    expect(await page.locator("#city-" + id).isVisible()).toBe(!frontier);
    const row = page.locator("#row-" + id);
    expect(await row.isVisible()).toBe(!frontier);
    if (!frontier) expect(await row.textContent()).toContain(name.en);
  }
}

async function checkCargo(page: Page, frame: Frame, good: Good) {
  const expected = frame.cargo.filter(c => c.good === good).map(c => c.from + ">" + c.to);
  const actual = await page.locator("#roads g.active[data-from][data-to]").evaluateAll(groups =>
    groups.map(g => g.getAttribute("data-from") + ">" + g.getAttribute("data-to")));
  expect(actual.sort()).toEqual([...new Set(expected)].sort());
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
    await checkTowns(page, Number(firstSeed));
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
    await checkTowns(page, 42);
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
    await checkTowns(page, Number(await seed.textContent()));
    expect(await page.locator("#run").getAttribute("aria-pressed")).toBe("true");
    await page.reload();
    await waitForTurn(page, 1);
    expect(await seed.textContent()).toMatch(/^\d+$/);
    expect(await seed.textContent()).not.toBe(firstSeed);
  });
}, 50_000);

it("keeps the worker and the source on the same routes past the first 100 turns", async () => {
  await openPage(1280, async page => {
    await openAtlas(page);
    // Compare discrete decisions. Native exp can vary in the final bit of a price.
    const observed = await page.evaluate(async url => {
      const worker = new Worker(url);
      const log: string[][] = [];
      try {
        return await new Promise<string[][]>((resolve, reject) => {
          worker.onerror = event => reject(Error(event.message));
          worker.onmessage = ({ data }: MessageEvent<Frame>) => {
            log.push(data.cargo.map(c => [c.from,c.to,c.good].join("/")).sort());
            if (data.turn === 120) resolve(log);
            else worker.postMessage(null);
          };
          worker.postMessage(42);
        });
      } finally {
        worker.terminate();
      }
    }, page.workers()[0]!.url());
    const next = createSimulation(42);
    expect(observed).toHaveLength(120);
    for (const shipments of observed) {
      const expected = next();
      expect(shipments, "Turn " + expected.turn).toEqual(
        expected.cargo.map(c => [c.from,c.to,c.good].join("/")).sort());
    }
  });
}, 60_000);

it("revisits a founding, its migration and road without leaking them into earlier turns", async () => {
  const world = generateWorld(42);
  const advance = createSimulation(42, world);
  let first = advance();
  while (first.turn < 96 && !first.events.some(e => e.kind === "founding")) first = advance();
  const founding = first.events.find(e => e.kind === "founding");
  if (!founding) throw Error("Seed 42 has no founding in its first two years");
  const { from, to, people } = founding;
  const destination = world.towns.find(t => t.id === to)!;
  expect(destination.frontier).toBe(true);
  const route = world.roads.findIndex(r =>
    (r.from === from && r.to === to) || (r.from === to && r.to === from));
  expect(first.roadCapacity[route]).toBeGreaterThan(0);
  const points = world.roads[route]!.points;
  await openPage(1280, async page => {
    await openAtlas(page);
    await startSeed(page, 42);
    const pin = page.locator("#city-" + to);
    const row = page.locator("#row-" + to);
    const road = page.locator("#flow-" + route);
    const layer = page.locator("#layer");
    const entry = page.locator(`#entries [data-event="founding"][data-focus="${to}"]`);
    const migrants = page.locator(`.migration[data-from="${from}"][data-to="${to}"]`);
    // Sample the base artwork separately from the infrastructure overlay.
    const surface = () => page.locator("canvas.valley").evaluate((el, point) => {
      const canvas = el as HTMLCanvasElement;
      const x = Math.round(point.x * canvas.width / 1672);
      const y = Math.round(point.y * canvas.height / 941);
      return [...canvas.getContext("2d")!.getImageData(x-4, y-4, 9, 9).data];
    }, points[Math.floor(points.length/2)]!);
    await layer.selectOption("infrastructure");
    expect(await pin.isVisible()).toBe(false);
    expect(await row.isVisible()).toBe(false);
    expect(await road.isVisible()).toBe(false);

    // Wait for each real worker response before advancing its host timer.
    await page.locator("#speed-4").click();
    for (let turn = 2; turn < first.turn; turn++) {
      await page.clock.runFor(250);
      await waitForTurn(page, turn);
    }
    const oldSurface = await surface();
    await page.clock.runFor(250);
    await waitForTurn(page, first.turn);
    expect(await road.isVisible()).toBe(true);
    expect(Number(await road.getAttribute("data-capacity"))).toBeCloseTo(first.roadCapacity[route]!, 6);
    expect(await surface()).not.toEqual(oldSurface);
    expect(await pin.isVisible()).toBe(true);
    expect(await pin.getAttribute("data-camp")).toBe("true");
    expect(await row.isVisible()).toBe(true);
    await page.clock.runFor(250);
    await waitForTurn(page, first.turn + 1);
    await layer.selectOption("migration");
    expect(await pin.locator("small").innerText()).toBe("+" + people);
    await page.locator("#bulletin").click();
    expect(await entry.getAttribute("data-jump")).toBe(String(first.turn));
    expect(await entry.innerText()).toContain(destination.name.en);
    expect(await entry.innerText()).toContain(String(people));
    await entry.click();
    await waitForTurn(page, first.turn);
    expect(await page.locator("#run").getAttribute("aria-pressed")).toBe("false");
    expect(await layer.inputValue()).toBe("migration");
    expect(await pin.getAttribute("aria-pressed")).toBe("true");
    expect(await migrants.isVisible()).toBe(true);
    expect(await pin.locator("small").innerText()).toBe("+" + people);
    expect(await page.locator("#city-name").innerText()).toBe(destination.name.en);
    expect(await page.locator("#development").innerText()).toContain("The market opens next turn.");

    await page.locator("#back").click();
    await waitForTurn(page, first.turn - 1);
    expect(await pin.isVisible()).toBe(false);
    expect(await row.isVisible()).toBe(false);
    expect(await migrants.count()).toBe(0);
    expect(await surface()).toEqual(oldSurface);
    await page.locator("#bulletin").click();
    expect(await entry.count()).toBe(0);
    await page.keyboard.press("Escape");
    await layer.selectOption("infrastructure");
    expect(await road.isVisible()).toBe(false);
    await page.locator("#latest").click();
    await waitForTurn(page, first.turn + 1);
    expect(await pin.isVisible()).toBe(true);
    expect(await row.isVisible()).toBe(true);
    expect(await road.isVisible()).toBe(true);
  });
}, 60_000);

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
    const world = generateWorld(42);
    const founders = world.towns.filter(t => !t.frontier);
    const home = founders[0]!, neighbor = founders[1]!;
    const advance = createSimulation(42, world);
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
    const map = page.locator("#land canvas.valley");
    expect(await map.isVisible()).toBe(true);
    // Sample the painted terrain without a pixel-perfect screenshot dependency.
    expect(await map.evaluate(el => {
      const sample = document.createElement("canvas");
      const ctx = sample.getContext("2d")!;
      ctx.drawImage(el as HTMLCanvasElement, 0, 0, 16, 9);
      return new Set(new Uint32Array(ctx.getImageData(0, 0, 16, 9).data.buffer)).size;
    })).toBeGreaterThan(8);
    expect(await page.locator("#goods button[data-good]").count()).toBe(goods.length);
    await click("city-" + home.id);
    await click("good-food");
    expect(await name.innerText()).toContain(home.name.en);
    const food = first.markets[home.id]!.food;
    expect(await price.innerText()).toBe(food.price.toFixed(2));
    const exchange = await page.locator("#exchange").innerText();
    expect(exchange).toContain(food.imported.toFixed(1));
    expect(exchange).toContain(food.exported.toFixed(1));
    await checkCargo(page, first, "food");
    const layer = page.locator("#layer");
    const labels = new Set<string>();
    for (const mode of ["geography", "resources", "population", "migration", "production", "prices", "prosperity", "infrastructure", "trade"]) {
      await layer.selectOption(mode);
      expect(await layer.inputValue()).toBe(mode);
      labels.add(await page.locator("#markers").textContent() ?? "");
      const town = first.settlements[home.id]!;
      const badge = page.locator(`#city-${home.id} small`);
      if (mode === "resources") {
        expect(await page.locator("#development").isVisible()).toBe(true);
        expect(await page.locator("#development .bars").count()).toBe(9);
        expect(await page.locator("#development .progress strong").innerText()).toBe((town.works * 100).toFixed(1) + "%");
      }
      if (mode === "population") expect(await badge.innerText()).toBe(String(town.population));
      if (mode === "migration") expect(await badge.innerText()).toBe("");
      if (mode === "infrastructure") {
        const capacities = world.roads.flatMap((r,i) => first.roadCapacity[i]! > 0 && (r.from === home.id || r.to === home.id) ?
          [first.roadCapacity[i]!.toFixed(1)] : []);
        expect(await page.locator("#development section:last-child b").allInnerTexts()).toEqual(capacities);
      }
      if (mode === "production") expect(await badge.innerText()).toBe(food.produced.toFixed(1));
    }
    expect(labels.size).toBeGreaterThan(1);
    await checkCargo(page, first, "food");
    for (const metric of ["stock", "traded", "produced", "used"] as const) {
      await click("metric-" + metric);
      expect(await page.locator(`#cell-${home.id}-food`).innerText()).toBe(food[metric].toFixed(1));
    }
    await click("metric-price");
    expect(await page.locator("#run").getAttribute("aria-pressed")).toBe("false");
    await click("step");
    expect(await price.innerText()).toBe(second.markets[home.id]!.food.price.toFixed(2));
    await checkCargo(page, second, "food");
    await click("back");
    await fits();

    await click("city-" + neighbor.id);
    await click("good-tools");
    expect(await page.locator("#city-" + neighbor.id).getAttribute("aria-pressed")).toBe("true");
    expect(await name.innerText()).toContain(neighbor.name.en);
    expect(await price.innerText()).toBe(first.markets[neighbor.id]!.tools.price.toFixed(2));
    await checkCargo(page, first, "tools");
    expect(await page.locator("#chain button").evaluateAll(nodes =>
      nodes.map(n => n.getAttribute("data-good")))).toEqual(["wood", "iron", "copper", "tools", "tools", "stone"]);
    await page.locator('#chain button[data-good="iron"]').click();
    expect(await page.locator("#good-iron").getAttribute("aria-pressed")).toBe("true");
    expect(await price.innerText()).toBe(first.markets[neighbor.id]!.iron.price.toFixed(2));
    await checkCargo(page, first, "iron");
    await click("city-" + home.id);
    await click(`cell-${neighbor.id}-wood`);
    expect(await name.innerText()).toContain(neighbor.name.en);
    expect(await price.innerText()).toBe(first.markets[neighbor.id]!.wood.price.toFixed(2));
    await page.locator("#seek").press("End");
    expect(await price.innerText()).toBe(second.markets[neighbor.id]!.wood.price.toFixed(2));

    await click("zoom-in");
    expect(await page.locator("#zoom-out").isEnabled()).toBe(true);
    await click("center");
    expect(await page.locator("#zoom-out").isDisabled()).toBe(true);
    await click("lang-ru");
    expect(await html.getAttribute("lang")).toBe("ru");
    expect(await name.innerText()).toContain(neighbor.name.ru);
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
}, 50_000);

it.each(["?m4=x", "#chapter-m3"])("keeps the original viewer deep link %s", async suffix => {
  await openPage(1280, async page => {
    await page.goto(root + suffix, { waitUntil: "commit" });
    await page.waitForURL(root + "research.html" + suffix);
    await page.locator("#showcase-title").waitFor();
    if (suffix === "#chapter-m3") await page.locator("#m3-heading").waitFor();
  });
});

it("recomputes a town bookmark beyond the rolling window and retains the original founding date", async () => {
  await openPage(1120, async page => {
    await page.goto(root + "?seed=42&town=c8&turn=241&lang=ru");
    const dossier = page.locator("dialog[open] .dossier");
    await dossier.waitFor({ timeout: 55_000 });
    await waitForTurn(page, 241);
    expect(await page.locator("#town-cursor").getAttribute("min")).toBe("62");
    expect(await page.locator("#modal-title").textContent()).toBe("Каменск");
    expect(await page.locator("#founded a").getAttribute("href")).toBe("?seed=42&town=c8&turn=32&lang=ru");
    expect(await dossier.locator(".placard").innerText()).toContain("239");
    await dossier.locator('[data-series="prosperity"]').click();
    await page.locator("#town-cursor").press("End");
    await page.locator("#town-cursor").press("ArrowLeft");
    await page.locator("#town-cursor").press("ArrowLeft");
    await page.locator("#town-cursor").press("ArrowLeft");
    expect(await page.locator("#reading").textContent()).toBe("—");
    await dossier.locator('[data-filter="people"]').click();
    expect(await dossier.locator('[data-kind="trade"]:visible').count()).toBe(0);
    await dossier.locator('[data-jump="220"][data-kind="people"]').click();
    await waitForTurn(page, 220);
    expect(await page.locator("#ruin").isVisible()).toBe(true);
    await page.locator("#city-book").click();
    expect(await dossier.locator(".placard").innerText()).not.toContain("239");
    expect(await dossier.locator('[data-series="population"] b').innerText()).toBe("0");
    expect(await dossier.locator('[data-series="cash"] b').innerText()).toBe("—");
  });
}, 65_000);

it("resumes a background bookmark and keeps dense migration labels meaningful", async () => {
  await openPage(320, async page => {
    // Hide the tab when turn 8 renders. Its next pending reply must be
    // consumed once when the document becomes visible again.
    await page.addInitScript(() => {
      let background = false;
      Object.defineProperty(document, "hidden", { configurable: true, get: () => background });
      const watch = new MutationObserver(() => {
        if (document.getElementById("turn")?.textContent !== "8") return;
        watch.disconnect();
        background = true;
        document.dispatchEvent(new Event("visibilitychange"));
      });
      watch.observe(document, { childList: true, subtree: true });
    });
    await page.goto(root + "?seed=28&town=c0&turn=72");
    await page.waitForFunction(() => document.hidden);
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { value: false });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.locator("dialog[open] .dossier").waitFor({ timeout: 30_000 });
    await waitForTurn(page,72);
    await page.locator("#visit-turn").click();
    await page.locator("#layer").selectOption("migration");
    for (const width of [320,390]) {
      await page.setViewportSize({ width, height: 820 });
      for (const language of ["en","ru"]) {
        await page.locator("#lang-"+language).click();
        const labels = await page.locator(".pin .label:visible").allInnerTexts();
        expect(labels.length).toBeGreaterThan(0);
        expect(labels.every(label => label.trim())).toBe(true);
        await page.locator("#city-c10").focus();
        expect(await page.locator("#city-c10 .label b").isVisible()).toBe(true);
      }
    }
  });
}, 45_000);

it.each([1280, 360])("inspects a town and revisits its founding at %ipx", async width => {
  await openPage(width, async page => {
    await openAtlas(page);
    await startSeed(page, 42);
    if (width === 360) await page.locator("#lang-ru").click();
    const name = width === 360 ? "Каменск" : "Stonegate";
    // Seed 42 opens c8 on turn 32. Wait for the worker after every clock advance.
    await page.locator("#speed-4").click();
    for (let turn = 2; turn <= 34; turn++) {
      await page.clock.runFor(250);
      await waitForTurn(page, turn);
    }
    await page.locator("#row-c8 th button").click();
    const card = page.locator("dialog[open] .dossier");
    const inspect = async () => {
      await page.locator("#city-book").press("Enter");
      await card.waitFor();
      expect(await page.locator("h2#modal-title").innerText()).toContain(name);
    };
    await inspect();
    expect(await card.locator(".heraldry").first().isVisible()).toBe(true);
    expect(await card.locator(".skyline").first().isVisible()).toBe(true);
    const founded = await page.locator("#founded").innerText();
    expect(founded).toMatch(/\b32\b/);
    expect(founded).toMatch(/\b1\b/);
    expect(await page.locator("dialog").evaluate(el => {
      const bounds = el.getBoundingClientRect();
      return bounds.left >= 0 && bounds.right <= innerWidth && el.scrollWidth <= el.clientWidth;
    })).toBe(true);
    await page.clock.runFor(1000);
    await waitForTurn(page, 34);
    await page.locator("#close").click();
    await page.locator("#land.playing").waitFor();
    await page.clock.runFor(250);
    await waitForTurn(page, 35);

    await inspect();
    const cursor = page.locator('input#town-cursor[type="range"]');
    expect(await cursor.getAttribute("min")).toBe("32");
    expect(await cursor.getAttribute("max")).toBe("35");
    await cursor.press("ArrowLeft");
    for (const series of ["prosperity", "works", "cash", "population"]) {
      const tab = card.locator(`button[data-series="${series}"]`);
      await tab.press("Enter");
      expect(await tab.getAttribute("aria-pressed")).toBe("true");
      expect(await page.locator("#inspect-turn").innerText()).toBe("34");
    }
    await waitForTurn(page, 35);
    const checkMap = async (turn: number) => {
      await waitForTurn(page, turn);
      expect(await card.isVisible()).toBe(false);
      expect(await page.locator("#run").getAttribute("aria-pressed")).toBe("false");
      expect(await page.locator("#city-name").innerText()).toBe(name);
    };
    await page.locator("#visit-turn").click();
    await checkMap(34);
    await inspect();
    expect(await cursor.getAttribute("max")).toBe("34");
    await page.locator('#findings button[data-jump="32"][data-focus="c8"]').first().click();
    await checkMap(32);
  });
}, 60_000);

it("keeps the town frame and controls still across different records and content lengths", async () => {
  await openPage(1440, async page => {
    await page.goto(root + "?seed=42&town=c1&turn=89&industry=1&plant=copper&lang=ru");
    await page.locator("dialog[open] #industries").waitFor({ timeout: 35_000 });
    await page.evaluate(() => document.fonts.ready);
    const geometry = () => page.evaluate(() =>
      ["dialog", "#modal-title", "#close", "#record-overview", "#record-industry"].map(selector => {
        const { x, y, width, height } = document.querySelector(selector)!.getBoundingClientRect();
        return { x, y, width, height };
      }));
    const checkScroll = async (selector: string) => {
      expect(await page.locator(selector).evaluate(el => {
        el.scrollTop = el.scrollHeight;
        return el.scrollWidth <= el.clientWidth && el.scrollHeight - el.scrollTop <= el.clientHeight + 1;
      })).toBe(true);
    };
    for (const [width, height] of [[1440,1050], [1280,800], [320,640], [844,390]] as const) {
      await page.setViewportSize({ width, height });
      await page.locator("#record-overview").click();
      const before = await geometry();
      const frame = before[0]!;
      expect(frame.height).toBeGreaterThanOrEqual(Math.min(850, height * .9));
      expect(frame.x >= 0 && frame.y >= 0 && frame.x + frame.width <= width && frame.y + frame.height <= height).toBe(true);
      await page.locator('[data-series="cash"]').click();
      await page.locator('[data-filter="trade"]').click();
      await checkScroll(".book-pages");
      expect(await geometry()).toEqual(before);
      await page.locator("#record-industry").press("Enter");
      for (const good of ["stone", "copper", "tools"]) {
        await page.locator(`[data-plant="${good}"]`).click();
        expect(await geometry()).toEqual(before);
        await checkScroll("#industries");
        expect(await geometry()).toEqual(before);
      }
      expect(await page.locator("#plant-link").innerText()).toBe("Ссылка");
      await page.locator("#record-overview").click();
      expect(await geometry()).toEqual(before);
      expect(await page.locator(".book-pages").evaluate(el => el.scrollTop)).toBe(0);
    }
    expect(await page.locator(".dossier a svg, #city-book svg").count()).toBe(0);
    await page.locator("#close").click();
    const research = page.getByRole("link", { name:"Исследования", exact:true });
    for (const width of [320, 1440]) {
      await page.setViewportSize({ width, height:800 });
      expect(await research.locator(width === 320 ? "svg" : "span").isVisible()).toBe(true);
    }
    await research.click();
    await page.locator("#showcase-title").waitFor();
    expect(await page.locator(".showcase-cta").allTextContents()).toEqual([
      "Explore production & needs", "Explore market clearing", "M5 · Trade & FX preview",
    ]);
  });
}, 65_000);

it("replays industrial town links, visits the matching district and can restart in classic mode", async () => {
  const next = createSimulation(42, undefined, { industry: true });
  let frame = next();
  while (frame.turn < 48) frame = next();
  const specialty = frame.industry!.c0!.specialty;
  for (const [width, lang] of [[1280, "en"], [360, "ru"]] as const) {
    await openPage(width, async page => {
      await page.goto(root + "?seed=42&town=c0&turn=48&industry=1&plant=tools&lang=" + lang);
      const panel = page.locator("dialog[open] .dossier #industries");
      await panel.waitFor({ timeout: 25_000 });
      await waitForTurn(page, 48);
      expect(await page.locator("html").getAttribute("lang")).toBe(lang);
      const plants = panel.locator("button[data-plant]");
      expect(await plants.evaluateAll(nodes => nodes.map(n => n.getAttribute("data-plant")).sort()))
        .toEqual([...goods].sort());
      const art = panel.locator("#plant-view .workshop-art [data-workshop]");
      expect(await art.getAttribute("data-workshop")).toBe("tools");
      await panel.locator('button[data-plant="wood"]').press("Enter");
      expect(await art.getAttribute("data-workshop")).toBe("wood");
      const link = new URL((await page.locator("#plant-link").getAttribute("href"))!, root);
      expect(Object.fromEntries(link.searchParams)).toMatchObject({
        seed: "42", town: "c0", turn: "48", industry: "1", plant: "wood",
      });
      expect(await page.locator("dialog, #industries, #plant-view").evaluateAll(nodes =>
        nodes.every(n => n.scrollWidth <= n.clientWidth && n.getBoundingClientRect().right <= innerWidth)))
        .toBe(true);
      await page.locator("#record-overview").click();
      expect(await panel.isVisible()).toBe(false);
      await page.locator("#record-industry").click();
      await page.locator("#industry-map").click();
      await waitForTurn(page, 48);
      expect(await page.locator("#layer").inputValue()).toBe("industry");
      expect(await page.locator("#city-c0").getAttribute("aria-pressed")).toBe("true");
      expect(await page.locator("#city-c0 .settlement g[data-workshop]").getAttribute("data-workshop"))
        .toBe(specialty);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.locator("#industry-view").click();
      await panel.waitFor();
      await page.locator("#close").click();
      await page.locator("#city-c0").press("Enter");
      await panel.waitFor();
      expect(await art.getAttribute("data-workshop")).toBe(specialty);
      await panel.locator('[data-plant="tools"]').click();
      const supplier = panel.locator('.flows button[data-commodity="iron"]').first();
      const departure = Number(await supplier.getAttribute("data-jump"));
      expect(departure).toBeLessThan(48);
      await supplier.click();
      await waitForTurn(page, departure);
      expect(await page.locator("#layer").inputValue()).toBe("trade");
      expect(await page.locator("#good-iron").getAttribute("aria-pressed")).toBe("true");
      await page.locator("#seed").click();
      const toggle = page.locator("#industry-toggle");
      expect(await toggle.isChecked()).toBe(true);
      await toggle.uncheck();
      await page.locator("#seed-input").fill("42");
      await page.locator("#start-seed").click();
      await waitForTurn(page, 1);
      expect(await page.locator('#industry-view').isVisible()).toBe(false);
      expect(await page.locator('#layer option[value="industry"]').count()).toBe(0);
    });
  }
}, 70_000);
