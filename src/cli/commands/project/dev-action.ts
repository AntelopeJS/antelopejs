import type { Command } from "commander";
import type { ChildProcess } from "node:child_process";
import fs, { unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { DEFAULT_ENV, withoutProjectEnv } from "../../../core/config";
import { ModuleCache } from "../../../core/modules";
import {
  CliError,
  getProcessUi,
  info,
  isQuietRun,
  loadChildProcess,
  QUIET_ENVIRONMENT_VARIABLE,
  reportFailure,
  VERBOSE_ENVIRONMENT_VARIABLE,
  warning,
} from "../../../core/output";
import { launch as startAntelope } from "../../../core/repl";
import {
  DEFAULT_SHUTDOWN_TIMEOUT_MS,
  SHUTDOWN_CLEANUP_TIMEOUT_MS,
  ShutdownManager,
} from "../../../core/runtime";
import type { LaunchOptions } from "../../../types";
import {
  resolveInheritedVerbose,
  validateProjectExists,
} from "../shared/project-command";

interface RunnerEnv extends NodeJS.ProcessEnv {
  ANTELOPE_PROJECT_PATH: string;
  ANTELOPE_ENV?: string;
  ANTELOPE_WATCH: string;
  ANTELOPE_INTERACTIVE: string;
  ANTELOPE_VERBOSE?: string;
}

interface DevCommandOptions extends LaunchOptions {
  project: string;
  env?: string;
  inspect?: string | boolean;
  interactive?: boolean;
  verbose?: string[];
}

const DEFAULT_INSPECTOR = "--inspect";
const ENABLED_LABEL = "enabled";
const DISABLED_LABEL = "disabled";
const RUNNER_PREFIX = "antelope-runner-";
const DEFAULT_INSPECT_HOST = "127.0.0.1:9229";
const CHILD_TERMINATE_HEADROOM_MS = 2000;
const CHILD_TERMINATE_TIMEOUT_MS =
  DEFAULT_SHUTDOWN_TIMEOUT_MS +
  SHUTDOWN_CLEANUP_TIMEOUT_MS +
  CHILD_TERMINATE_HEADROOM_MS;
const RUNNER_SHUTDOWN_TIMEOUT_MS =
  CHILD_TERMINATE_TIMEOUT_MS + CHILD_TERMINATE_HEADROOM_MS;
const SHUTDOWN_PRIORITY_CHILD = 20;
const SHUTDOWN_PRIORITY_CLEANUP = 10;
const SHUTDOWN_PRIORITY_SIGNAL_CLEANUP = 5;

function resolveInspectLabel(options: DevCommandOptions): string | undefined {
  if (!options.inspect) {
    return undefined;
  }
  return options.inspect === true ? DEFAULT_INSPECT_HOST : options.inspect;
}

function showRunConfiguration(options: DevCommandOptions): void {
  const ui = getProcessUi();
  const disabled = ui.palette().dim(DISABLED_LABEL);
  ui.details(
    [
      { label: "Environment", value: options.env || DEFAULT_ENV },
      { label: "Watch mode", value: options.watch ? ENABLED_LABEL : disabled },
      { label: "Inspector", value: resolveInspectLabel(options) ?? disabled },
    ],
    "feedback",
  );
}

function buildRunnerScript(entryPath: string, outputPath: string): string {
  return `
    const entry = require(${JSON.stringify(entryPath)});
    const { reportFailure } = require(${JSON.stringify(outputPath)});
    const start = entry.default ?? entry;
    if (typeof start !== 'function') {
      throw new TypeError('Antelope entrypoint is not a function');
    }
    start(
      process.env.ANTELOPE_PROJECT_PATH,
      process.env.ANTELOPE_ENV,
      {
        watch: process.env.ANTELOPE_WATCH === 'true',
        interactive: process.env.ANTELOPE_INTERACTIVE === 'true',
        verbose: process.env.ANTELOPE_VERBOSE?.split(',') ?? undefined
      }
    ).catch(err => {
      process.exit(reportFailure(err));
    });
  `;
}

function buildRunnerEnv(options: DevCommandOptions): RunnerEnv {
  const env: RunnerEnv = {
    ...withoutProjectEnv(process.env),
    ANTELOPE_PROJECT_PATH: options.project,
    ANTELOPE_ENV: options.env,
    ANTELOPE_WATCH: options.watch ? "true" : "false",
    ANTELOPE_INTERACTIVE: options.interactive ? "true" : "false",
    ANTELOPE_VERBOSE: options.verbose?.join(","),
  };
  if (isQuietRun()) {
    env[QUIET_ENVIRONMENT_VARIABLE] = "1";
  }
  if (options.verbose) {
    env[VERBOSE_ENVIRONMENT_VARIABLE] = options.verbose.join(",");
  }
  return env;
}

async function cleanupRunner(
  tempDir: string,
  runnerPath: string,
): Promise<void> {
  unlinkSync(runnerPath);
  try {
    await fs.promises.rm(tempDir, { recursive: true, force: true });
  } catch {
    return;
  }
}

export function terminateChildProcess(
  child: ChildProcess,
  timeoutMs: number = CHILD_TERMINATE_TIMEOUT_MS,
): Promise<void> {
  return new Promise((resolve) => {
    const detachExitListener = () => {
      child.removeListener("exit", onExit);
    };

    const onExit = () => {
      clearTimeout(timer);
      detachExitListener();
      resolve();
    };

    const timer = setTimeout(() => {
      detachExitListener();
      try {
        child.kill("SIGKILL");
      } catch {
        resolve();
        return;
      }
      resolve();
    }, timeoutMs);

    child.on("exit", onExit);
    try {
      child.kill("SIGTERM");
    } catch {
      clearTimeout(timer);
      detachExitListener();
      resolve();
    }
  });
}

async function launchWithInspector(options: DevCommandOptions): Promise<void> {
  const inspectArg =
    options.inspect === true
      ? DEFAULT_INSPECTOR
      : `--inspect=${options.inspect}`;
  const entryPath = path.resolve(__dirname, "../../..");
  const runnerScript = buildRunnerScript(
    entryPath,
    path.resolve(__dirname, "../../../core/output"),
  );
  const tempDir = await ModuleCache.getTemp();
  const runnerPath = path.join(tempDir, `${RUNNER_PREFIX}${Date.now()}.js`);
  const shutdownManager = new ShutdownManager(RUNNER_SHUTDOWN_TIMEOUT_MS);
  let cleanupDone = false;
  let childRunning = true;

  const runCleanup = async () => {
    if (cleanupDone) {
      return;
    }
    cleanupDone = true;
    await cleanupRunner(tempDir, runnerPath);
  };

  writeFileSync(runnerPath, runnerScript);

  const child = loadChildProcess().fork(runnerPath, [], {
    stdio: "inherit",
    execArgv: [inspectArg],
    env: buildRunnerEnv(options),
  });
  shutdownManager.register(async () => {
    if (!childRunning) {
      return;
    }
    await terminateChildProcess(child);
  }, SHUTDOWN_PRIORITY_CHILD);
  shutdownManager.register(runCleanup, SHUTDOWN_PRIORITY_CLEANUP);
  shutdownManager.register(async () => {
    shutdownManager.removeSignalHandlers();
  }, SHUTDOWN_PRIORITY_SIGNAL_CLEANUP);
  shutdownManager.setupSignalHandlers();

  child.on("error", (error) => {
    childRunning = false;
    reportFailure(
      new CliError(
        {
          title: "The process of 'ajs project dev --inspect' failed",
          reason: error.message,
        },
        { cause: error },
      ),
    );
    void shutdownManager.shutdown(1);
  });
  child.on("exit", (code) => {
    childRunning = false;
    const exitCode = code !== 0 ? code || 1 : 0;
    void shutdownManager.shutdown(exitCode);
  });
}

async function launchDirect(options: DevCommandOptions): Promise<void> {
  await startAntelope(options.project, options.env, options);
}

function withCommandVerbose(
  command: Command,
  options: DevCommandOptions,
): DevCommandOptions {
  const inheritedVerbose = resolveInheritedVerbose(command, options.verbose);
  return {
    ...options,
    verbose: inheritedVerbose,
  };
}

export async function executeDevCommand(
  this: Command,
  options: DevCommandOptions,
): Promise<void> {
  const runOptions = withCommandVerbose(this, options);
  const hasProject = await validateProjectExists(
    runOptions.project,
    runOptions.env,
  );
  if (!hasProject) {
    return;
  }

  showRunConfiguration(runOptions);
  if (runOptions.watch) {
    warning(
      `Watch mode enabled - project will automatically restart when files change`,
    );
  }
  info(`Starting AntelopeJS project`);

  try {
    if (runOptions.inspect) {
      await launchWithInspector(runOptions);
      return;
    }
    await launchDirect(runOptions);
  } catch (err) {
    process.exitCode = reportFailure(err);
  }
}
