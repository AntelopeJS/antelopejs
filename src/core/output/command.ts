import type { Logging } from "@antelopejs/interface-core/logging";
import type {
  ChildProcess,
  ExecException,
  ExecFileOptions,
  ExecOptions,
} from "node:child_process";

import { loadChildProcess } from "./child-process";
import { FAILURE_EXIT_CODE } from "./exit-codes";
import { buildProcessInvocation } from "./windows-command-line";
import { isFunction, isNumber } from "../../utils";

let channel: Logging.Channel | undefined;

function loadLogging(): typeof import("@antelopejs/interface-core/logging") {
  return require("@antelopejs/interface-core/logging");
}

/**
 * The `cli.command` log channel, created on first use so importing the output
 * entry does not load `@antelopejs/interface-core/logging`.
 */
function logger(): Logging.Channel {
  channel ??= new (loadLogging().Logging.Channel)("cli.command");
  return channel;
}

const NON_INTERACTIVE_ENV = {
  CI: "1",
  GIT_TERMINAL_PROMPT: "0",
} satisfies Record<string, string>;

const EXEC_ERROR_NAME = "ExecError";

export interface CommandResult {
  stdout: string;
  stderr: string;
  code: number;
}

export interface ExecFailure extends CommandResult {
  command: string;
}

/**
 * A command that exited with a non-zero code. Carries the command, its exit
 * code and its whole output, so the caller decides what to show instead of
 * replaying the child output.
 */
export class ExecError extends Error {
  readonly command: string;
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;

  constructor(failure: ExecFailure) {
    super(`Command '${failure.command}' failed with exit code ${failure.code}`);
    this.name = EXEC_ERROR_NAME;
    this.command = failure.command;
    this.stdout = failure.stdout;
    this.stderr = failure.stderr;
    this.exitCode = failure.code;
  }

  /**
   * Both streams of the command, stderr then stdout. A build script prints
   * its diagnostics on stdout while the package manager reports the failure
   * on stderr, so the diagnostics come last, where the output tail shows them.
   */
  get output(): string {
    return [this.stderr, this.stdout]
      .map((stream) => stream.trimEnd())
      .filter((stream) => stream !== "")
      .join("\n");
  }
}

/**
 * Build the exec options used for every command: the caller's options plus
 * `CI=1`, which makes package managers fail fast instead of prompting, and
 * `GIT_TERMINAL_PROMPT=0`, which makes git fail instead of asking for
 * credentials.
 */
export function nonInteractiveOptions(options: ExecOptions): ExecOptions {
  return { ...options, env: nonInteractiveEnv(options.env) };
}

function nonInteractiveEnv(
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return { ...env, ...NON_INTERACTIVE_ENV };
}

/**
 * Close the child stdin so a command waiting for an answer gets EOF instead
 * of hanging on a pipe nobody writes to.
 */
export function closeStdin(child: ChildProcess): void {
  child.stdin?.end();
}

function exitCodeOf(err: ExecException): number {
  return isNumber(err.code) && err.code !== 0 ? err.code : FAILURE_EXIT_CODE;
}

/** Why a command ended without an exit code, which its own output cannot tell. */
function failureWithoutExitCode(err: ExecException): string {
  if (isNumber(err.code)) {
    return "";
  }
  return err.signal ? `Killed by ${err.signal}` : err.message;
}

interface CommandOutput {
  toString(): string;
}

type CommandCallback = (
  err: ExecException | null,
  stdout: CommandOutput,
  stderr: CommandOutput,
) => void;

type CommandResolver = (result: CommandResult) => void;

type CommandRejecter = (error: ExecError) => void;

function settleCommand(
  command: string,
  resolve: CommandResolver,
  reject: CommandRejecter,
): CommandCallback {
  return (err, stdout, stderr) => {
    const result: CommandResult = {
      stdout: stdout?.toString() ?? "",
      stderr: stderr?.toString() ?? "",
      code: err ? exitCodeOf(err) : 0,
    };
    if (err) {
      logger().Debug(`Command failed with code ${result.code}: ${command}`);
      const errorOutput = [result.stderr, failureWithoutExitCode(err)]
        .filter((text) => text !== "")
        .join("\n");
      return reject(new ExecError({ ...result, stderr: errorOutput, command }));
    }
    resolve(result);
  };
}

/**
 * Runs a shell command and resolves with its output, or rejects with an
 * {@link ExecError} when it exits with a non-zero code.
 *
 * Commands always run non-interactively: the child gets an immediately closed
 * stdin and `CI=1` in its environment, so a package manager asking a question
 * (for instance pnpm's "Proceed? (Y/n)") fails fast instead of waiting forever
 * on a stdin nobody can write to.
 */
export function ExecuteCMD(
  command: string,
  options: ExecOptions,
): Promise<CommandResult> {
  return new Promise<CommandResult>((resolve, reject) => {
    logger().Trace(`Executing command: ${command}`);
    const child = loadChildProcess().exec(
      command,
      { ...nonInteractiveOptions(options), maxBuffer: Infinity },
      settleCommand(command, resolve, reject),
    );
    closeStdin(child);
  });
}

export interface ExecuteFileOptions extends ExecFileOptions {
  /**
   * Lets this process exit while the executable still runs. The exit does not
   * end the executable: abort `signal` for that.
   */
  unref?: boolean;
}

/** Stops `child` and the pipes of its output from keeping this process alive. */
function unrefChild(child: ChildProcess): void {
  child.unref();
  for (const stream of [child.stdout, child.stderr]) {
    if (stream && "unref" in stream && isFunction(stream.unref)) {
      stream.unref();
    }
  }
}

/**
 * Runs an executable without a shell, like {@link ExecuteCMD} runs a command.
 *
 * Without a shell in between, the child is the executable itself: aborting
 * `options.signal` terminates it rather than a shell that would leave it
 * running.
 */
export function ExecuteFile(
  executable: string,
  args: string[],
  { unref, ...options }: ExecuteFileOptions,
): Promise<CommandResult> {
  const command = [executable, ...args].join(" ");
  const invocation = buildProcessInvocation(executable, args);
  return new Promise<CommandResult>((resolve, reject) => {
    logger().Trace(`Executing command: ${command}`);
    const child = loadChildProcess().execFile(
      invocation.executable,
      invocation.args,
      {
        ...options,
        env: nonInteractiveEnv(options.env),
        maxBuffer: Infinity,
        windowsVerbatimArguments: invocation.windowsVerbatimArguments,
      },
      settleCommand(command, resolve, reject),
    );
    closeStdin(child);
    if (unref) {
      unrefChild(child);
    }
  });
}
