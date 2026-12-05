import { constants } from "node:os";

import {
  buildProcessInvocation,
  FAILURE_EXIT_CODE,
  loadChildProcess,
  SIGNAL_EXIT_CODE_OFFSET,
} from "../core/output";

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

function forwardSignals(
  child: SpawnedProcess,
  signalTarget: SignalTarget,
): () => void {
  const forwarders: SignalForwarder[] = FORWARDED_SIGNALS.map((signal) => ({
    signal,
    handler: () => child.kill(signal),
  }));
  forwarders.forEach(({ signal, handler }) => signalTarget.on(signal, handler));
  return () =>
    forwarders.forEach(({ signal, handler }) =>
      signalTarget.off(signal, handler),
    );
}

function waitForExit(
  child: SpawnedProcess,
  signalTarget: SignalTarget,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const stopForwarding = forwardSignals(child, signalTarget);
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
  return waitForExit(child, options.signalTarget ?? process);
}
