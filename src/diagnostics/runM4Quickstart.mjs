/** Read-only first run using the same canonical generator as the M4 Pages preview. */
import { fileURLToPath } from "node:url";

if (Number(process.versions.node.split(".")[0]) < 22) {
  throw new Error("The M4 quickstart requires Node.js 22 or newer.");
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
    `Production output: ${totals.outputProduced} mixed goods units`,
    `Gross wages paid: ${totals.grossWagesPaid} ${region.currencyCode}`,
    `Household purchases: ${totals.householdPurchaseQuantity} mixed goods units`,
    `Capital formed: ${totals.capitalBuilt} ${region.capitalUnitLabel}`,
  ];
  process.stdout.write(lines.join("\n") + "\n");
} finally {
  await server.close();
}
