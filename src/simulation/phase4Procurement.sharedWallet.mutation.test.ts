import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

// Run actual handler regressions in an isolated copy. The real source is never edited.
const root = fileURLToPath(new URL("../../", import.meta.url));
const handler = "src/simulation/m4ClosedEconomyOrchestrator.ts";
const regression = "src/simulation/phase4Procurement.sharedWallet.test.ts";
const suite = "Phase-4 aggregate gross wallet guard (#1322)";
const exactBlock = [
  "    const remainingByWallet = new Map<string, bigint>();",
  "    for (const allocation of allocations) {",
  "      const key = JSON.stringify([actorRefKey(allocation.buyer), allocation.marketCurrencyId]);",
  "      const remaining = remainingByWallet.get(key) ?? scaledCash(",
  "        readActorWallet(world, allocation.buyer).get(allocation.marketCurrencyId) ?? 0,",
  "      );",
  "      const debit = scaledCash(allocation.quantity * allocation.buyerGrossUnitPrice);",
  "      if (debit > remaining) {",
  '        throw new Error(`Phase-4 aggregate gross procurement exceeds opening wallet ${key}`);',
  "      }",
  "      remainingByWallet.set(key, remaining - debit);",
  "    }",
].join("\n");
const roundedBlock = [
  "    const spentByWallet = new Map<string, number>();",
  "    for (const allocation of allocations) {",
  "      const key = JSON.stringify([actorRefKey(allocation.buyer), allocation.marketCurrencyId]);",
  "      const opening = readActorWallet(world, allocation.buyer).get(allocation.marketCurrencyId) ?? 0;",
  "      const spent = (spentByWallet.get(key) ?? 0) + allocation.quantity * allocation.buyerGrossUnitPrice;",
  "      if (spent > opening) {",
  '        throw new Error(`Phase-4 aggregate gross procurement exceeds opening wallet ${key}`);',
  "      }",
  "      spentByWallet.set(key, spent);",
  "    }",
].join("\n");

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

it("detects rounded aggregation and omission of collected tax independently (#1322)", () => {
  const sandbox = mkdtempSync(join(tmpdir(), "trade-phase4-wallet-mutation-"));
  try {
    cpSync(join(root, "src"), join(sandbox, "src"), { recursive: true });
    for (const file of ["package.json", "tsconfig.json", "vite.config.ts"]) {
      copyFileSync(join(root, file), join(sandbox, file));
    }
    symlinkSync(join(root, "node_modules"), join(sandbox, "node_modules"), "junction");
    const original = readFileSync(join(root, handler), "utf8");
    const rounded = replaceOnce(original, exactBlock, roundedBlock);
    const netOnly = replaceOnce(original, exactBlock, exactBlock.replace(
      "allocation.quantity * allocation.buyerGrossUnitPrice",
      "allocation.quantity * allocation.sellerNetUnitPrice",
    ));
    // Exact IDs declared in the parameterized shared-wallet regression.
    const names = ["SW01", "SW02", "SW03", "SW04", "SW05", "SW06", "SW07"];
    // SW01/SW02: rounded-away excess in either group order; SW05: tax-only shortfall.
    const env = Object.fromEntries(Object.entries(process.env)
      .filter(([key]) => !key.startsWith("VITEST")));

    for (const variant of [
      { name: "original", source: original, failures: [] },
      { name: "rounded aggregation", source: rounded, failures: names.slice(0, 2) },
      { name: "net only", source: netOnly, failures: [names[4]!] },
    ]) {
      writeFileSync(join(sandbox, handler), variant.source);
      const report = join(sandbox, "mutation-result.json");
      rmSync(report, { force: true });
      const run = spawnSync(process.execPath, [
        join(sandbox, "node_modules", "vitest", "vitest.mjs"),
        "run", regression, "--reporter=json", "--outputFile", report, "--maxWorkers=1",
      ], { cwd: sandbox, env, encoding: "utf8", timeout: 60_000 });
      expect(run.error, variant.name).toBeUndefined();
      expect(run.signal, variant.name).toBeNull();
      expect(run.status, variant.name + "\n" + run.stderr).toBe(variant.failures.length ? 1 : 0);
      const result = JSON.parse(readFileSync(report, "utf8")) as NativeReport;
      expect(result.testResults, variant.name).toHaveLength(1);
      const cases = result.testResults[0]!.assertionResults;
      const observed = cases.map(({ fullName, status }) => ({ fullName, status }));
      const diagnostic = variant.name + ": " + JSON.stringify(observed);
      console.log("Phase-4 wallet mutation outcomes: " + diagnostic);
      expect(cases, diagnostic).toHaveLength(names.length);
      for (const name of names) {
        const matches = cases.filter(test => test.fullName === suite + " " + name);
        expect(matches, diagnostic + "; expected exact ID " + name).toHaveLength(1);
        const test = matches[0]!;
        const failure = variant.failures.includes(name);
        expect(test.status, variant.name + ": " + name).toBe(failure ? "failed" : "passed");
        if (failure) {
          expect(test.failureMessages.join("\n"), variant.name + ": " + name)
            .toMatch(/to throw an error/i);
        }
      }
    }
    expect(readFileSync(join(root, handler), "utf8")).toBe(original);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}, 200_000);
