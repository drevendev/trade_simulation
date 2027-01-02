import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildInitialWorld } from "../simulation/worldState";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import { createMinimalConfig, generateEarlyM1Preview } from "./earlyPreviewFixtures";
import { generateM1Preview, type M1Preview } from "./m1Preview";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

function readM1Preview(): M1Preview {
  return JSON.parse(readFileSync(`${repoRoot}docs/m1-preview.json`, "utf8")) as M1Preview;
}

// Compare the checked-in artifact with independently executed fixture output.
// This verification never writes to the checkout.

describe("M1 Milestone Preview diagnostic artifact (REQ-VISUALIZATION-004)", () => {
  it("matches the checked-in receipt to the current deterministic generator", () => {
    expect(readM1Preview()).toEqual(generateEarlyM1Preview());
  });

  it("declares the M1 milestone", () => {
    const preview = readM1Preview();
    expect(preview.milestone).toBe("M1");
  });

  it("declares REQ-VISUALIZATION-004 as the requirement", () => {
    const preview = readM1Preview();
    expect(preview.requirement).toBe("REQ-VISUALIZATION-004");
  });

  it("exposes scenario ID, seed and config version", () => {
    const preview = readM1Preview();
    expect(preview.scenario.scenarioId).toBeDefined();
    expect(preview.scenario.seed).toBeDefined();
    expect(preview.scenario.configVersion).toBeDefined();
  });

  it("exposes non-zero world topology counts", () => {
    const preview = readM1Preview();
    const topology = preview.worldTopology;

    expect(topology.stateCount).toBeGreaterThan(0);
    expect(topology.regionCount).toBeGreaterThan(0);
    expect(topology.currencyCount).toBeGreaterThan(0);
    expect(topology.clanCount).toBeGreaterThan(0);
    expect(topology.cohortCount).toBeGreaterThan(0);
    expect(topology.productionUnitCount).toBeGreaterThan(0);
  });

  it("exposes State details with counts and currency bindings", () => {
    const preview = readM1Preview();

    expect(preview.states.length).toBeGreaterThan(0);
    for (const state of preview.states) {
      expect(state.stateId).toBeDefined();
      expect(state.name).toBeDefined();
      expect(state.currencyId).toBeDefined();
      expect(state.regionCount).toBeGreaterThanOrEqual(0);
    }
  });

  it("exposes Currency details with issuer authority bindings", () => {
    const preview = readM1Preview();

    expect(preview.currencies.length).toBeGreaterThan(0);
    for (const currency of preview.currencies) {
      expect(currency.currencyId).toBeDefined();
      expect(currency.code).toBeDefined();
      // issuerAuthorityId may be null
    }
  });

  it("exposes Region details with State control assignment", () => {
    const preview = readM1Preview();

    expect(preview.regions.length).toBeGreaterThan(0);
    for (const region of preview.regions) {
      expect(region.regionId).toBeDefined();
      expect(region.name).toBeDefined();
      expect(region.settlementCurrencyId).toBeDefined();
      // controllerStateId may be null
    }
  });

  it("exposes Clan details with names", () => {
    const preview = readM1Preview();

    expect(preview.clans.length).toBeGreaterThan(0);
    for (const clan of preview.clans) {
      expect(clan.clanId).toBeDefined();
      expect(clan.name).toBeDefined();
    }
  });

  it("generates deterministically from baseline scenario with seed 42", () => {
    const config = createMinimalConfig();
    const worldState1 = buildInitialWorld(baselineScenario, baselineDefinitionPack, config, 42);
    const preview1 = generateM1Preview(worldState1);

    const worldState2 = buildInitialWorld(baselineScenario, baselineDefinitionPack, config, 42);
    const preview2 = generateM1Preview(worldState2);

    // Both generated previews must be identical
    expect(JSON.stringify(preview1, null, 2)).toBe(JSON.stringify(preview2, null, 2));
  });

  it("produces a valid one-way read-only diagnostic artifact", () => {
    const preview = readM1Preview();

    // Must be serializable (no functions or symbols)
    const serialized = JSON.stringify(preview);
    expect(serialized).toBeDefined();

    // Must not reference or expose mutable domain objects
    expect(serialized).not.toContain("Map");
    expect(serialized).not.toContain("Set");

    // Must include the requirement ID for traceability
    expect(preview.requirement).toBe("REQ-VISUALIZATION-004");
  });
});

describe("docs/research.html M1 preview panel wiring", () => {
  it("fetches the static one-way diagnostic artifact for M1", () => {
    const html = readFileSync(`${repoRoot}docs/research.html`, "utf8");

    // M1 preview must be referenced in the HTML
    expect(html).toContain("m1-preview.json");
  });

  it("does not import or reference mutable simulation modules in preview", () => {
    const html = readFileSync(`${repoRoot}docs/research.html`, "utf8");

    // Preview must not reference simulation internals that could mutate state
    const m1PreviewMatch = html.match(/<script[^>]*id="m1-preview[^"]*"[^>]*>[\s\S]*?<\/script>/);
    if (m1PreviewMatch) {
      const m1Script = m1PreviewMatch[0];
      expect(m1Script).not.toContain("src/simulation");
      expect(m1Script).not.toContain("buildInitialWorld");
    }
  });
});
