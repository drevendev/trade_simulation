import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

// Execute the existing native matcher regressions against isolated source
// mutations. Never rewrite the real checkout or weaken its physical guards.
const root = fileURLToPath(new URL("../../", import.meta.url));
const matcher = "src/simulation/marketClearing.ts";
const regression = "src/simulation/marketClearing.exactBuyBudget.test.ts";
const suite = "REQ-MARKET-003 exact local BUY authorization";
const clamp = "!Number.isFinite(requestedDebit) || scaled(requestedDebit) > remainingDebit";
const finalGuard = "if (nextCommitted > budget) {";

function replaceOnce(source: string, from: string, to: string): string {
  expect(source.split(from)).toHaveLength(2);
  return source.replace(from, to);
}

interface NativeReport {
  testResults: Array<{
    assertionResults: Array<{
      fullName: string;
      status: string;
      failureMessages: string[];
    }>;
  }>;
}

it("proves the exact BUY cap regressions detect independent guard removal (#1318)", () => {
  const sandbox = mkdtempSync(join(tmpdir(), "trade-buy-cap-mutation-"));
  try {
    cpSync(join(root, "src"), join(sandbox, "src"), { recursive: true });
    for (const file of ["package.json", "tsconfig.json", "vite.config.ts"]) {
      copyFileSync(join(root, file), join(sandbox, file));
    }
    symlinkSync(join(root, "node_modules"), join(sandbox, "node_modules"), "junction");
    const original = readFileSync(join(root, matcher), "utf8");
    const noClamp = replaceOnce(original, clamp, "!Number.isFinite(requestedDebit)");
    const noFinal = replaceOnce(original, finalGuard, "if (false) {");
    const neither = replaceOnce(noClamp, finalGuard, "if (false) {");
    const env = Object.fromEntries(Object.entries(process.env)
      .filter(([key]) => !key.startsWith("VITEST")));

    for (const variant of [
      { name: "original", source: original, failure: null },
      { name: "clamp removed", source: noClamp, failure: "Local clearing emitted buyer debit exceeds maxSpend" },
      { name: "final guard removed", source: noFinal, failure: null },
      { name: "both removed", source: neither, failure: "BUY_CAP_EXACT_GROSS_DEBIT" },
    ]) {
      writeFileSync(join(sandbox, matcher), variant.source);
      const report = join(sandbox, "mutation-result.json");
      rmSync(report, { force: true });
      const run = spawnSync(process.execPath, [
        join(sandbox, "node_modules", "vitest", "vitest.mjs"),
        "run", regression, "--testNamePattern", suite,
        "--reporter=json", "--outputFile", report, "--maxWorkers=1",
      ], { cwd: sandbox, env, encoding: "utf8", timeout: 60_000 });
      expect(run.error, variant.name).toBeUndefined();
      expect(run.signal, variant.name).toBeNull();
      expect(run.status, variant.name + "\n" + run.stderr).toBe(variant.failure === null ? 0 : 1);
      const result = JSON.parse(readFileSync(report, "utf8")) as NativeReport;
      expect(result.testResults, variant.name).toHaveLength(1);
      const cases = result.testResults[0]!.assertionResults
        .filter(test => test.fullName.includes(suite));
      console.info(variant.name, cases.map(test => [test.fullName, test.status]));
      expect(cases, variant.name).toHaveLength(6);
      const exactCase = (name: string) => {
        const matches = cases.filter(test => test.fullName.endsWith(name));
        expect(matches, variant.name + ": " + name).toHaveLength(1);
        return matches[0]!;
      };
      const passes = ["MAIN", "PRE_PRODUCTION"] as const;
      const witnesses = passes.flatMap(pass =>
        [[3, 0], [2, 0.5]].map(([net, tax]) =>
          exactCase(`never spends a rounded-away debit in ${pass}, net=${net}, tax=${tax}`)));
      const controls = passes.map(pass =>
        exactCase(`preserves exact saturation and under-cap positive lots in ${pass}`));
      for (const control of controls) {
        expect(control.status, variant.name + ": " + control.fullName).toBe("passed");
      }
      for (const witness of witnesses) {
        expect(witness.status, variant.name + ": " + witness.fullName)
          .toBe(variant.failure === null ? "passed" : "failed");
        if (variant.failure !== null) {
          expect(witness.failureMessages.join("\n"), variant.name + ": " + witness.fullName)
            .toContain(variant.failure);
        }
      }
    }
    expect(readFileSync(join(root, matcher), "utf8")).toBe(original);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}, 260_000);
