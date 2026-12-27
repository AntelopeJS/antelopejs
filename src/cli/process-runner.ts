import { constants } from "node:os";
import { isatty } from "node:tty";

import {
  buildProcessInvocation,
  FAILURE_EXIT_CODE,
  loadChildProcess,
  SIGNAL_EXIT_CODE_OFFSET,
} from "../core/output";

const STDIN_DESCRIPTOR = 0;
const FORWARDED_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
const SIGNAL_NUMBERS = new Map(Object.entries(constants.signals));

export type ForwardedSignal = (typeof FORWARDED_SIGNALS)[number];

export type ProcessCloseListener = (
  code: number | null,
  signal: string | null,
) => void;

export type ProcessErrorListener = (error: Error) => void;

export interface SpawnedProcess {
  once(event: "error", listener: ProcessErrorListener): void;
  once(event: "close", listener: ProcessCloseListener): void;
  kill(signal: ForwardedSignal): void;
}

export interface InheritedSpawnOptions {
  stdio: "inherit";
  windowsVerbatimArguments?: boolean;
  env?: NodeJS.ProcessEnv;
}

export interface ProcessRunner {
  spawn(
    executable: string,
    args: string[],
    options: InheritedSpawnOptions,
  ): SpawnedProcess;
}

export interface SignalTarget {
  on(signal: ForwardedSignal, listener: () => void): void;
  off(signal: ForwardedSignal, listener: () => void): void;
}

export interface InheritedProcessOptions {
  processRunner?: ProcessRunner;
  signalTarget?: SignalTarget;
  /**
   * Whether standard input is a terminal, which sends the SIGINT of a Ctrl+C
   * to the child itself. Read from the process when left out.
   */
  isTerminalInput?: boolean;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
}

interface SignalForwarder {
  signal: ForwardedSignal;
  handler: () => void;
}

const nodeProcessRunner: ProcessRunner = {
  spawn: (executable, args, options) =>
    loadChildProcess().spawn(executable, args, options),
};

function exitCodeFromSignal(signal: string): number {
  const signalNumber = SIGNAL_NUMBERS.get(signal);
  return signalNumber
    ? SIGNAL_EXIT_CODE_OFFSET + signalNumber
    : FAILURE_EXIT_CODE;
}

function exitCodeFromClose(code: number | null, signal: string | null): number {
  if (code !== null) {
    return code;
  }
  return signal ? exitCodeFromSignal(signal) : FAILURE_EXIT_CODE;
}

/**
 * Passes the signals this process receives on to `child`. A SIGINT that the
 * terminal also delivers to the child is only listened to, so this process
 * outlives the child without interrupting it twice.
 */
function forwardSignals(
  child: SpawnedProcess,
  signalTarget: SignalTarget,
  isTerminalInput: boolean,
): () => void {
  const forwarders: SignalForwarder[] = FORWARDED_SIGNALS.map((signal) => ({
    signal,
    handler: () => {
      if (signal !== "SIGINT" || !isTerminalInput) {
        child.kill(signal);
      }
    },
  }));
  forwarders.forEach(({ signal, handler }) => signalTarget.on(signal, handler));
  return () =>
    forwarders.forEach(({ signal, handler }) =>
      signalTarget.off(signal, handler),
    );
}

function waitForExit(
  child: SpawnedProcess,
  options: InheritedProcessOptions,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const stopForwarding = forwardSignals(
      child,
      options.signalTarget ?? process,
      options.isTerminalInput ?? isatty(STDIN_DESCRIPTOR),
    );
    child.once("error", (error) => {
      stopForwarding();
      reject(error);
    });
    child.once("close", (code, signal) => {
      stopForwarding();
      resolve(exitCodeFromClose(code, signal));
    });
  });
}

export async function runInheritedProcess(
  executable: string,
  args: string[],
  options: InheritedProcessOptions = {},
): Promise<number> {
  const processRunner = options.processRunner ?? nodeProcessRunner;
  const invocation = buildProcessInvocation(
    executable,
    args,
    options.platform ?? process.platform,
  );
  const spawnOptions: InheritedSpawnOptions = { stdio: "inherit" };
  if (invocation.windowsVerbatimArguments) {
    spawnOptions.windowsVerbatimArguments = true;
  }
  if (options.env) {
    spawnOptions.env = options.env;
  }
  const child = processRunner.spawn(
    invocation.executable,
    invocation.args,
    spawnOptions,
  );
  return waitForExit(child, options);
}
