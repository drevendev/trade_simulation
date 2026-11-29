/** Read-only first run using the same canonical generator as the M4 Pages preview. */
import { fileURLToPath } from "node:url";

// Supported stable release lines for the pinned Vite/Vitest/jsdom toolchain.
const [major, minor, patch] = process.versions.node.split(".").map(Number);
const supported = (major === 22 && (minor > 22 || (minor === 22 && patch >= 2))) ||
  (major === 24 && minor >= 15) || major === 26;
if (!supported) {
  throw new Error("Use Node.js 22.22.2+ (22.x), 24.15.0+ (24.x), or 26.x for the M4 quickstart; CI tested 26.13.1. Install a supported Node version, then run npm ci.");
}

let createServer;
try {
  ({ createServer } = await import("vite"));
} catch (error) {
  if (error?.code !== "ERR_MODULE_NOT_FOUND") throw error;
  throw new Error("Install the repository dependencies with npm ci before running the M4 quickstart.", { cause: error });
}

const root = fileURLToPath(new URL("../../", import.meta.url));
const server = await createServer({
  root,
  configFile: false,
  server: { middlewareMode: true },
  appType: "custom",
  logLevel: "silent",
});

try {
  const { createM4PreviewWorld, generateM4Preview } =
    await server.ssrLoadModule("/src/diagnostics/m4Preview.ts");
  const { scenario, region, totals } = generateM4Preview(createM4PreviewWorld());
  const lines = [
    "Canonical M4 closed-economy run (executed TypeScript engine)",
    `Scenario: ${scenario.scenarioId} (one-region preview fixture)`,
    `Region: ${region.name}`,
    `Seed: ${scenario.seed}; ticks: ${scenario.ticksExecuted}; config: ${scenario.configVersion}`,
    "Cumulative totals across all executed ticks:",
    `Production output: ${totals.outputProduced} mixed goods units`,
    `Gross wages paid: ${totals.grossWagesPaid} ${region.currencyCode}`,
    `Household purchases: ${totals.householdPurchaseQuantity} mixed goods units`,
    `Capital formed: ${totals.capitalBuilt} ${region.capitalUnitLabel}`,
    "This fixture demonstrates deterministic execution, not sustained economic activity or economic health.",
  ];
  process.stdout.write(lines.join("\n") + "\n");
} finally {
  await server.close();
}
