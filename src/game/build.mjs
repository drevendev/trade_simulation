import { build } from "vite";
import { readFile, writeFile } from "node:fs/promises";

// Inline the worker code, never a world or its results. This also allows
// opening docs/index.html directly, where a file:// worker URL would fail.
async function bundle(entry, define = {}) {
  const result = await build({
    configFile: false, define,
    build: {
      lib: { entry: "src/game/" + entry + ".ts", name: "Tradecraft", formats: ["iife"] },
      write: false, minify: entry === "worker", target: "es2022",
    },
  });
  const [output] = Array.isArray(result) ? result : [result];
  return output.output[0].code.replaceAll("\r\n", "\n");
}

const worker = await bundle("worker");
const code = "// Built by npm run build:game. Source in src/game/.\n" +
  await bundle("main", { VALLEY_WORKER: JSON.stringify(worker) });
const output = new URL("../../docs/play/trade.js", import.meta.url);
if (process.argv.includes("--check")) {
  if ((await readFile(output, "utf8")).replaceAll("\r\n", "\n") !== code)
    throw Error("Run npm run build:game to update the Pages game.");
} else {
  await writeFile(output, code);
}
