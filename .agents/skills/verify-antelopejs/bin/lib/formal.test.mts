import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import config, { type FormalCheck } from "../../verify.config.ts";
import { formalOutcome, runFormalCheck, touchedFormalChecks } from "./formal.mts";
import { runPaths, type RunState } from "./run.mts";

await test("a diff that touches only a check's own files runs the check", () => {
  const check: FormalCheck = {
    name: "formal-add",
    covers: ["src/math.ts"],
    files: [".agents/skills/formal-add/**"],
    commands: [],
    violation: null,
  };
  assert.deepEqual(touchedFormalChecks([".agents/skills/formal-add/check.mjs"], [check]), [check]);
  assert.deepEqual(touchedFormalChecks(["src/math.ts"], [check]), [check]);
  assert.deepEqual(touchedFormalChecks(["README.md"], [check]), []);
});

await test("every formal check runs when its own skill changes", () => {
  for (const check of config.formal) {
    assert.deepEqual(touchedFormalChecks([`.agents/skills/${check.name}/SKILL.md`]), [check]);
  }
});

function printing(text: string, exitCode: number): string[] {
  return ["node", "-e", `console.log(${JSON.stringify(text)}); process.exitCode = ${exitCode}`];
}

function outcomeOf(commands: string[][]) {
  const modelCheck = config.formal.find((check) => check.name === "formal-module-cache-lock");
  assert.ok(modelCheck);
  const dir = mkdtempSync(path.join(tmpdir(), "verify-ajs-formal-"));
  const state: RunState = { ...runPaths(dir), id: "test", manifestUrl: "", createdAt: "", headSha: "", baseRef: "", baseSha: "", baseCli: "" };
  try {
    const result = runFormalCheck(state, { ...modelCheck, commands });
    return { outcome: formalOutcome(result), violated: result.violated };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

await test("a recorded finding that still breaks holds", () => {
  const printed = "holds   TypeOK\nfinding SingleWriter: 19 states (recorded 19): A -> B";
  assert.deepEqual(outcomeOf([printing(printed, 0)]), { outcome: "HOLDS", violated: [] });
});

await test("a rule that breaks, a finding that changes and a finding that is gone are violations", () => {
  const printed = "BROKEN NoForeignRelease: A -> B\nCHANGED SingleWriter: 18 states (recorded 19): A -> B\nHOLDS  NoLiveTakeover: the finding is gone (12 states)";
  assert.deepEqual(outcomeOf([printing(printed, 1)]), { outcome: "VIOLATED", violated: ["NoForeignRelease", "SingleWriter", "NoLiveTakeover"] });
});

await test("a check whose first command fails is an error, whatever the next one would say", () => {
  assert.deepEqual(outcomeOf([printing("not ok 1", 1), printing("holds   TypeOK", 0)]), { outcome: "ERROR", violated: [] });
});
