import "@antelopejs/interface-core/logging";

import { setImmediate as nextCheckPhase } from "node:timers/promises";
import { takeCoverage } from "node:v8";

import { getProcessTasks } from "../src/core/output";
import { countFsWatchHandles } from "./helpers/fs-watch-handles";

type SignalName = "SIGINT" | "SIGTERM";
type SignalListener = NodeJS.SignalsListener;

const SIGNALS: SignalName[] = ["SIGINT", "SIGTERM"];
const FAILING_EXIT_CODE = 1;

/**
 * The variables `hasUnicodeSupport` reads, pinned to a terminal that draws the
 * Unicode symbol set. `TERM=xterm-256color` is the one Windows detection also
 * accepts, and `LC_ALL` outranks `LC_CTYPE` and `LANG` on Linux and macOS, so
 * the tests that assert on `→`, `·` and `✔` pass whatever the runner exports.
 * Tests of the ASCII fallback pass their own environment to the detector.
 */
const UNICODE_TERMINAL_ENV = {
  TERM: "xterm-256color",
  LC_ALL: "C.UTF-8",
} as const;

Object.assign(process.env, UNICODE_TERMINAL_ENV);

const baseline = new Map<SignalName, Set<SignalListener>>();
let runFinished = false;
let isExitGuardInstalled = false;
let fsWatchHandlesBeforeTest = 0;

function listenersOf(signal: SignalName): SignalListener[] {
  return process.listeners(signal);
}

function snapshotSignalListeners(): void {
  for (const signal of SIGNALS) {
    baseline.set(signal, new Set(listenersOf(signal)));
  }
}

/**
 * Detaches the process signal listeners a test left behind.
 *
 * A launched project arms a shutdown manager on `process`, and a test that
 * tears its modules down without shutting the project down leaves that
 * manager listening. The next suite that signals the process — the shutdown
 * manager's own tests used to — wakes every one of them: their handlers reach
 * for modules that are long gone, hang, and ten seconds later the manager
 * exits the process, killing the runner mid-run with whatever code it asked
 * for. Clearing them between tests keeps one suite's leftovers from deciding
 * how the whole run ends.
 */
function releaseLeakedSignalListeners(): void {
  for (const signal of SIGNALS) {
    const known = baseline.get(signal) ?? new Set<SignalListener>();
    for (const listener of listenersOf(signal)) {
      if (!known.has(listener)) {
        process.removeListener(signal, listener);
      }
    }
  }
}

/**
 * Fails the test that leaves an `fs.watch` handle open.
 *
 * A watcher that outlives its test keeps watching directories the test
 * removes, and on Windows every later launch pays for it. A closed watcher
 * releases its handle in the close phase of the event loop, so the count waits
 * for two check phases, which puts a close phase behind it.
 */
async function assertNoLeakedFsWatchHandles(): Promise<void> {
  await nextCheckPhase();
  await nextCheckPhase();
  const leaked = countFsWatchHandles() - fsWatchHandlesBeforeTest;
  if (leaked > 0) {
    throw new Error(
      `The test left ${leaked} fs.watch handle(s) open: close every watcher it starts, for example by shutting its project down.`,
    );
  }
}

/**
 * Keeps a premature exit from passing for a successful run.
 *
 * Nothing should end the process while tests are still running, and anything
 * that does truncates the run before mocha reports it. Should it happen, the
 * run must not be reported as green: the exit code is forced to a failing one
 * so the truncation is visible where it counts.
 *
 * The guard is armed by the root hooks, which run in the process that runs the
 * tests: the only process in a serial run, each worker in a parallel one. The
 * parallel main process runs none, so it never arms the guard and its own
 * `--exit` after the last report stays a success.
 */
function installPrematureExitGuard(): void {
  if (isExitGuardInstalled) {
    return;
  }
  isExitGuardInstalled = true;
  const exitProcess = process.exit.bind(process);
  process.exit = (code?: number) => {
    if (runFinished) {
      return exitProcess(code);
    }
    const failingCode =
      code !== undefined && code !== 0 ? code : FAILING_EXIT_CODE;
    process.stderr.write(
      `\n[test harness] process.exit(${String(code)}) was called before the test run finished; ` +
        `exiting with ${failingCode} so a truncated run cannot report success.\n`,
    );
    return exitProcess(failingCode);
  };
}

/**
 * Creates the process task list while the process streams are what they are.
 *
 * The task list is created on first use and keeps what it detected for the
 * life of the process: whether the terminal is live decides if it takes over
 * the writes to stdout and stderr. A test that fakes a terminal and runs the
 * CLI would otherwise be the one to create it, in a process that runs more than
 * one file, and leave every later test with a live list.
 */
function createProcessTasksOnRealStreams(): void {
  getProcessTasks();
}

/**
 * Writes the coverage gathered since the last call, once per test file in a
 * parallel run.
 *
 * Mocha's pool kills a worker that has not exited one second after it was
 * asked to, and a worker writes its coverage at exit. A slow exit, common on
 * Windows, would lose everything the worker ran, and `c8` skips a missing or
 * truncated file in silence. Bun has no `takeCoverage`, and never sets
 * `NODE_V8_COVERAGE`.
 */
function saveCoverage(): void {
  if (process.env.NODE_V8_COVERAGE) {
    takeCoverage();
  }
}

export const mochaHooks = {
  beforeAll(): void {
    runFinished = false;
    createProcessTasksOnRealStreams();
    installPrematureExitGuard();
    snapshotSignalListeners();
  },
  beforeEach(): void {
    fsWatchHandlesBeforeTest = countFsWatchHandles();
  },
  async afterEach(): Promise<void> {
    releaseLeakedSignalListeners();
    await assertNoLeakedFsWatchHandles();
  },
  afterAll(): void {
    runFinished = true;
    saveCoverage();
  },
};
