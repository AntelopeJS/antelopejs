import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import config, { type FormalCheck } from "../../verify.config.ts";
import { REPO_DIR, type RunState } from "./run.mts";

/** The recorded outcome of one formal check in a run. */
export interface FormalResult {
  name: string;
  exitCode: number | null;
  violated: string[];
  folder: string;
}

/** Whether a check found a changed rule, held, or failed before it could tell. */
export function formalOutcome(result: FormalResult): "VIOLATED" | "HOLDS" | "ERROR" {
  if (result.violated.length > 0) {
    return "VIOLATED";
  }
  return result.exitCode === 0 ? "HOLDS" : "ERROR";
}

/** The formal checks whose covered files or own `files` a set of changed files touches. */
export function touchedFormalChecks(changed: string[], checks: FormalCheck[] = config.formal): FormalCheck[] {
  return checks.filter((check) => changed.some((file) => check.covers.includes(file) || check.files.some((glob) => path.matchesGlob(file, glob))));
}

function violatedRules(check: FormalCheck, exitCode: number | null, output: string): string[] {
  if (check.violation) {
    return [...new Set([...output.matchAll(check.violation)].map((match) => match[1]))];
  }
  return exitCode === 0 ? [] : ["property"];
}

/**
 * Runs the commands of one formal check from the repository root, stopping at
 * the first that fails, and writes them, their output, the last exit code and
 * the violated rules under evidence/formal/<name>/.
 */
export function runFormalCheck(state: RunState, check: FormalCheck): FormalResult {
  const folder = path.join(state.evidence, "formal", check.name);
  mkdirSync(folder, { recursive: true });
  let exitCode: number | null = 0;
  let stdout = "";
  let stderr = "";
  for (const [program, ...args] of check.commands) {
    const run = spawnSync(program, args, { cwd: REPO_DIR, encoding: "utf8", env: { ...process.env, TERM: "xterm-256color" }, maxBuffer: 64 * 1024 * 1024 });
    stdout += run.stdout ?? "";
    stderr += `${run.stderr ?? ""}${run.error ? `\n${run.error.message}\n` : ""}`;
    exitCode = run.status;
    if (exitCode !== 0) {
      break;
    }
  }
  writeFileSync(path.join(folder, "command.txt"), check.commands.map((command) => `${command.join(" ")}\n`).join(""));
  writeFileSync(path.join(folder, "stdout.txt"), stdout);
  writeFileSync(path.join(folder, "stderr.txt"), stderr);
  writeFileSync(path.join(folder, "exit-code.txt"), `${exitCode}\n`);
  const result: FormalResult = { name: check.name, exitCode, violated: violatedRules(check, exitCode, stdout), folder: path.relative(state.evidence, folder) };
  writeFileSync(path.join(folder, "result.json"), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}
