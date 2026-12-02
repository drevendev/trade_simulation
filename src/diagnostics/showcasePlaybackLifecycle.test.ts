import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";

const script = readFileSync(new URL("../../docs/showcase.js", import.meta.url), "utf8");

function fixture() {
  const dom = new JSDOM(
    '<select id="showcase-milestone"><option value="m4">M4</option></select>' +
    '<input type="range" id="spotlight-tick"><button id="spotlight-play"></button>' +
    '<p id="spotlight-readout"></p><dl id="spotlight-metrics"></dl>' +
    '<p id="m4-run-summary"></p><h2 id="showcase-player-title"></h2>' +
    '<span id="showcase-mode-tag"></span><span id="showcase-mode-subtitle"></span>' +
    '<p id="showcase-run-description"></p><p id="showcase-source"></p>',
    { url: "https://example.test/", runScripts: "outside-only" },
  );
  const { window } = dom;
  const timers = new Map<number, () => void>();
  let nextId = 0;
  Object.defineProperty(window, "setInterval", {
    configurable: true,
    value(callback: () => void) {
      timers.set(++nextId, callback);
      return nextId;
    },
  });
  Object.defineProperty(window, "clearInterval", {
    configurable: true,
    value(id: number) { timers.delete(id); },
  });
  const slider = window.document.getElementById("spotlight-tick") as HTMLInputElement;
  const play = window.document.getElementById("spotlight-play") as HTMLButtonElement;
  const readout = window.document.getElementById("spotlight-readout")!;
  window.eval(script);
  window.eval(`window.showcaseSavedRun.ready("m4", {
    scenario: { scenarioId: "test", ticksExecuted: 10 },
    region: { goodsUnitLabel: "goods", workerUnitLabel: "workers", currencyCode: "ALP", capitalUnitLabel: "capital" },
    samples: [0, 5, 9].map(tick => ({
      tick, outputProduced: 1, employedWorkers: 1, grossWagesPaid: 1,
      essentialCoverage: 0.5, installedCapital: 1,
    })),
  });`);
  function pageEvent(type: "pagehide" | "pageshow", persisted: boolean) {
    const event = new window.Event(type);
    Object.defineProperty(event, "persisted", { value: persisted });
    window.dispatchEvent(event);
  }
  function advance() {
    for (const callback of [...timers.values()]) callback();
  }
  return { dom, timers, slider, play, readout, pageEvent, advance };
}

describe("published saved-run playback across page lifecycle", () => {
  it.each([true, false])("stops on pagehide (persisted=%s) without visibilitychange", persisted => {
    const f = fixture();
    try {
      expect(f.slider.value).toBe("0");
      f.play.click();
      expect(f.timers.size).toBe(1);
      expect(f.play.getAttribute("aria-pressed")).toBe("true");
      expect(f.readout.getAttribute("aria-live")).toBe("off");
      f.advance();
      expect(f.slider.value).toBe("1");
      f.pageEvent("pagehide", persisted);
      expect(f.timers.size).toBe(0);
      expect(f.play.getAttribute("aria-pressed")).toBe("false");
      expect(f.readout.getAttribute("aria-live")).toBe("polite");
      expect(f.play.textContent).toContain("Play");
      f.advance();
      expect(f.slider.value).toBe("1");
      expect(f.readout.textContent).toContain("tick 5");

      f.pageEvent("pageshow", persisted);
      expect(f.timers.size).toBe(0);
      expect(f.slider.value).toBe("1");
      f.play.click();
      expect(f.timers.size).toBe(1);
      f.advance();
      expect(f.slider.value).toBe("2");
      expect(f.timers.size).toBe(0);
    } finally { f.dom.window.close(); }
  });

  it("leaves an idle selected sample and controls intact", () => {
    const f = fixture();
    try {
      f.slider.value = "1";
      f.slider.dispatchEvent(new f.dom.window.Event("input"));
      f.pageEvent("pagehide", true);
      f.pageEvent("pageshow", true);
      expect(f.timers.size).toBe(0);
      expect(f.slider.value).toBe("1");
      expect(f.readout.textContent).toContain("tick 5");
      expect(f.play.disabled).toBe(false);
      expect(f.play.getAttribute("aria-pressed")).toBe("false");
    } finally { f.dom.window.close(); }
  });
});
