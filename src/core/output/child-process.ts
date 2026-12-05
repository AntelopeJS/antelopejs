import type {
  ChildProcess,
  CommonOptions,
  ExecFileOptions,
  ExecOptions,
  ExecSyncOptions,
  ExecSyncOptionsWithBufferEncoding,
  ExecSyncOptionsWithStringEncoding,
  ForkOptions,
  SpawnOptions,
  SpawnSyncOptionsWithStringEncoding,
  SpawnSyncReturns,
} from "node:child_process";

type ChildProcessModule = typeof import("node:child_process");

/** The callback of {@link HiddenChildProcess.exec} and {@link HiddenChildProcess.execFile}. */
type CommandOutputCallback = (
  error: Error | null,
  stdout: string | Buffer,
  stderr: string | Buffer,
) => void;

/** `options` with `windowsHide: true`. */
type HiddenWindowOptions<T extends CommonOptions> = T & {
  windowsHide: true;
};

/**
 * The `node:child_process` launchers the core uses. Each one passes
 * `windowsHide: true`, whatever the caller gives: a command started from a
 * process without a console (a detached process, a service, a test runner)
 * would otherwise open its own console window on Windows. The option changes
 * nothing elsewhere, nor for a child that inherits the caller's console.
 */
export interface HiddenChildProcess {
  exec(
    command: string,
    options: ExecOptions,
    callback: CommandOutputCallback,
  ): ChildProcess;
  execFile(
    file: string,
    args: readonly string[],
    options: ExecFileOptions,
    callback: CommandOutputCallback,
  ): ChildProcess;
  execSync(command: string, options: ExecSyncOptionsWithStringEncoding): string;
  execSync(command: string, options: ExecSyncOptionsWithBufferEncoding): Buffer;
  /** Node returns `null` when `stdio` ignores the output. */
  execSync(command: string, options?: ExecSyncOptions): string | Buffer | null;
  fork(
    modulePath: string,
    args: readonly string[],
    options: ForkOptions,
  ): ChildProcess;
  spawn(
    command: string,
    args: readonly string[],
    options: SpawnOptions,
  ): ChildProcess;
  spawnSync(
    command: string,
    args: readonly string[],
    options: SpawnSyncOptionsWithStringEncoding,
  ): SpawnSyncReturns<string>;
}

function hideWindow<T extends CommonOptions>(
  options: T,
): HiddenWindowOptions<T> {
  return { ...options, windowsHide: true };
}

function builtin(): ChildProcessModule {
  return process.getBuiltinModule("node:child_process");
}

function hiddenExecSync(
  command: string,
  options: ExecSyncOptionsWithStringEncoding,
): string;
function hiddenExecSync(
  command: string,
  options: ExecSyncOptionsWithBufferEncoding,
): Buffer;
function hiddenExecSync(
  command: string,
  options?: ExecSyncOptions,
): string | Buffer | null;
function hiddenExecSync(
  command: string,
  options: ExecSyncOptions = {},
): string | Buffer | null {
  return builtin().execSync(command, hideWindow(options));
}

const hiddenChildProcess: HiddenChildProcess = {
  exec: (command, options, callback) =>
    builtin().exec(command, hideWindow(options), callback),
  execFile: (file, args, options, callback) =>
    builtin().execFile(file, args, hideWindow(options), callback),
  execSync: hiddenExecSync,
  fork: (modulePath, args, options) =>
    builtin().fork(modulePath, args, hideWindow(options)),
  spawn: (command, args, options) =>
    builtin().spawn(command, args, hideWindow(options)),
  spawnSync: (command, args, options) =>
    builtin().spawnSync(command, args, hideWindow(options)),
};

/**
 * The core's only way to start a process: `node:child_process` behind
 * {@link HiddenChildProcess}, loaded on first call instead of at module load,
 * so importing the output entry does not load it before a command runs.
 */
export function loadChildProcess(): HiddenChildProcess {
  return hiddenChildProcess;
}
