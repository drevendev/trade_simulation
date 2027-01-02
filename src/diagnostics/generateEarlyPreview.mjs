/** Explicitly generate, inspect or verify the early Pages receipts. Never invoked by test setup. */
import { deepStrictEqual } from "node:assert";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const [milestone, mode, ...extra] = process.argv.slice(2);
if (!["m1", "m2", "m3"].includes(milestone) ||
    !["--check", "--write", "--stdout"].includes(mode) || extra.length) {
  throw new Error("Usage: node src/diagnostics/generateEarlyPreview.mjs m1|m2|m3 --check|--write|--stdout");
}
const root = fileURLToPath(new URL("../../", import.meta.url));
const artifact = fileURLToPath(new URL("../../docs/" + milestone + "-preview.json", import.meta.url));
const server = await createServer({ root, configFile: false, server: { middlewareMode: true }, appType: "custom", logLevel: "silent" });
try {
  const fixtures = await server.ssrLoadModule("/src/diagnostics/earlyPreviewFixtures.ts");
  const generators = { m1: fixtures.generateEarlyM1Preview, m2: fixtures.generateEarlyM2Preview, m3: fixtures.generateEarlyM3Preview };
  const expected = generators[milestone]();
  const json = JSON.stringify(expected, null, 2) + (milestone === "m3" ? "\n" : "");
  if (mode === "--stdout") process.stdout.write(json);
  else if (mode === "--write") await writeFile(artifact, json, "utf8");
  else deepStrictEqual(JSON.parse(await readFile(artifact, "utf8")), JSON.parse(json), artifact + " is stale");
} finally {
  await server.close();
}
