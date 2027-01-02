import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../", import.meta.url));
const milestones = ["m1", "m2", "m3"] as const;
const receiptPath = (base: string, milestone: string) => join(base, "docs", milestone + "-preview.json");
const testPath = (milestone: string) => "src/diagnostics/" + milestone + "Preview.test.ts";
const equalityTest = {
  m1: "matches the checked-in receipt to the current deterministic generator",
  m2: "matches the checked-in receipt to the current deterministic generator",
  m3: "publishes docs/m3-preview.json matching the generator output",
} as const;

// Run the actual preview suites, not a mock of their file readers or generators.
// The disposable source copy preserves import.meta.url-relative paths, while sharing
// only the installed dependencies. The real checked-in receipts are never corrupted.
function runPreviewTests(scratch: string, selected: readonly string[]) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("VITEST")) delete env[key];
  }
  const result = spawnSync(process.execPath, [
    join(scratch, "node_modules", "vitest", "vitest.mjs"),
    "run", "--config", "vite.config.ts", "--maxWorkers=1", "--reporter=verbose",
    ...selected.map(testPath),
  ], { cwd: scratch, env, encoding: "utf8", timeout: 45_000, maxBuffer: 8 * 1024 * 1024 });
  if (result.error) throw result.error;
  const output = result.stdout + "\n" + result.stderr;
  expect(result.signal, output).toBeNull();
  return { status: result.status, output };
}

describe("early Pages receipts remain read-only (#1399)", () => {
  it("passes on pristine bytes and rejects each stale or malformed receipt without repairing it", () => {
    const scratch = mkdtempSync(join(tmpdir(), "early-preview-readonly-"));
    try {
      cpSync(join(root, "src"), join(scratch, "src"), { recursive: true });
      mkdirSync(join(scratch, "docs"));
      for (const file of ["package.json", "tsconfig.json", "vite.config.ts", "docs/research.html"]) {
        copyFileSync(join(root, file), join(scratch, file));
      }
      symlinkSync(join(root, "node_modules"), join(scratch, "node_modules"), "junction");
      const original = milestones.map(milestone => readFileSync(receiptPath(root, milestone), "utf8"));
      milestones.forEach((milestone, index) => {
        writeFileSync(receiptPath(scratch, milestone), original[index]!, "utf8");
      });
      const assertBytes = (expected: readonly string[]) => {
        milestones.forEach((milestone, index) => {
          expect(readFileSync(receiptPath(scratch, milestone), "utf8"), milestone).toBe(expected[index]);
          expect(readFileSync(receiptPath(root, milestone), "utf8"), "real " + milestone).toBe(original[index]);
        });
      };

      const clean = runPreviewTests(scratch, milestones);
      expect(clean.status, clean.output).toBe(0);
      assertBytes(original);

      for (const [index, milestone] of milestones.entries()) {
        const path = receiptPath(scratch, milestone);
        const stale = JSON.stringify({ ...JSON.parse(original[index]!), __stalePreviewProbe: true });
        for (const [corruption, expectedError] of [
          [stale, "AssertionError"],
          ["{ malformed preview", "SyntaxError"],
        ] as const) {
          writeFileSync(path, corruption, "utf8");
          const expected = [...original];
          expected[index] = corruption;
          const failure = runPreviewTests(scratch, [milestone]);
          expect(failure.status, failure.output).toBe(1);
          // A startup/configuration failure does not count as a successful negative control.
          expect(failure.output).toContain(equalityTest[milestone]);
          expect(failure.output).toContain(expectedError);
          assertBytes(expected);
        }
        writeFileSync(path, original[index]!, "utf8");
      }
      assertBytes(original);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }, 360_000);
});
