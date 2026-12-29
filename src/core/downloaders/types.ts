import type { CommandResult } from "../output";

export type CommandRunner = (
  command: string,
  options: { cwd?: string; env?: NodeJS.ProcessEnv },
) => Promise<CommandResult>;

export interface DebugLogger {
  Debug(...args: unknown[]): void;
}
