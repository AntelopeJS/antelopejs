import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  type BackgroundHandle,
  type CommandResult,
  freePort,
  httpGet,
  type HttpResult,
  readOutput,
  recordTree,
  runRecorded,
  startRecorded,
} from "./evidence.mts";
import { field, parseJson, requireBoolean, requireItems, requireText, type Json } from "./json.mts";
import { CLI_ENTRY, forgetProcess, isolatedEnv, recordProcess, type RunState } from "./run.mts";

/** One expectation a step met or missed, with what was observed. */
export interface Check {
  name: string;
  pass: boolean;
  detail: string;
}

/** A step of a journey and the checks made on its evidence. */
export interface StepRecord {
  name: string;
  folder: string;
  checks: Check[];
}

/** The outcome of one journey, written as result.json beside its steps. */
export interface JourneyResult {
  feature: string;
  journey: string;
  title: string;
  entryPoint: string;
  status: "PASS" | "FAIL";
  steps: StepRecord[];
  error: string | null;
  folder: string;
}

function parseCheck(value: Json): Check {
  return {
    name: requireText(value, "name", "feature.json check"),
    pass: requireBoolean(value, "pass", "feature.json check"),
    detail: requireText(value, "detail", "feature.json check"),
  };
}

function parseStep(value: Json): StepRecord {
  return {
    name: requireText(value, "name", "feature.json step"),
    folder: requireText(value, "folder", "feature.json step"),
    checks: requireItems(value, "checks", "feature.json step").map(parseCheck),
  };
}

function parseStatus(value: Json): JourneyResult["status"] {
  const status = requireText(value, "status", "feature.json result");
  if (status !== "PASS" && status !== "FAIL") {
    throw new Error(`feature.json result: status must be PASS or FAIL, got ${status}`);
  }
  return status;
}

function parseJourneyResult(value: Json): JourneyResult {
  const error = field(value, "error");
  return {
    feature: requireText(value, "feature", "feature.json result"),
    journey: requireText(value, "journey", "feature.json result"),
    title: requireText(value, "title", "feature.json result"),
    entryPoint: requireText(value, "entryPoint", "feature.json result"),
    status: parseStatus(value),
    steps: requireItems(value, "steps", "feature.json result").map(parseStep),
    error: error === null ? null : requireText(value, "error", "feature.json result"),
    folder: requireText(value, "folder", "feature.json result"),
  };
}

/** Decodes the text of a feature.json; throws, naming the field, when it does not hold journey results. */
export function parseJourneyResults(text: string): JourneyResult[] {
  const raw = parseJson(text);
  if (!Array.isArray(raw)) {
    throw new Error("feature.json: expected a list of journey results");
  }
  return raw.map(parseJourneyResult);
}

/** A background `ajs` process with the port its fixture module listens on. */
export interface Background extends BackgroundHandle {
  name: string;
  port: number;
}

/** Options of a driven `ajs` or node command. */
export interface DriveOptions {
  cwd?: string;
  /** Another built CLI to drive instead of the head's, such as the base branch's. */
  cli?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
}

/** What a journey does, run by `verify-ajs journey`. */
export interface Journey {
  id: string;
  title: string;
  entryPoint: string;
  run(context: JourneyContext): Promise<void>;
}

class JourneyAbort extends Error {}

const READY_TIMEOUT_MS = 90_000;
const STOP_TIMEOUT_MS = 30_000;
const POLL_MS = 250;

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * The API a journey drives the product through. Every driving call writes
 * its evidence into a new numbered step folder under the run's evidence folder.
 */
export class JourneyContext {
  readonly state: RunState;
  readonly folder: string;
  readonly work: string;
  /** The journey's own HOME, so CLI settings never leak between journeys. */
  readonly home: string;
  readonly steps: StepRecord[] = [];
  private readonly backgrounds: Background[] = [];
  private readonly tracked = new Set<number>();
  private index = 0;

  constructor(state: RunState, feature: string, journey: string) {
    this.state = state;
    this.folder = path.join(state.evidence, feature, journey);
    this.work = path.join(state.work, feature, journey);
    this.home = path.join(state.dir, "homes", feature, journey);
    for (const folder of [this.folder, this.work, this.home]) {
      rmSync(folder, { recursive: true, force: true });
    }
    mkdirSync(this.home, { recursive: true });
    mkdirSync(this.folder, { recursive: true });
    mkdirSync(this.work, { recursive: true });
  }

  private nextFolder(name: string): string {
    this.index += 1;
    const folder = path.join(this.folder, `${String(this.index).padStart(2, "0")}-${slug(name)}`);
    mkdirSync(folder, { recursive: true });
    return folder;
  }

  /** Runs `ajs <args>` to completion in the isolated environment. */
  ajs(name: string, args: string[], options: DriveOptions = {}): Promise<CommandResult> {
    return runRecorded(
      this.nextFolder(name),
      {
        program: process.execPath,
        args: [options.cli ?? CLI_ENTRY, ...args],
        cwd: options.cwd ?? this.work,
        env: isolatedEnv(this.state, options.env, this.home),
        timeoutMs: options.timeoutMs,
      },
      options.cli ? "ajs@base" : "ajs",
    );
  }

  /** Runs another program of the user's toolchain, such as pnpm, in the isolated environment. */
  command(name: string, program: string, args: string[], options: DriveOptions = {}): Promise<CommandResult> {
    return runRecorded(this.nextFolder(name), {
      program,
      args,
      cwd: options.cwd ?? this.work,
      env: isolatedEnv(this.state, options.env, this.home),
      timeoutMs: options.timeoutMs,
    });
  }

  /** Runs a node script, the way a host application embedding the core would. */
  node(name: string, script: string, args: string[], options: DriveOptions = {}): Promise<CommandResult> {
    return runRecorded(this.nextFolder(name), {
      program: process.execPath,
      args: [script, ...args],
      cwd: options.cwd ?? this.work,
      env: isolatedEnv(this.state, options.env, this.home),
      timeoutMs: options.timeoutMs,
    }, "node");
  }

  /** Starts `ajs <args>` in the background with a fresh port for the fixture module. */
  async background(name: string, args: string[], options: DriveOptions = {}): Promise<Background> {
    const port = await freePort();
    const handle = startRecorded(
      this.nextFolder(name),
      {
        program: process.execPath,
        args: [options.cli ?? CLI_ENTRY, ...args],
        cwd: options.cwd ?? this.work,
        env: isolatedEnv(this.state, { VERIFY_FIXTURE_PORT: String(port), ...options.env }, this.home),
      },
      "ajs",
    );
    const background: Background = { ...handle, name, port };
    writeFileSync(path.join(handle.folder, "port.txt"), `${port}\n`);
    this.backgrounds.push(background);
    this.tracked.add(handle.pid);
    recordProcess(this.state, { name, pid: handle.pid, port, cwd: options.cwd ?? this.work, startedAt: new Date().toISOString() });
    return background;
  }

  /** Waits until the fixture module answers HTTP 200, the process exits, or the timeout passes. */
  async waitReady(name: string, background: Background, timeoutMs = READY_TIMEOUT_MS): Promise<HttpResult> {
    const folder = this.nextFolder(name);
    const deadline = Date.now() + timeoutMs;
    let exited = false;
    void background.exited.then(() => {
      exited = true;
    });
    let last = await httpGet(folder, this.url(background));
    while (last.status !== 200 && !exited && Date.now() < deadline) {
      await sleep(POLL_MS);
      last = await httpGet(folder, this.url(background));
    }
    writeFileSync(path.join(folder, "ready.txt"), `${last.status === 200 ? "ready" : exited ? "exited before ready" : "timed out"}\n`);
    return last;
  }

  private url(background: Background, route = "/"): string {
    return `http://127.0.0.1:${background.port}${route}`;
  }

  /** Waits a fixed time and records why. */
  async settle(name: string, ms: number, reason: string): Promise<void> {
    const folder = this.nextFolder(name);
    writeFileSync(path.join(folder, "note.txt"), `waited ${ms} ms: ${reason}\n`);
    await sleep(ms);
  }

  /** Records a text as a step of its own, such as where a journey's input came from. */
  note(name: string, text: string): string {
    const folder = this.nextFolder(name);
    writeFileSync(path.join(folder, "note.txt"), `${text}\n`);
    return folder;
  }

  /** Sends a GET to any loopback URL, such as the Node.js inspector. */
  get(name: string, url: string): Promise<HttpResult> {
    return httpGet(this.nextFolder(name), url);
  }

  /** Calls the fixture module of a background process. */
  http(name: string, background: Background, route = "/"): Promise<HttpResult> {
    return httpGet(this.nextFolder(name), this.url(background, route));
  }

  /** Polls the fixture module until `accept` holds or the timeout passes. */
  async httpUntil(name: string, background: Background, accept: (result: HttpResult) => boolean, timeoutMs = 60_000): Promise<HttpResult> {
    const folder = this.nextFolder(name);
    const deadline = Date.now() + timeoutMs;
    let last = await httpGet(folder, this.url(background));
    while (!accept(last) && Date.now() < deadline) {
      await sleep(POLL_MS);
      last = await httpGet(folder, this.url(background));
    }
    return last;
  }

  /** Sends SIGINT to the recorded PID and waits for the process to exit. One that outlives the timeout fails the journey, and its process group is killed. */
  async stop(name: string, background: Background, timeoutMs = STOP_TIMEOUT_MS): Promise<{ exitCode: number | null; signal: string | null; stdout: string; stderr: string; folder: string }> {
    const folder = this.nextFolder(name);
    writeFileSync(path.join(folder, "command.txt"), `kill -INT ${background.pid}\n`);
    try {
      process.kill(background.pid, "SIGINT");
    } catch {
      writeFileSync(path.join(folder, "note.txt"), "process was already gone\n");
    }
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), timeoutMs);
    });
    const outcome = await Promise.race([background.exited, timeout]);
    clearTimeout(timer);
    if (!outcome) {
      killGroup(background.pid);
      const detail = `no exit within ${timeoutMs} ms of SIGINT; killed the process group`;
      writeFileSync(path.join(folder, "note.txt"), `${detail}\n`);
      this.expect(folder, [{ name: "exits after SIGINT", pass: false, detail }]);
    }
    const exit = outcome ?? { exitCode: null, signal: "SIGKILL" };
    writeFileSync(path.join(folder, "exit-code.txt"), `${exit.exitCode ?? `signal ${exit.signal}`}\n`);
    this.untrack(background);
    return { ...exit, ...readOutput(background), folder };
  }

  /** Forgets a background process that has exited, so neither cleanup nor `clean` looks for it. */
  private untrack(background: Background): void {
    this.tracked.delete(background.pid);
    forgetProcess(this.state, background.pid);
  }

  /** Records the file tree of `root` as the resulting state of the previous step. */
  tree(name: string, root: string) {
    const folder = this.nextFolder(name);
    return { folder, lines: recordTree(folder, root) };
  }

  /** Writes a file the way the user would edit it, and records the edit. */
  edit(name: string, file: string, content: string): string {
    const folder = this.nextFolder(name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
    writeFileSync(path.join(folder, "edit.txt"), `${file}\n---\n${content}`);
    return folder;
  }

  /**
   * Records the checks of a step. A `critical` step that fails ends the
   * journey: later steps would only report the same precondition.
   */
  expect(folder: string, checks: Check[], options: { critical?: boolean } = {}): boolean {
    const name = path.basename(folder);
    this.steps.push({ name, folder: path.relative(this.state.evidence, folder), checks });
    appendFileSync(path.join(folder, "checks.json"), `${JSON.stringify(checks, null, 2)}\n`);
    const passed = checks.every((check) => check.pass);
    if (!passed && options.critical) {
      throw new JourneyAbort(`critical step ${name} failed`);
    }
    return passed;
  }

  /** Stops every background process the journey left running. */
  async cleanup(): Promise<void> {
    for (const background of this.backgrounds.slice()) {
      if (this.tracked.has(background.pid)) {
        await this.stop(`cleanup-${background.name}`, background);
      }
    }
  }
}

/** Kills the process group of `pid`, or `pid` alone when the group kill fails, ignoring a process already gone. */
export function killGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      return;
    }
  }
}

/** Runs one journey and writes its result.json. */
export async function runJourney(state: RunState, feature: string, journey: Journey): Promise<JourneyResult> {
  const context = new JourneyContext(state, feature, journey.id);
  let error: string | null = null;
  try {
    await journey.run(context);
  } catch (failure) {
    error = failure instanceof JourneyAbort ? failure.message : failure instanceof Error ? (failure.stack ?? failure.message) : String(failure);
  } finally {
    await context.cleanup();
  }
  const failed = error !== null || context.steps.some((step) => step.checks.some((check) => !check.pass));
  const result: JourneyResult = {
    feature,
    journey: journey.id,
    title: journey.title,
    entryPoint: journey.entryPoint,
    status: failed ? "FAIL" : "PASS",
    steps: context.steps,
    error,
    folder: path.relative(state.evidence, context.folder),
  };
  writeFileSync(path.join(context.folder, "result.json"), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}
