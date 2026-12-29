import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string): string =>
  readFileSync(new URL(`../../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

const pagesBase = "https://drevendev.github.io/trade_simulation/";

describe("M5 preview discovery from README (#1086)", () => {
  it("links directly to the same read-only technical preview as the main viewer", () => {
    const readme = read("README.md");
    const viewer = readme.split(/\n\s*\n/).find(block => block.startsWith("**Interactive viewer:**"));
    expect(viewer).toBeDefined();
    const link = viewer?.match(/\[M5 Trade & FX technical preview \(read-only; static sample\)\]\(([^)]+)\)/);
    expect(link?.[1]).toBe(pagesBase + "m5.html");
    expect(read("docs/research.html")).toContain('href="./m5.html"');
    const preview = read("docs/m5.html");
    expect(preview).toContain("M5 · MILESTONE PREVIEW");
    expect(preview).toContain("Read-only evidence from a completed canonical simulation tick");
  });

  it("keeps the linked preview backed by both dispatch and arrival artifacts", () => {
    const preview = read("docs/m5.html");
    for (const name of ["m5-preview.json", "m5-arrival.json"]) {
      expect(preview).toContain(`fetchReceipt("./${name}")`);
      expect(JSON.parse(read(`docs/${name}`))).toBeTypeOf("object");
    }
  });
});
