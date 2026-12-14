import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createM4PreviewWorld, generateM4Preview } from "./m4Preview";

const root = fileURLToPath(new URL("../../", import.meta.url));
const command = () => execFileSync(process.execPath, ["src/diagnostics/runM4Quickstart.mjs"], {
  cwd: root, encoding: "utf8", timeout: 30_000,
}).replace(/\r\n/g, "\n");

describe("M4 first-run quickstart (#963)", () => {
  it("executes two fresh canonical runs and reports actual totals with units", () => {
    const first = command();
    expect(command()).toBe(first);
    const { scenario, region, totals } = generateM4Preview(createM4PreviewWorld());
    expect(scenario.seed).toBe(42);
    expect(scenario.ticksExecuted).toBe(60);
    expect(first).toContain("executed TypeScript engine");
    expect(first).toContain(`Scenario: ${scenario.scenarioId} (one-region preview fixture)`);
    expect(first).toContain(`Seed: ${scenario.seed}; ticks: ${scenario.ticksExecuted}; config: ${scenario.configVersion}`);
    expect(first).toContain(`Region: ${region.name}`);
    expect(first).toContain("Cumulative totals across all executed ticks:");
    expect(first).toContain("This fixture demonstrates deterministic execution, not sustained economic activity or economic health.");
    expect(first).toContain(`Production output: ${totals.outputProduced} mixed goods units`);
    expect(first).toContain(`Gross wages paid: ${totals.grossWagesPaid} ${region.currencyCode}`);
    expect(first).toContain(`Household purchases: ${totals.householdPurchaseQuantity} mixed goods units`);
    expect(first).toContain(`Capital formed: ${totals.capitalBuilt} ${region.capitalUnitLabel}`);
    const readme = readFileSync(join(root, "README.md"), "utf8").replace(/\r\n/g, "\n");
    const excerpt = first.split("Cumulative totals across all executed ticks:\n")[1]!
      .split("\n").slice(0, 4).join("\n");
    expect(readme).toContain(excerpt);
    expect(totals.outputProduced).toBeGreaterThan(0);
    expect(totals.grossWagesPaid).toBeGreaterThan(0);
    expect(totals.householdPurchaseQuantity).toBeGreaterThan(0);
    expect(totals.capitalBuilt).toBeGreaterThan(0);
  }, 75_000);

  it("fails with actionable setup instructions without installed dependencies", () => {
    const isolated = mkdtempSync(join(tmpdir(), "m4-quickstart-"));
    try {
      const script = join(isolated, "runM4Quickstart.mjs");
      copyFileSync(join(root, "src/diagnostics/runM4Quickstart.mjs"), script);
      const result = spawnSync(process.execPath, [script], {
        cwd: isolated, encoding: "utf8", timeout: 10_000,
      });
      expect(result.error).toBeUndefined();
      expect(result.signal).toBeNull();
      expect(result.status).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("Install the repository dependencies with npm ci before running the M4 quickstart.");
    } finally {
      rmSync(isolated, { recursive: true, force: true });
    }
  });
});
