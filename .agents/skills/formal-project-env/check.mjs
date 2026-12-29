#!/usr/bin/env node
/**
 * Model-checks EnvLoads.tla with TLC through the shared runner of
 * @antelopejs/tooling-configs, once for each configuration in `RUNS`.
 *
 * @packageDocumentation
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkSpec } from "@antelopejs/tooling-configs/formal";

const dir = path.dirname(fileURLToPath(import.meta.url));

/**
 * Each configuration with the rules it breaks and the states in TLC's shortest
 * counterexample of each. The first describes the code on main, the others
 * the code before the fixes of #596, #594 and #588.
 *
 * @type {{ config: string, findings: Record<string, number> }[]}
 */
const RUNS = [
  { config: "EnvLoads", findings: {} },
  { config: "EnvLoadsBefore596", findings: { LiveLaunchKeepsItsEnv: 5, DeletedStaysDeleted: 6, InterruptedLaunchLeavesNoEnv: 6 } },
  { config: "EnvLoadsBefore594", findings: { LiveLaunchKeepsItsEnv: 5 } },
  { config: "EnvLoadsBefore588", findings: { DeletedStaysDeleted: 7, InterruptedLaunchLeavesNoEnv: 4 } },
];

for (const { config, findings } of RUNS) {
  await checkSpec({ dir, spec: "EnvLoads", config, findings });
}
