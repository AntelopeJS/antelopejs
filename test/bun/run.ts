import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { isObject, isString } from "../../src/utils";
import { readText } from "../helpers/temp";

const ROOT = path.resolve(__dirname, "../..");
const BUN_VERSION = "1.5.0";
const ALL_UNIT_TESTS = "test/**/*.test.ts";
const END_TO_END_SUITES = [
  "test/embedded/run.ts",
  "test/package-consumer/run.ts",
  "playground/test-playground.ts",
];
const OUTPUT_TAIL_LINES = 30;
const OUTPUT_LIMIT_BYTES = 256 * 1024 * 1024;

/**
 * Bun installs a missing package on its own and applies the `paths` of the
 * nearest `tsconfig.json` when it runs. Node does neither.
 */
const BUN_AS_NODE = `--no-install --tsconfig-override=${path.join(ROOT, "tsconfig.json")}`;
const BUN_WITH_TS_NODE = `${BUN_AS_NODE} --preload=${require.resolve("../helpers/bun-register")}`;

interface Runtime {
  name: string;
  executable: string;
  typescript: string[];
  unitOptions: string;
  endToEndOptions: string;
}

interface MochaTest {
  /** Absent on a failed root hook. */
  file?: string;
  fullTitle: string;
  err: { message?: unknown };
}

interface MochaReport {
  passes: MochaTest[];
  failures: MochaTest[];
  pending: MochaTest[];
}

interface UnitRun {
  runtime: Runtime;
  report: MochaReport;
  seconds: number;
}

function isMochaTest(value: unknown): value is MochaTest {
  return (
    isObject(value) &&
    (value.file === undefined || isString(value.file)) &&
    isString(value.fullTitle) &&
    isObject(value.err)
  );
}

function isTestList(value: unknown): value is MochaTest[] {
  return Array.isArray(value) && value.every(isMochaTest);
}

function isMochaReport(value: unknown): value is MochaReport {
  return (
    isObject(value) &&
    isTestList(value.passes) &&
    isTestList(value.failures) &&
    isTestList(value.pending)
  );
}

function run(
  runtime: Runtime,
  args: string[],
  bunOptions: string,
): SpawnSyncReturns<string> {
  return spawnSync(runtime.executable, args, {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, BUN_OPTIONS: bunOptions },
    maxBuffer: OUTPUT_LIMIT_BYTES,
  });
}

function outputTail(result: SpawnSyncReturns<string>): string {
  return `${result.stdout}${result.stderr}`
    .trimEnd()
    .split("\n")
    .slice(-OUTPUT_TAIL_LINES)
    .join("\n");
}

function findBun(): string {
  const result = spawnSync(`npx --yes bun@${BUN_VERSION} -p process.execPath`, {
    cwd: os.tmpdir(),
    encoding: "utf8",
    shell: true,
  });
  const executable = result.stdout.trim();
  if (result.status !== 0 || !fs.existsSync(executable)) {
    throw new Error(`Cannot get Bun ${BUN_VERSION}:\n${outputTail(result)}`);
  }
  return executable;
}

function runUnitTests(
  runtime: Runtime,
  files: string[],
  folder: string,
): UnitRun {
  const reportFile = path.join(
    folder,
    `${path.parse(runtime.executable).name}.json`,
  );
  const startedAt = Date.now();
  const result = run(
    runtime,
    [
      path.join(ROOT, "node_modules/mocha/bin/mocha.js"),
      "--no-parallel",
      "--require",
      "ts-node/register",
      "--require",
      "test/setup.ts",
      ...files,
      "--exit",
      "--timeout",
      "30000",
      "--reporter",
      "json",
      "--reporter-option",
      `output=${reportFile}`,
    ],
    runtime.unitOptions,
  );
  const seconds = Math.round((Date.now() - startedAt) / 1000);
  if (!fs.existsSync(reportFile)) {
    throw new Error(`${runtime.name} ran no test:\n${outputTail(result)}`);
  }
  const report: unknown = JSON.parse(readText(reportFile));
  if (!isMochaReport(report)) {
    throw new Error(`${runtime.name} wrote no mocha report to ${reportFile}`);
  }
  return { runtime, report, seconds };
}

function describeRun({ runtime, report, seconds }: UnitRun): string {
  const [passed, failed, skipped] = [
    report.passes.length,
    report.failures.length,
    report.pending.length,
  ];
  return `${runtime.name}: ${passed} passed, ${failed} failed, ${skipped} skipped, ${seconds} s`;
}

function outcomes({ report }: UnitRun): Map<string, string> {
  const named = (tests: MochaTest[], outcome: (test: MochaTest) => string) =>
    tests.map((test): [string, string] => [
      `${path.relative(ROOT, test.file ?? "")}: ${test.fullTitle}`,
      outcome(test),
    ]);
  return new Map([
    ...named(report.passes, () => "passed"),
    ...named(report.pending, () => "skipped"),
    ...named(report.failures, ({ err }) => `failed: ${String(err.message)}`),
  ]);
}

function differences(left: UnitRun, right: UnitRun): string[] {
  const [before, after] = [outcomes(left), outcomes(right)];
  return [...new Set([...before.keys(), ...after.keys()])]
    .filter((test) => before.get(test) !== after.get(test))
    .map(
      (test) =>
        `${test}\n  ${left.runtime.name}: ${before.get(test) ?? "not run"}\n  ${right.runtime.name}: ${after.get(test) ?? "not run"}`,
    );
}

function runEndToEnd(runtime: Runtime, suite: string): boolean {
  const result = run(
    runtime,
    [...runtime.typescript, suite],
    runtime.endToEndOptions,
  );
  const hasPassed = result.status === 0;
  console.log(`${runtime.name}: ${suite} ${hasPassed ? "passed" : "failed"}`);
  if (!hasPassed) {
    console.log(outputTail(result));
  }
  return hasPassed;
}

function main(files: string[]): void {
  const node: Runtime = {
    name: `Node ${process.versions.node}`,
    executable: process.execPath,
    typescript: ["--require", "ts-node/register"],
    unitOptions: "",
    endToEndOptions: "",
  };
  const bun: Runtime = {
    name: `Bun ${BUN_VERSION}`,
    executable: findBun(),
    typescript: [],
    unitOptions: BUN_WITH_TS_NODE,
    endToEndOptions: BUN_AS_NODE,
  };
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "ajs-bun-"));
  try {
    const [onNode, onBun] = [node, bun].map((runtime) => {
      const unitRun = runUnitTests(
        runtime,
        files.length > 0 ? files : [ALL_UNIT_TESTS],
        folder,
      );
      console.log(describeRun(unitRun));
      return unitRun;
    });
    const differing = differences(onNode, onBun);
    console.log(`Tests that differ: ${differing.length}`);
    differing.forEach((difference) => console.log(difference));

    const suites = files.length > 0 ? [] : END_TO_END_SUITES;
    const endToEnd = suites.flatMap((suite) =>
      [node, bun].map((runtime) => runEndToEnd(runtime, suite)),
    );
    const hasFailure =
      onNode.report.failures.length > 0 ||
      differing.length > 0 ||
      endToEnd.includes(false);
    process.exitCode = hasFailure ? 1 : 0;
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

main(process.argv.slice(2));
