import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";

const script = readFileSync(new URL("../../docs/chapter-navigation.js", import.meta.url), "utf8");

function fixture() {
  const dom = new JSDOM(
    '<input id="keyboard-focus"><details class="chapter" id="first"><summary>First</summary></details>' +
    '<details class="chapter" id="second"><summary>Second</summary></details>',
    { url: "https://example.test/#late", runScripts: "outside-only" },
  );
  const { window } = dom;
  const { document } = window;
  const observe = vi.spyOn(window.MutationObserver.prototype, "observe");
  const disconnect = vi.spyOn(window.MutationObserver.prototype, "disconnect");
  const scrolled: string[] = [];
  Object.defineProperty(window.HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value(this: { id: string }) { scrolled.push(this.id); },
  });
  const first = document.getElementById("first")!;
  const second = document.getElementById("second")!;
  const focus = document.getElementById("keyboard-focus")!;
  focus.focus();
  window.eval(script);
  function insert(id: string) {
    const target = document.createElement("div");
    target.id = id;
    first.appendChild(target);
    return target;
  }
  function pageEvent(type: "pagehide" | "pageshow", persisted: boolean) {
    const event = new window.Event(type);
    Object.defineProperty(event, "persisted", { value: persisted });
    window.dispatchEvent(event);
  }
  return { dom, window, document, first, second, focus, observe, disconnect, scrolled, insert, pageEvent };
}

describe("published chapter navigation observer lifecycle", () => {
  it("disconnects after late resolution without moving keyboard focus or opening other chapters", async () => {
    const f = fixture();
    try {
      expect(f.document.activeElement).toBe(f.focus);
      expect(f.observe).toHaveBeenCalledTimes(2);
      expect(f.disconnect).not.toHaveBeenCalled();
      expect(f.first.hasAttribute("open")).toBe(false);
      f.insert("late");
      await setImmediate();
      expect(f.first.hasAttribute("open")).toBe(true);
      expect(f.second.hasAttribute("open")).toBe(false);
      expect(f.scrolled).toEqual(["late"]);
      expect(f.document.activeElement).toBe(f.focus);
      expect(f.disconnect).toHaveBeenCalledTimes(1);

      // More child mutations must not re-open or scroll the resolved chapter.
      f.first.removeAttribute("open");
      f.insert("unrelated");
      await setImmediate();
      expect(f.first.hasAttribute("open")).toBe(false);
      expect(f.scrolled).toEqual(["late"]);
      expect(f.disconnect).toHaveBeenCalledTimes(1);
    } finally { f.dom.window.close(); }
  });

  it("stops pending work on pagehide and only re-arms on a persisted pageshow", async () => {
    const f = fixture();
    try {
      expect(f.observe).toHaveBeenCalledTimes(2);
      f.pageEvent("pagehide", true);
      expect(f.disconnect).toHaveBeenCalledTimes(1);
      const oldTarget = f.insert("late");
      await setImmediate();
      expect(f.first.hasAttribute("open")).toBe(false);
      expect(f.scrolled).toEqual([]);
      oldTarget.remove();

      f.pageEvent("pageshow", false);
      expect(f.observe).toHaveBeenCalledTimes(2);
      f.pageEvent("pageshow", true);
      expect(f.observe).toHaveBeenCalledTimes(4);
      expect(f.disconnect).toHaveBeenCalledTimes(1);
      f.insert("late");
      await setImmediate();
      expect(f.first.hasAttribute("open")).toBe(true);
      expect(f.scrolled).toEqual(["late"]);
      expect(f.disconnect).toHaveBeenCalledTimes(2);
      expect(f.document.activeElement).toBe(f.focus);
    } finally { f.dom.window.close(); }
  });

  it("disconnects the previous subscription when the fragment changes", async () => {
    const f = fixture();
    try {
      f.window.history.replaceState(null, "", "#replacement");
      f.window.dispatchEvent(new f.window.Event("hashchange"));
      expect(f.disconnect).toHaveBeenCalledTimes(1);
      expect(f.observe).toHaveBeenCalledTimes(4);

      f.insert("late");
      await setImmediate();
      expect(f.first.hasAttribute("open")).toBe(false);
      expect(f.scrolled).toEqual([]);
      expect(f.disconnect).toHaveBeenCalledTimes(1);

      f.insert("replacement");
      await setImmediate();
      expect(f.first.hasAttribute("open")).toBe(true);
      expect(f.scrolled).toEqual(["replacement"]);
      expect(f.disconnect).toHaveBeenCalledTimes(2);
    } finally { f.dom.window.close(); }
  });
});
