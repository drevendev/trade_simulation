import { build } from "vite";
import { readFile, writeFile } from "node:fs/promises";

// GitHub Pages serves docs/ directly. Keep the executable self-contained so
// the complete recording works offline too. Normalize Git line endings.
const output = new URL("../../docs/play/trade.js", import.meta.url);
const recording = await readFile(new URL("../../docs/run.csv", import.meta.url), "utf8");
const result = await build({
  configFile: false,
  define: { RECORDED_CSV: JSON.stringify(recording.replaceAll("\r\n", "\n")) },
  build: {
    lib: { entry: "src/game/main.ts", name: "Tradecraft", formats: ["iife"] },
    write: false,
    minify: false,
    target: "es2022",
  },
});
const [bundle] = Array.isArray(result) ? result : [result];
const code = "// Built by npm run build:game. Source in src/game/.\n" +
  bundle.output[0].code.replaceAll("\r\n", "\n");
if (process.argv.includes("--check")) {
  if ((await readFile(output, "utf8")).replaceAll("\r\n", "\n") !== code)
    throw Error("Run npm run build:game to update the Pages game.");
} else {
  await writeFile(output, code);
}
