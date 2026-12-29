/** #677: M5 Pages shell renders only source-backed tick facts; artifact publication follows separately. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import type { M5TradeTickPreview } from "./m5TradePreview";

const htmlSource = readFileSync(fileURLToPath(new URL("../../docs/m5.html", import.meta.url)), "utf8");
const stylesheet = readFileSync(new URL("../../docs/recorded-runs.css", import.meta.url), "utf8");
const illustration = readFileSync(new URL("../../docs/river-port.svg", import.meta.url), "utf8");
const dashboardSource = readFileSync(fileURLToPath(new URL("../../docs/research.html", import.meta.url)), "utf8");
const publishedM5Source = readFileSync(fileURLToPath(new URL("../../docs/m5-preview.json", import.meta.url)), "utf8");
const publishedM5Arrival = readFileSync(fileURLToPath(new URL("../../docs/m5-arrival.json", import.meta.url)), "utf8");

const shipment = {
  id: "sh:m5fx:example", good: "Iron", unit: "tonnes", quantity: 2,
  arrivalTick: 7, invoiceCurrency: "ALP", buyerCurrency: "BET",
  buyerGoodsPaymentAmount: 18, transportFeeAmount: 2,
  tariffAmount: 1, consumptionTaxAmount: 0.5, fxSettlementId: "fx:example",
};
const valid: M5TradeTickPreview = {
  milestone: "M5", tick: 7,
  routes: [{
    linkId: "tl:example", from: "Border", to: "Chokepoint",
    capacityWeightUnits: 10, status: "PAID_DISPATCH",
    departures: [shipment], arrivals: [shipment],
    inTransitCount: 0, dispatchedWeightUnits: 2,
  }],
  fxPools: [{
    authorityId: "ma:alpha", poolId: "pool:test", baseCurrency: "ALP",
    quoteCurrency: "BET", baseReserve: 60, quoteReserve: 40,
    baseSpendable: 50, quoteSpendable: 30,
    spotBefore: 2, spotAfter: 2.2, reserveFloorReached: false,
  }],
};

let response: string | null;
let arrivalResponse: string | null;
let server: Server;
let browser: Browser;
let url: string;

beforeAll(async () => {
  server = createServer((request, reply) => {
    const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    if (path === "/research.html") {
      reply.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      reply.end(dashboardSource);
    } else if (path === "/recorded-runs.css") {
      reply.writeHead(200, { "Content-Type": "text/css" });
      reply.end(stylesheet);
    } else if (path === "/river-port.svg") {
      reply.writeHead(200, { "Content-Type": "image/svg+xml" });
      reply.end(illustration);
    } else if (path === "/m5.html") {
      reply.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      reply.end(htmlSource);
    } else if (path === "/m5-preview.json" && response !== null) {
      reply.writeHead(200, { "Content-Type": "application/json" });
      reply.end(response);
    } else if (path === "/m5-arrival.json" && arrivalResponse !== null) {
      reply.writeHead(200, { "Content-Type": "application/json" });
      reply.end(arrivalResponse);
    } else {
      reply.writeHead(404);
      reply.end("Not found");
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing server port");
  url = "http://127.0.0.1:" + address.port + "/m5.html";
  browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
}, 60_000);
afterAll(async () => {
  await browser?.close();
  await new Promise<void>(resolve => server?.close(() => resolve()));
});
beforeEach(() => {
  response = JSON.stringify(valid);
  arrivalResponse = null;
});

async function open(width: number): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  await page.goto(url);
  await page.waitForFunction(() =>
    !(document.getElementById("status")?.textContent ?? "").includes("Loading"));
  return page;
}

// Chromium geometry and computed styles, not just a text/DOM presence check.
// A page-wide scrollWidth assertion alone can miss locally clipped metrics.
async function unreadableM5Elements(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const problems: string[] = [];
    const viewportWidth = window.innerWidth;
    if (document.documentElement.scrollWidth > viewportWidth + 1 ||
        document.body.scrollWidth > viewportWidth + 1) {
      problems.push("horizontal document overflow");
    }

    const critical: ReadonlyArray<readonly [string, number]> = [
      ["#status", 14],
      ["#arrival-status", 14],
      ["#routes article h3", 14],
      ["#routes article .stat span", 12],
      ["#routes article .stat strong", 14],
      ["#routes article li", 14],
      ["#arrival-routes article h3", 14],
      ["#arrival-routes article .stat strong", 14],
      ["#arrival-routes article li", 14],
      ["#fx article h3", 14],
      ["#fx article .stat span", 12],
      ["#fx article .stat strong", 14],
    ];
    for (const [selector, minFontSize] of critical) {
      const elements = document.querySelectorAll<HTMLElement>(selector);
      if (!elements.length) problems.push("missing " + selector);
      elements.forEach((element, index) => {
        const where = selector + "[" + index + "]";
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        // Computed visibility inherits from parents; ancestor opacity and
        // overflow do not. Check the complete path to the viewport, not only
        // the critical element's own box, to catch invisible/clipped cards.
        for (let parent: HTMLElement | null = element; parent; parent = parent.parentElement) {
          const parentStyle = getComputedStyle(parent);
          if (parentStyle.visibility !== "visible" ||
              parentStyle.display === "none" || Number(parentStyle.opacity) <= 0.01) {
            problems.push(where + " hidden by CSS ancestor");
            break;
          }
          if (parent === element) continue;
          const bounds = parent.getBoundingClientRect();
          const left = bounds.left + parent.clientLeft;
          const top = bounds.top + parent.clientTop;
          const clipX = ["hidden", "clip", "auto", "scroll"].includes(parentStyle.overflowX);
          const clipY = ["hidden", "clip", "auto", "scroll"].includes(parentStyle.overflowY);
          if ((clipX && (rect.left < left - 1 ||
                         rect.right > left + parent.clientWidth + 1)) ||
              (clipY && (rect.top < top - 1 ||
                         rect.bottom > top + parent.clientHeight + 1))) {
            problems.push(where + " clipped by CSS ancestor");
            break;
          }
        }
        if (!element.textContent?.trim() || rect.width < 1 || rect.height < 1 ||
            rect.left < -1 || rect.right > viewportWidth + 1) {
          problems.push(where + " missing, invisible or outside viewport");
        }
        if (parseFloat(style.fontSize) < minFontSize) {
          problems.push(where + " has unreadable text size");
        }
        if ((style.overflowX === "hidden" || style.overflowX === "clip") &&
            element.scrollWidth > element.clientWidth + 1) {
          problems.push(where + " clips its content");
        }
      });
    }
    return problems;
  });
}

describe("M5 Pages source-backed shell", () => {
  it.each([320, 360, 1280])(
    "keeps source-backed route, confirmed arrival and FX labels readable at %ipx",
    async width => {
      response = publishedM5Source;
      arrivalResponse = publishedM5Arrival;
      const page = await open(width);
      try {
        await page.waitForFunction(() =>
          !(document.getElementById("arrival-status")?.textContent ?? "").includes("Loading"));
        expect(await page.locator("#status").innerText()).toContain("source-backed data loaded");
        expect(await page.locator("#arrival-status").innerText()).toContain("delivered shipment");
        expect(await unreadableM5Elements(page)).toEqual([]);
      } finally {
        await page.close();
      }
    },
  );

  it("rejects a deliberately clipped mobile route card (layout smoke negative control)", async () => {
    response = publishedM5Source;
    arrivalResponse = publishedM5Arrival;
    const page = await open(360);
    try {
      await page.waitForFunction(() =>
        !(document.getElementById("arrival-status")?.textContent ?? "").includes("Loading"));
      expect(await unreadableM5Elements(page)).toEqual([]);
      // An ordinary source-backed card forced wider than the phone must be detected.
      await page.addStyleTag({ content: "#routes article:first-child { min-width: 1600px !important; }" });
      expect(await unreadableM5Elements(page)).toContain("horizontal document overflow");
    } finally {
      await page.close();
    }
  });

  it.each([
    ["invisible routes", "#routes { visibility: hidden !important; }", "hidden by CSS ancestor"],
    ["clipped routes", "#routes { height: 1px !important; overflow: hidden !important; }", "clipped by CSS ancestor"],
  ])("rejects %s even without document overflow (readability negative control)",
    async (_case, css, expected) => {
      response = publishedM5Source;
      arrivalResponse = publishedM5Arrival;
      const page = await open(360);
      try {
        await page.waitForFunction(() =>
          !(document.getElementById("arrival-status")?.textContent ?? "").includes("Loading"));
        expect(await unreadableM5Elements(page)).toEqual([]);
        await page.addStyleTag({ content: css });
        expect(await unreadableM5Elements(page)).toEqual(
          expect.arrayContaining([expect.stringContaining(expected)]),
        );
      } finally {
        await page.close();
      }
    },
  );

  it("links the existing milestone dashboard to M5 and back, with no invented data", async () => {
    response = null;
    const page = await browser.newPage({ viewport: { width: 360, height: 900 } });
    try {
      await page.goto(new URL("/research.html", url).href);
      const link = page.getByRole("link", { name: /M5.*Trade.*FX preview/ });
      expect(await link.count()).toBe(1);
      await link.click();
      expect(new URL(page.url()).pathname).toBe("/m5.html");
      await page.waitForFunction(() =>
        !(document.getElementById("status")?.textContent ?? "").includes("Loading"));
      expect(await page.locator("#status").innerText()).toContain("HTTP 404");
      await page.getByRole("navigation", { name: "Milestone navigation" })
        .getByRole("link").click();
      expect(new URL(page.url()).pathname).toBe("/research.html");
    } finally {
      await page.close();
    }
  });

  it.each([1280, 360])(
    "renders the exact checked-in canonical M5 receipt at %ipx without overflow",
    async width => {
      response = publishedM5Source;
      arrivalResponse = publishedM5Arrival;
      const committed = JSON.parse(publishedM5Source) as M5TradeTickPreview;
      const arrived = JSON.parse(publishedM5Arrival) as M5TradeTickPreview;
      const paidRoute = committed.routes.find(route => route.departures.length > 0);
      const paidCargo = paidRoute?.departures[0];
      const pool = committed.fxPools[0];
      expect(paidRoute).toBeDefined();
      expect(paidCargo?.fxSettlementId).not.toBeNull();
      expect(pool).toBeDefined();
      const page = await open(width);
      try {
        await page.waitForFunction(() =>
          !(document.getElementById("arrival-status")?.textContent ?? "").includes("Loading"));
        expect(await page.locator("#status").innerText()).toContain("tick " + committed.tick);
        expect(await page.locator("#arrival-status").innerText()).toContain(
          "Canonical tick " + arrived.tick + " · 1 delivered shipment",
        );
        expect(await page.locator("#arrival-routes").innerText()).toContain(
          "Confirmed arrivals (1)",
        );
        expect(await page.locator("#arrival-routes").innerText()).toContain(
          "buyer paid " + committed.routes[0]!.departures[0]!.buyerGoodsPaymentAmount +
          " " + committed.routes[0]!.departures[0]!.buyerCurrency,
        );
        expect(await page.locator("#routes").innerText()).toContain(
          paidRoute!.from + " → " + paidRoute!.to,
        );
        expect(await page.locator("#routes").innerText()).toContain(
          "buyer paid " + paidCargo!.buyerGoodsPaymentAmount + " " + paidCargo!.buyerCurrency,
        );
        expect(await page.locator("#routes").innerText()).toContain(
          "Arrival is scheduled for tick " + paidCargo!.arrivalTick,
        );
        expect(await page.locator("#routes").innerText()).toContain(
          "A later delivery receipt is required before arrival can be called confirmed.",
        );
        expect(await page.locator("#routes").innerText()).toContain("Capacity used");
        expect(await page.locator("#fx").innerText()).toContain(
          pool!.spotAfter + " " + pool!.quoteCurrency + "/" + pool!.baseCurrency,
        );
        expect(await page.evaluate(() =>
          document.documentElement.scrollWidth <= window.innerWidth,
        )).toBe(true);
      } finally {
        await page.close();
      }
    },
  );

  it.each([false, true])(
    "shows a valid zero-due state when unrelated tick-8 arrivals exist=%s",
    async includeUnrelatedArrival => {
      // Tick 7 has only a same-tick paid shipment; no paid cargo is due in tick 8.
      response = JSON.stringify(valid);
      const route = valid.routes[0]!;
      const unrelated = { ...shipment, id: "sh:paid-in-earlier-tick", arrivalTick: 8 };
      arrivalResponse = JSON.stringify({
        ...valid,
        tick: 8,
        routes: [{
          ...route, status: "NO_PAID_DISPATCH", departures: [],
          arrivals: includeUnrelatedArrival ? [unrelated] : [],
          dispatchedWeightUnits: 0, inTransitCount: 0,
        }],
        fxPools: valid.fxPools.map(pool => ({ ...pool, spotBefore: pool.spotAfter })),
      });
      const page = await open(360);
      try {
        await page.waitForFunction(() =>
          !(document.getElementById("arrival-status")?.textContent ?? "").includes("Loading"));
        expect(await page.locator("#status").innerText()).toContain("source-backed data loaded");
        const nextTick = await page.locator("#arrival-status").innerText();
        expect(nextTick).toContain("No paid tick-7 shipments were scheduled to arrive");
        expect(nextTick).not.toContain("unavailable");
        expect(await page.locator("#arrival-routes article").count()).toBe(0);
        expect(await page.locator("#routes").innerText()).toContain("Paid dispatch");
      } finally {
        await page.close();
      }
    },
  );

  it("refuses a tampered next-tick receipt and keeps genuine paid dispatch visible", async () => {
    response = publishedM5Source;
    const source = JSON.parse(publishedM5Arrival) as M5TradeTickPreview;
    const route = source.routes.find(item => item.arrivals.length > 0)!;
    arrivalResponse = JSON.stringify({
      ...source, routes: source.routes.map(item => item.linkId === route.linkId
        ? { ...item, arrivals: item.arrivals.map(cargo => ({ ...cargo, quantity: cargo.quantity + 1 })) }
        : item),
    });
    const page = await open(360);
    try {
      await page.waitForFunction(() =>
        !(document.getElementById("arrival-status")?.textContent ?? "").includes("Loading"));
      expect(await page.locator("#arrival-status").innerText()).toContain(
        "arrival differs from paid dispatch",
      );
      expect(await page.locator("#arrival-routes article").count()).toBe(0);
      expect(await page.locator("#routes").innerText()).toContain("Paid dispatch");
    } finally {
      await page.close();
    }
  });

  it("confirms only prior-tick paid cargo when new same-route instant cargo arrives", async () => {
    response = publishedM5Source;
    const nextTick = JSON.parse(publishedM5Arrival) as M5TradeTickPreview;
    const route = nextTick.routes.find(item => item.arrivals.length > 0)!;
    const instant = {
      ...route.arrivals[0]!,
      id: "sh:independent:tick8:instant", good: "Independent tick-eight copper",
      invoiceCurrency: route.arrivals[0]!.buyerCurrency, fxSettlementId: null,
    };
    expect(route.dispatchedWeightUnits + 1).toBeLessThanOrEqual(route.capacityWeightUnits);
    arrivalResponse = JSON.stringify({
      ...nextTick,
      routes: nextTick.routes.map(item => item.linkId === route.linkId
        ? {
          ...item, departures: [...item.departures, instant],
          arrivals: [...item.arrivals, instant],
          dispatchedWeightUnits: item.dispatchedWeightUnits + 1,
        }
        : item),
    });
    const page = await open(360);
    try {
      await page.waitForFunction(() =>
        !(document.getElementById("arrival-status")?.textContent ?? "").includes("Loading"));
      expect(await page.locator("#arrival-status").innerText()).toContain(
        "1 delivered shipment(s), matched to tick 7 paid dispatch",
      );
      const confirmed = await page.locator("#arrival-routes").innerText();
      expect(confirmed).toContain("Confirmed arrivals (1)");
      expect(confirmed).toContain(route.arrivals[0]!.good);
      expect(confirmed).not.toContain("Independent tick-eight copper");
      expect(await page.locator("#arrival-routes article").count()).toBe(1);
    } finally {
      await page.close();
    }
  });

  it("does not misattribute a carried arrival from earlier ticks to tick-7 payments", async () => {
    response = publishedM5Source;
    const nextTick = JSON.parse(publishedM5Arrival) as M5TradeTickPreview;
    const route = nextTick.routes.find(item => item.arrivals.length > 0)!;
    const earlier = {
      ...route.arrivals[0]!, id: "sh:independent:earlier",
      good: "Unrelated earlier wheat",
    };
    const otherRoute: M5TradeTickPreview["routes"][number] = {
      ...route, linkId: "tl:unrelated:earlier",
      from: "Earlier origin", to: "Earlier destination",
      status: "NO_PAID_DISPATCH", capacityWeightUnits: 10, dispatchedWeightUnits: 0,
      departures: [], arrivals: [earlier], inTransitCount: 0,
    };
    arrivalResponse = JSON.stringify({
      ...nextTick, routes: [...nextTick.routes, otherRoute],
    });
    const page = await open(1280);
    try {
      await page.waitForFunction(() =>
        !(document.getElementById("arrival-status")?.textContent ?? "").includes("Loading"));
      expect(await page.locator("#arrival-status").innerText()).toContain(
        "1 delivered shipment(s), matched to tick 7 paid dispatch",
      );
      expect(await page.locator("#arrival-routes article").count()).toBe(1);
      const confirmed = await page.locator("#arrival-routes").innerText();
      expect(confirmed).not.toContain("Earlier destination");
      expect(confirmed).not.toContain("Unrelated earlier wheat");
      expect(confirmed).toContain(route.arrivals[0]!.good);
    } finally {
      await page.close();
    }
  });

  it.each([
    ["reused due ID", 8, true, false, "reuses a prior shipment identity for dispatch"],
    ["premature delivery", 9, false, false, "before its scheduled arrival"],
    ["repeated delivery", 7, false, false, "repeats a prior delivery receipt"],
    ["reused delivered ID", 7, true, false, "reuses a prior shipment identity for dispatch"],
    ["reused carried arrival ID", 7, true, true, "reuses a prior shipment identity for dispatch"],
    ["repeated carried arrival", 7, false, true, "repeats a prior delivery receipt"],
  ] as const)("rejects adjacent receipts with %s but retains the paid dispatch", async (
    _case, dueTick, redispatch, arrivalOnly, expected,
  ) => {
    const route = valid.routes[0]!;
    // An arrival-only identity belongs to cargo dispatched before the observed tick.
    // Keep an independent paid shipment so that the original dispatch is visible.
    const priorCargo = {
      ...shipment, arrivalTick: dueTick,
      id: arrivalOnly ? "sh:carried:arrival-only" : shipment.id,
    };
    const prior: M5TradeTickPreview = {
      ...valid,
      routes: [{
        ...route, departures: arrivalOnly ? [shipment] : [priorCargo],
        arrivals: arrivalOnly ? [shipment, priorCargo] : dueTick === 7 ? [priorCargo] : [],
        inTransitCount: dueTick === 7 ? 0 : 1,
      }],
    };
    const nextCargo = { ...priorCargo, arrivalTick: 8 };
    const next: M5TradeTickPreview = {
      ...valid, tick: 8,
      routes: [{
        ...route, arrivals: [nextCargo],
        departures: redispatch ? [nextCargo] : [],
        status: redispatch ? "PAID_DISPATCH" : "NO_PAID_DISPATCH",
        dispatchedWeightUnits: redispatch ? route.dispatchedWeightUnits : 0,
        inTransitCount: 0,
      }],
      fxPools: valid.fxPools.map(pool => ({ ...pool, spotBefore: pool.spotAfter })),
    };
    // Each receipt is valid in isolation, including an instant paid shipment.
    response = JSON.stringify(next);
    const isolated = await open(360);
    try {
      expect(await isolated.locator("#status").innerText()).toContain("source-backed data loaded");
    } finally {
      await isolated.close();
    }
    response = JSON.stringify(prior);
    arrivalResponse = JSON.stringify(next);
    const page = await open(360);
    try {
      await page.waitForFunction(() =>
        !(document.getElementById("arrival-status")?.textContent ?? "").includes("Loading"));
      expect(await page.locator("#status").innerText()).toContain("source-backed data loaded");
      expect(await page.locator("#arrival-status").innerText()).toContain(expected);
      expect(await page.locator("#arrival-routes article").count()).toBe(0);
      expect(await page.locator("#routes").innerText()).toContain("Paid dispatch");
    } finally {
      await page.close();
    }
  });

  it("rejects an arrival with forged route endpoints even when its paid cargo matches", async () => {
    response = publishedM5Source;
    const arrival = JSON.parse(publishedM5Arrival) as M5TradeTickPreview;
    arrivalResponse = JSON.stringify({
      ...arrival, routes: arrival.routes.map(route => route.arrivals.length
        ? { ...route, to: "Forged destination" }
        : route),
    });
    const page = await open(360);
    try {
      await page.waitForFunction(() =>
        !(document.getElementById("arrival-status")?.textContent ?? "").includes("Loading"));
      expect(await page.locator("#arrival-status").innerText()).toContain(
        "unmatched arrival route or shipment",
      );
      expect(await page.locator("#arrival-routes article").count()).toBe(0);
      expect(await page.locator("#routes").innerText()).toContain("Paid dispatch");
    } finally {
      await page.close();
    }
  });

  it("rejects a future-due paid dispatch forged as delivered in the same tick", async () => {
    const dispatch = JSON.parse(publishedM5Source) as M5TradeTickPreview;
    const route = dispatch.routes.find(item =>
      item.departures.some(cargo => cargo.arrivalTick > dispatch.tick))!;
    const paid = route.departures.find(cargo => cargo.arrivalTick > dispatch.tick)!;
    // This is independently schema-valid as an arrival: only the cross-receipt
    // identity/timing check can detect that it contradicts the paid future due tick.
    response = JSON.stringify({
      ...dispatch,
      routes: dispatch.routes.map(item => item.linkId === route.linkId
        ? { ...item, arrivals: [...item.arrivals, { ...paid, arrivalTick: dispatch.tick }] }
        : item),
    });
    arrivalResponse = publishedM5Arrival;
    const page = await open(360);
    try {
      expect(await page.locator("#status").innerText()).toContain(
        "future-due paid shipment has a premature arrival receipt",
      );
      expect(await page.locator("#routes article").count()).toBe(0);
      expect(await page.locator("#fx article").count()).toBe(0);
      expect(await page.locator("#arrival-routes article").count()).toBe(0);
    } finally {
      await page.close();
    }
  });

  it("rejects a paid shipment duplicated across directed routes before displaying trade totals", async () => {
    const dispatch = JSON.parse(publishedM5Source) as M5TradeTickPreview;
    const paid = dispatch.routes.find(route => route.departures.length > 0)!;
    response = JSON.stringify({
      ...dispatch,
      routes: [...dispatch.routes, { ...paid, linkId: "tl:forged",
        from: "Forged origin", to: "Forged destination" }],
    });
    arrivalResponse = publishedM5Arrival;
    const page = await open(360);
    try {
      expect(await page.locator("#status").innerText()).toContain(
        "duplicate paid shipment identity",
      );
      expect(await page.locator("#routes article").count()).toBe(0);
      expect(await page.locator("#fx article").count()).toBe(0);
    } finally {
      await page.close();
    }
  });

  it("rejects a delivered shipment duplicated under another route without hiding paid dispatch", async () => {
    response = publishedM5Source;
    const arrival = JSON.parse(publishedM5Arrival) as M5TradeTickPreview;
    const delivered = arrival.routes.find(route => route.arrivals.length > 0)!;
    arrivalResponse = JSON.stringify({
      ...arrival,
      routes: [...arrival.routes, {
        ...delivered, linkId: "tl:forged", from: "Forged origin", to: "Forged destination",
        status: "NO_PAID_DISPATCH", departures: [], dispatchedWeightUnits: 0,
        arrivals: delivered.arrivals,
      }],
    });
    const page = await open(360);
    try {
      await page.waitForFunction(() =>
        !(document.getElementById("arrival-status")?.textContent ?? "").includes("Loading"));
      expect(await page.locator("#arrival-status").innerText()).toContain(
        "duplicate arrival receipt identity",
      );
      expect(await page.locator("#arrival-routes article").count()).toBe(0);
      expect(await page.locator("#routes").innerText()).toContain("Paid dispatch");
    } finally {
      await page.close();
    }
  });

  it("rejects cross-currency paid dispatch with no FX settlement proof", async () => {
    const dispatch = JSON.parse(publishedM5Source) as M5TradeTickPreview;
    response = JSON.stringify({
      ...dispatch,
      routes: dispatch.routes.map(route => ({
        ...route,
        departures: route.departures.map(cargo => ({ ...cargo, fxSettlementId: null })),
      })),
    });
    arrivalResponse = publishedM5Arrival;
    const page = await open(360);
    try {
      expect(await page.locator("#status").innerText()).toContain(
        "cross-currency payment has no FX settlement proof",
      );
      expect(await page.locator("#routes article").count()).toBe(0);
      expect(await page.locator("#fx article").count()).toBe(0);
    } finally {
      await page.close();
    }
  });

  it("rejects a forged delivery with no cross-currency FX proof but keeps paid dispatch", async () => {
    response = publishedM5Source;
    const arrival = JSON.parse(publishedM5Arrival) as M5TradeTickPreview;
    arrivalResponse = JSON.stringify({
      ...arrival,
      routes: arrival.routes.map(route => ({
        ...route,
        arrivals: route.arrivals.map(cargo => ({ ...cargo, fxSettlementId: null })),
      })),
    });
    const page = await open(360);
    try {
      await page.waitForFunction(() =>
        !(document.getElementById("arrival-status")?.textContent ?? "").includes("Loading"));
      expect(await page.locator("#arrival-status").innerText()).toContain(
        "cross-currency payment has no FX settlement proof",
      );
      expect(await page.locator("#arrival-routes article").count()).toBe(0);
      expect(await page.locator("#routes").innerText()).toContain("Paid dispatch");
    } finally {
      await page.close();
    }
  });

  it("rejects a same-currency paid dispatch claiming an unnecessary FX settlement", async () => {
    const dispatch = JSON.parse(publishedM5Source) as M5TradeTickPreview;
    response = JSON.stringify({
      ...dispatch,
      routes: dispatch.routes.map(route => ({
        ...route,
        departures: route.departures.map(cargo => ({
          ...cargo, buyerCurrency: cargo.invoiceCurrency,
          // Keep the original FX receipt: a same-currency payment cannot have one.
        })),
      })),
    });
    arrivalResponse = publishedM5Arrival;
    const page = await open(360);
    try {
      expect(await page.locator("#status").innerText()).toContain(
        "same-currency payment has unexpected FX settlement",
      );
      expect(await page.locator("#routes article").count()).toBe(0);
      expect(await page.locator("#fx article").count()).toBe(0);
    } finally {
      await page.close();
    }
  });

  it("rejects a forged same-currency arrival with an FX receipt but retains paid dispatch", async () => {
    response = publishedM5Source;
    const arrival = JSON.parse(publishedM5Arrival) as M5TradeTickPreview;
    arrivalResponse = JSON.stringify({
      ...arrival,
      routes: arrival.routes.map(route => ({
        ...route,
        arrivals: route.arrivals.map(cargo => ({
          ...cargo, buyerCurrency: cargo.invoiceCurrency,
        })),
      })),
    });
    const page = await open(360);
    try {
      await page.waitForFunction(() =>
        !(document.getElementById("arrival-status")?.textContent ?? "").includes("Loading"));
      expect(await page.locator("#arrival-status").innerText()).toContain(
        "same-currency payment has unexpected FX settlement",
      );
      expect(await page.locator("#arrival-routes article").count()).toBe(0);
      expect(await page.locator("#routes").innerText()).toContain("Paid dispatch");
    } finally {
      await page.close();
    }
  });

  it("still permits a same-currency paid shipment without FX conversion", async () => {
    const sameCurrency = {
      ...shipment, buyerCurrency: shipment.invoiceCurrency, fxSettlementId: null,
    };
    response = JSON.stringify({
      ...valid,
      routes: [{
        ...valid.routes[0]!, departures: [sameCurrency], arrivals: [sameCurrency],
      }],
    });
    const page = await open(1280);
    try {
      expect(await page.locator("#status").innerText()).toContain("source-backed data loaded");
      expect(await page.locator("#routes").innerText()).toContain("no FX conversion");
      expect(await page.locator("#routes article").count()).toBe(1);
    } finally {
      await page.close();
    }
  });

  it("rejects a forged same-tick delivery amount before confirming paid cargo", async () => {
    // The paid and delivered shipment IDs are equal; only the delivery's fees are forged.
    // A same-tick receipt must satisfy the same exact-term rule as next-tick arrivals.
    response = JSON.stringify({
      ...valid,
      routes: [{
        ...valid.routes[0]!,
        arrivals: [{ ...shipment, transportFeeAmount: shipment.transportFeeAmount + 500 }],
      }],
    });
    const page = await open(360);
    try {
      expect(await page.locator("#status").innerText()).toContain(
        "same-tick arrival differs from paid dispatch",
      );
      expect(await page.locator("#routes article").count()).toBe(0);
      expect(await page.locator("#fx article").count()).toBe(0);
    } finally {
      await page.close();
    }
  });

  it("refuses to call an instantaneous paid shipment delivered without a receipt", async () => {
    response = JSON.stringify({
      ...valid,
      routes: [{ ...valid.routes[0]!, arrivals: [] }],
    });
    const page = await open(1280);
    try {
      expect(await page.locator("#status").innerText()).toContain(
        "same-tick paid dispatch missing its delivery receipt",
      );
      expect(await page.locator("#routes article").count()).toBe(0);
    } finally {
      await page.close();
    }
  });

  it("rejects duplicated FX pool reserves before displaying dispatch totals", async () => {
    const dispatch = JSON.parse(publishedM5Source) as M5TradeTickPreview;
    response = JSON.stringify({
      ...dispatch,
      fxPools: [...dispatch.fxPools, { ...dispatch.fxPools[0]!,
        baseReserve: dispatch.fxPools[0]!.baseReserve + 1000 }],
    });
    arrivalResponse = publishedM5Arrival;
    const page = await open(360);
    try {
      expect(await page.locator("#status").innerText()).toContain("duplicate FX pool identity");
      expect(await page.locator("#routes article").count()).toBe(0);
      expect(await page.locator("#fx article").count()).toBe(0);
    } finally {
      await page.close();
    }
  });

  it("rejects duplicated FX reserves in the next-tick sidecar while preserving paid dispatch", async () => {
    response = publishedM5Source;
    const arrival = JSON.parse(publishedM5Arrival) as M5TradeTickPreview;
    arrivalResponse = JSON.stringify({
      ...arrival,
      fxPools: [...arrival.fxPools, { ...arrival.fxPools[0]!,
        quoteReserve: arrival.fxPools[0]!.quoteReserve + 1000 }],
    });
    const page = await open(360);
    try {
      await page.waitForFunction(() =>
        !(document.getElementById("arrival-status")?.textContent ?? "").includes("Loading"));
      expect(await page.locator("#arrival-status").innerText()).toContain(
        "duplicate FX pool identity",
      );
      expect(await page.locator("#arrival-routes article").count()).toBe(0);
      expect(await page.locator("#routes").innerText()).toContain("Paid dispatch");
    } finally {
      await page.close();
    }
  });

  it.each([
    ["pool identity", (receipt: M5TradeTickPreview) => ({
      ...receipt, fxPools: receipt.fxPools.map(pool => ({
        ...pool, baseCurrency: "FORGED",
      })),
    }), "FX pool identity changed between adjacent ticks"],
    ["opening spot", (receipt: M5TradeTickPreview) => ({
      ...receipt, fxPools: receipt.fxPools.map(pool => ({
        ...pool, spotBefore: pool.spotBefore + 0.1,
      })),
    }), "next-tick opening FX spot differs from prior closing spot"],
  ] as const)(
    "rejects a forged next-tick FX %s despite a genuine matching delivery",
    async (_case, mutate, error) => {
      response = publishedM5Source;
      const arrival = JSON.parse(publishedM5Arrival) as M5TradeTickPreview;
      arrivalResponse = JSON.stringify(mutate(arrival));
      const page = await open(360);
      try {
        await page.waitForFunction(() =>
          !(document.getElementById("arrival-status")?.textContent ?? "").includes("Loading"));
        expect(await page.locator("#arrival-status").innerText()).toContain(error);
        expect(await page.locator("#arrival-routes article").count()).toBe(0);
        expect(await page.locator("#routes").innerText()).toContain("Paid dispatch");
      } finally {
        await page.close();
      }
    },
  );

  it("does not call scheduled arrival confirmed when the delivery sidecar is missing", async () => {
    response = publishedM5Source;
    arrivalResponse = null;
    const page = await open(1280);
    try {
      await page.waitForFunction(() =>
        !(document.getElementById("arrival-status")?.textContent ?? "").includes("Loading"));
      expect(await page.locator("#arrival-status").innerText()).toContain("HTTP 404");
      expect(await page.locator("#arrival-routes article").count()).toBe(0);
      expect(await page.locator("#routes").innerText()).toContain(
        "A later delivery receipt is required before arrival can be called confirmed.",
      );
    } finally {
      await page.close();
    }
  });

  it("renders paid cargo, named-currency fees and FX reserves without horizontal overflow", async () => {
    const page = await open(1280);
    try {
      expect(await page.locator("#status").innerText()).toContain("tick 7");
      expect(await page.locator("#routes").innerText()).toContain("Border → Chokepoint");
      expect(await page.locator("#routes").innerText()).toContain("buyer paid 18 BET");
      expect(await page.locator("#routes").innerText()).toContain("tariff 1 BET");
      const receipt = page.locator("#routes li").first();
      expect(await receipt.locator("strong").innerText()).toContain("Iron · 2 tonnes");
      expect(await receipt.locator("span").last().innerText()).toContain(
        "transport 2 BET · tariff 1 BET · consumption tax 0.5 BET",
      );
      expect(await receipt.locator("small").innerText()).toContain("fx:example");
      expect(await page.locator("#routes").innerText()).toContain("Arrivals (1)");
      expect(await page.locator("#routes").innerText()).toContain("Capacity used");
      expect(await page.locator("#routes").innerText()).toContain("20.0%");
      expect(await page.locator("#routes").innerText()).toContain(
        "The same cargo also has a confirmed delivery receipt in tick 7.",
      );
      expect(await page.locator("#routes").innerText()).toContain(
        "it is not evidence of a second sale or FX conversion.",
      );
      expect(await page.locator("#fx").innerText()).toContain("2.2 BET/ALP");
      expect(await page.locator("#fx").innerText()).toContain("50 ALP");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    } finally {
      await page.close();
    }
  });

  it("stacks cleanly on a narrow viewport and distinguishes blocked from unknown cause", async () => {
    const sample: M5TradeTickPreview = {
      ...valid,
      routes: [{
        ...valid.routes[0]!, capacityWeightUnits: 0,
        status: "NO_PHYSICAL_CAPACITY", departures: [], arrivals: [],
        dispatchedWeightUnits: 0,
      }, {
        ...valid.routes[0]!, linkId: "tl:unknown", from: "Other", to: "Another",
        status: "NO_PAID_DISPATCH", departures: [], arrivals: [],
        dispatchedWeightUnits: 0,
      }],
      fxPools: [{ ...valid.fxPools[0]!, reserveFloorReached: true }],
    };
    response = JSON.stringify(sample);
    const page = await open(360);
    try {
      expect(await page.locator("#routes").innerText()).toContain("Physical capacity is zero");
      expect(await page.locator("#routes").innerText()).toContain("cannot determine whether");
      expect(await page.locator("#fx").innerText()).toContain("operational floor");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    } finally {
      await page.close();
    }
  });

  it("shows explicit no-data and empty states rather than fabricating cargo", async () => {
    response = null;
    const missing = await open(360);
    try {
      expect(await missing.locator("#status").innerText()).toContain("HTTP 404");
      expect(await missing.locator("#routes article").count()).toBe(0);
    } finally {
      await missing.close();
    }
    response = JSON.stringify({ ...valid, routes: [], fxPools: [] });
    const empty = await open(1280);
    try {
      expect(await empty.locator("#routes").innerText()).toContain("No directed routes");
      expect(await empty.locator("#fx").innerText()).toContain("No FX liquidity pools");
    } finally {
      await empty.close();
    }
  });

  it("rejects future-due paid cargo when the closing in-transit count is forged to zero", async () => {
    const source = JSON.parse(publishedM5Source) as M5TradeTickPreview;
    const paidRoute = source.routes.find(route =>
      route.departures.some(cargo => cargo.arrivalTick > source.tick),
    );
    expect(paidRoute).toBeDefined();
    expect(paidRoute!.inTransitCount).toBeGreaterThan(0); // genuine source-backed positive control
    response = JSON.stringify({
      ...source,
      routes: source.routes.map(route => route.linkId === paidRoute!.linkId
        ? { ...route, inTransitCount: 0 }
        : route),
    });
    arrivalResponse = publishedM5Arrival;
    const page = await open(360);
    try {
      expect(await page.locator("#status").innerText()).toContain(
        "in-transit count below paid future-due departures",
      );
      expect(await page.locator("#routes article").count()).toBe(0);
      expect(await page.locator("#fx article").count()).toBe(0);
      expect(await page.locator("#arrival-status").innerText()).toContain(
        "source dispatch unavailable",
      );
      expect(await page.locator("#arrival-routes article").count()).toBe(0);
    } finally {
      await page.close();
    }
  });

  it.each([
    ["NO_PAID_DISPATCH", 10, 1],
    ["NO_PHYSICAL_CAPACITY", 0, 1e-9],
  ] as const)("refuses phantom paid weight on %s routes but accepts genuine zero weight",
    async (status, capacityWeightUnits, forgedWeight) => {
      const noPaidRoute: M5TradeTickPreview["routes"][number] = {
        ...valid.routes[0]!, status, capacityWeightUnits,
        departures: [], arrivals: [], inTransitCount: 0,
        dispatchedWeightUnits: forgedWeight,
      };
      response = JSON.stringify({ ...valid, routes: [noPaidRoute] });
      const forged = await open(360);
      try {
        expect(await forged.locator("#status").innerText()).toContain(
          "unpaid route has paid departure weight",
        );
        expect(await forged.locator("#routes article").count()).toBe(0);
        expect(await forged.locator("#fx article").count()).toBe(0);
      } finally {
        await forged.close();
      }

      // Same status and capacity with no paid weight is a valid idle route.
      response = JSON.stringify({
        ...valid, routes: [{ ...noPaidRoute, dispatchedWeightUnits: 0 }],
      });
      const genuine = await open(360);
      try {
        expect(await genuine.locator("#status").innerText()).toContain("source-backed data loaded");
        expect(await genuine.locator("#routes article").count()).toBe(1);
        expect(await genuine.locator("#routes").innerText()).toContain("0 weight-units");
      } finally {
        await genuine.close();
      }
    },
  );

  it("fails closed on impossible capacity use and zero-quantity paid cargo", async () => {
    response = JSON.stringify({ ...valid, routes: [{
      ...valid.routes[0], dispatchedWeightUnits: 11,
    }] });
    const overCapacity = await open(360);
    try {
      expect(await overCapacity.locator("#status").innerText()).toContain(
        "cargo exceeds actual physical capacity",
      );
      expect(await overCapacity.locator("#routes article").count()).toBe(0);
    } finally {
      await overCapacity.close();
    }

    response = JSON.stringify({ ...valid, routes: [{
      ...valid.routes[0], departures: [{ ...shipment, quantity: 0 }],
    }] });
    const zeroCargo = await open(1280);
    try {
      expect(await zeroCargo.locator("#status").innerText()).toContain(
        "quantity must be positive",
      );
      expect(await zeroCargo.locator("#routes article").count()).toBe(0);
    } finally {
      await zeroCargo.close();
    }
  });

  it("rejects malformed economics and treats external labels as text", async () => {
    response = JSON.stringify({
      ...valid, routes: [{ ...valid.routes[0], dispatchedWeightUnits: -1 }],
    });
    const invalid = await open(1280);
    try {
      expect(await invalid.locator("#status").innerText()).toContain("must be finite");
      expect(await invalid.locator("#routes article").count()).toBe(0);
    } finally {
      await invalid.close();
    }
    response = JSON.stringify({
      ...valid, routes: [{ ...valid.routes[0], from: '<img src=x onerror="alert(1)">' }],
    });
    const xss = await open(1280);
    try {
      expect(await xss.locator("#routes").innerText()).toContain('<img src=x onerror="alert(1)">');
      expect(await xss.locator("#routes img").count()).toBe(0);
    } finally {
      await xss.close();
    }
  });
});
