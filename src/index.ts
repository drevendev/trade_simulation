/**
 * Entry point of the canonical TypeScript engine.
 *
 * This entry point reports toolchain status; it is not the simulation runner.
 * Canonical economic subsystems live under the Config, Domain and Simulation
 * module areas. See src/simulation/index.ts for the engine API and the README
 * for a runnable diagnostic example.
 */

export interface ToolchainStatus {
  readonly runtime: "typescript";
  /** True once REQ-MIGRATION-003 has added the canonical scaffolding. */
  readonly canonicalScaffolding: boolean;
}

export function toolchainStatus(): ToolchainStatus {
  return { runtime: "typescript", canonicalScaffolding: true };
}
