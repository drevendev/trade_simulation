import { describe, expect, it } from "vitest";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import { createDefaultSimulationConfig } from "../config/simulationConfig";
import type { CurrencyId, RegionId } from "../domain/id";
import { buildInitialWorld } from "./worldState";
import { executeStatefulTick } from "./statefulTickOrchestrator";
import { executeTick, type PhaseHandler } from "./tickOrchestrator";
import { addLedgerRecord, createEmptyTickLedger, validateZeroFlowReconciliation,
  type MoneyFlowRecord, type GoodFlowRecord, type PhysicalLossRecord } from "./ledger";

const money = (delta: number): MoneyFlowRecord => ({
  type: "MONEY", tick: 1, phase: 1, reason: "transfer", currencyId: "cur:1" as CurrencyId,
  ownerType: "state", ownerKey: "s:1", delta,
});
const good = (delta: number): GoodFlowRecord => ({
  type: "GOOD", tick: 1, phase: 1, reason: "transfer", goodId: "grain",
  holderType: "state", holderKey: "s:1", bucket: "public", delta,
});
const cases = [["MONEY", money], ["GOOD", good]] as const;

describe("finite ledger transfers (#1387)", () => {
  for (const [category, record] of cases) {
    it.each([NaN, Infinity, -Infinity])(`rejects ${category} delta %s at append and reconciliation`, delta => {
      const empty = createEmptyTickLedger(1);
      expect(() => addLedgerRecord(empty, record(delta))).toThrow(/delta must be finite/);
      expect(empty.records).toEqual([]);
      const other = category === "MONEY" ? good(7) : money(7);
      const errors = validateZeroFlowReconciliation({ tick: 1, records: [
        record(10), record(delta), record(-10), other,
      ] });
      expect(errors).toHaveLength(2);
      expect(errors?.some(e => e.category === category && !Number.isFinite(e.residual))).toBe(true);
      expect(errors?.some(e => e.category === other.type && e.residual === 7)).toBe(true);
    });

    it(`rejects overflow of individually finite ${category} deltas`, () => {
      const max = Number.MAX_VALUE;
      const records = [record(max), record(max), record(-max), record(-max)];
      let ledger = createEmptyTickLedger(1);
      for (const r of records) ledger = addLedgerRecord(ledger, r);
      expect(validateZeroFlowReconciliation(ledger)?.[0]).toMatchObject({ category, residual: Infinity });
    });

    it.each([NaN, Infinity, -Infinity])(`stops both tick executors for preassembled ${category} delta %s`, delta => {
      const world = buildInitialWorld(baselineScenario, baselineDefinitionPack, createDefaultSimulationConfig(), 42);
      const seen: number[] = [];
      const handler: PhaseHandler = (_world, context) => {
        seen.push(context.phase);
        return context.phase === 1 ? { ...context, currentLedger: {
          tick: context.tick, records: [record(delta)],
        } } : context;
      };
      const plain = executeTick(world, 1, world.pendingTransitions, handler);
      expect(plain.phaseBoundaryError?.phase).toBe(1);
      expect(seen).toEqual([0, 1]);
      seen.length = 0;
      const observed: number[] = [];
      const stateful = executeStatefulTick(world, 1, handler, (_phase, w) => w,
        phase => { observed.push(phase); });
      expect(stateful.phaseBoundaryError?.phase).toBe(1);
      expect(seen).toEqual([0, 1]);
      expect(observed).toEqual([0]);
      expect(stateful.world).toBe(world);
    });
  }

  it("preserves finite balanced transfers and one-sided physical losses", () => {
    const loss: PhysicalLossRecord = {
      type: "PHYSICAL_LOSS", tick: 1, phase: 1, reason: "spoilage",
      resourceType: "good", resourceId: "grain", locationKey: "r:1" as RegionId,
      amount: 5, cause: "spoilage",
    };
    const records = [money(-10), money(10), good(-4), good(4), loss];
    const ledger = records.reduce(addLedgerRecord, createEmptyTickLedger(1));
    expect(validateZeroFlowReconciliation(ledger)).toBeNull();
    expect(validateZeroFlowReconciliation(addLedgerRecord(ledger, good(2)))).toEqual([
      { category: "GOOD", key: "grain", residual: 2 },
    ]);
  });
});
