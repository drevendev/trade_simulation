import { describe, expect, it } from "vitest";
import { baselineScenario } from "../config/fixtures/baselineScenario";
import { baselineDefinitionPack } from "../config/fixtures/baselineDefinitionPack";
import { createDefaultSimulationConfig } from "../config/simulationConfig";
import { buildInitialWorld } from "./worldState";
import { executePhase, executeTick, initializeTickContext, noOpPhaseHandler, type TickContext } from "./tickOrchestrator";
import { executeStatefulTick } from "./statefulTickOrchestrator";

describe("canonical tick identity (#1398)", () => {
  const world = buildInitialWorld(baselineScenario, baselineDefinitionPack, createDefaultSimulationConfig(), 42);
  const pending = world.pendingTransitions;
  const phases = Array.from({ length: 16 }, (_, i) => i);

  it.each([-1, 16, 1.5, NaN, Infinity, -Infinity])("refuses invalid phase %s before invoking the handler", phase => {
    let calls = 0;
    expect(() => executePhase(phase, (_w, ctx) => { calls++; return ctx; }, world, initializeTickContext(1, 42), pending)).toThrow(/Invalid phase/);
    expect(calls).toBe(0);
  });

  it.each([-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])("refuses invalid tick %s before dispatch", tick => {
    expect(() => executeTick(world, tick, pending, () => { throw Error("handler called"); })).toThrow(/Invalid tick/);
    expect(() => executeStatefulTick(world, tick, noOpPhaseHandler, (_phase, w) => w)).toThrow(/Invalid tick/);
  });

  const corruptions: [string, (c: TickContext) => TickContext][] = [
    ["tick", c => ({ ...c, tick: c.tick + 1 })],
    ["phase", c => ({ ...c, phase: c.phase + 1 })],
    ["ledger tick", c => ({ ...c, currentLedger: { ...c.currentLedger, tick: c.tick + 1 } })],
  ];

  it.each(corruptions)("refuses a handler changing %s without advancing the trace", (_name, corrupt) => {
    const seen: number[] = [];
    expect(() => executeTick(world, 1, pending, (_w, c) => {
      seen.push(c.phase);
      return c.phase === 3 ? corrupt(c) : c;
    })).toThrow(/Phase handler cannot change/);
    expect(seen).toEqual([0, 1, 2, 3]);
    const observed: number[] = [];
    const transitioned: number[] = [];
    expect(() => executeStatefulTick(world, 1, (_w, c) => c.phase === 3 ? corrupt(c) : c,
      (phase, w) => { transitioned.push(phase); return w; },
      phase => { observed.push(phase); })).toThrow(/Phase handler cannot change/);
    expect(transitioned).toEqual([0, 1, 2]);
    expect(observed).toEqual([0, 1, 2]);
  });

  it("refuses a mismatched ledger at entry before invoking the handler", () => {
    const context = initializeTickContext(1, 42);
    const bad = { ...context, currentLedger: { ...context.currentLedger, tick: 2 } };
    expect(() => executePhase(0, () => { throw Error("handler called"); }, world, bad, pending)).toThrow(/Phase entry/);
  });

  it.each(corruptions)("refuses a transition mutating %s before close or observation", (_name, corrupt) => {
    const transitioned: number[] = [];
    const committed: number[] = [];
    const observed: number[] = [];
    expect(() => executeStatefulTick(world, 1, noOpPhaseHandler, (phase, w, c) => {
      transitioned.push(phase);
      // Deliberately violate readonly at runtime to exercise the boundary guard.
      if (phase === 3) Object.assign(c, corrupt(c));
      return w;
    }, phase => { observed.push(phase); }, (phase, w, c) => {
      committed.push(phase);
      return { world: w, context: c };
    })).toThrow(/Phase transition cannot change/);
    expect(transitioned).toEqual([0, 1, 2, 3]);
    expect(committed).toEqual([0, 1, 2]);
    expect(observed).toEqual([0, 1, 2]);
  });

  it("accepts replacement contexts and ledgers with unchanged identities", () => {
    const replace = (c: TickContext): TickContext => ({ ...c, currentLedger: { ...c.currentLedger } });
    const plain = executeTick(world, 1, pending, (_w, c) => replace(c));
    const observed: number[] = [];
    const stateful = executeStatefulTick(world, 1, (_w, c) => replace(c), (_phase, w) => w,
      phase => { observed.push(phase); }, (_phase, w, c) => ({ world: w, context: replace(c) }));
    expect(observed).toEqual(phases);
    for (const result of [plain, stateful]) {
      expect(result.phaseTrace).toEqual(phases);
      expect(result.context.tick).toBe(1);
      expect(result.context.currentLedger.tick).toBe(1);
      expect(result.context.phase).toBe(15);
      expect(result.reconciliationErrors).toBeNull();
    }
  });

  it("refuses a stateful close with an incorrect ledger tick before observation", () => {
    const observed: number[] = [];
    expect(() => executeStatefulTick(world, 1, noOpPhaseHandler, (_phase, w) => w,
      phase => { observed.push(phase); }, (phase, w, c) => ({
        world: w, context: phase === 3 ? { ...c, currentLedger: { ...c.currentLedger, tick: 2 } } : c,
      }))).toThrow(/Phase close/);
    expect(observed).toEqual([0, 1, 2]);
  });

  it.each([0, 1, Number.MAX_SAFE_INTEGER])("preserves valid tick %s, including ordinary phase progression", tick => {
    const plain = executeTick(world, tick, pending, noOpPhaseHandler);
    const stateful = executeStatefulTick(world, tick, noOpPhaseHandler, (_phase, w) => w);
    for (const result of [plain, stateful]) {
      expect(result.phaseTrace).toEqual(phases);
      expect(result.context.tick).toBe(tick);
      expect(result.context.currentLedger.tick).toBe(tick);
      expect(result.context.phase).toBe(15);
      expect(result.reconciliationErrors).toBeNull();
    }
  });
});
