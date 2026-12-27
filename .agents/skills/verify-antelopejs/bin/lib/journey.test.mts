import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { readOutput } from "./evidence.mts";
import { runJourney } from "./journey.mts";
import { runPaths, type RunState } from "./run.mts";

const DEAF_PROCESS = `process.on("SIGINT", () => {}); setInterval(() => {}, 1000); console.log("ready");\n`;

function runState(dir: string): RunState {
  return { ...runPaths(dir), id: "test", manifestUrl: "", createdAt: "", headSha: "", baseRef: "", baseSha: "", baseCli: "" };
}

await test("a journey whose process outlives SIGINT fails, even when it checks nothing after the stop", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "verify-ajs-stop-"));
  try {
    const script = path.join(dir, "deaf.cjs");
    writeFileSync(script, DEAF_PROCESS);
    mkdirSync(path.join(dir, "processes"), { recursive: true });
    const result = await runJourney(runState(dir), "stop", {
      id: "deaf",
      title: "",
      entryPoint: "",
      async run(context) {
        const deaf = await context.background("deaf", [], { cli: script });
        while (!readOutput(deaf).stdout.includes("ready")) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        await context.stop("stop", deaf, 200);
        await deaf.exited;
      },
    });
    assert.equal(result.status, "FAIL");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
