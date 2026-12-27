/** Process-level responsibilities the runtime claims from whoever owns the process. */
export interface RuntimePolicy {
  /**
   * Install `uncaughtException` / `unhandledRejection` handlers. Process
   * warnings are left to Node.js, which prints them on stderr.
   */
  processHandlers: boolean;
  /** Claim `SIGINT` and `SIGTERM`. */
  signals: boolean;
  /** Draw progress spinners on stdout. */
  terminal: boolean;
  /** Reset the global logger and take over the log transport, writing log lines as the output of an application. */
  logging: boolean;
}

export const DEFAULT_RUNTIME_POLICY: Readonly<RuntimePolicy> = Object.freeze({
  processHandlers: true,
  signals: true,
  terminal: true,
  logging: true,
});

export const EMBEDDED_RUNTIME_POLICY: Readonly<RuntimePolicy> = Object.freeze({
  processHandlers: false,
  signals: false,
  terminal: false,
  logging: false,
});

/** `base` with the fields that `overrides` sets; one set to `undefined` counts as unset. */
export function resolveRuntimePolicy(
  overrides: Partial<RuntimePolicy> = {},
  base: Readonly<RuntimePolicy> = DEFAULT_RUNTIME_POLICY,
): RuntimePolicy {
  return {
    processHandlers: overrides.processHandlers ?? base.processHandlers,
    signals: overrides.signals ?? base.signals,
    terminal: overrides.terminal ?? base.terminal,
    logging: overrides.logging ?? base.logging,
  };
}
