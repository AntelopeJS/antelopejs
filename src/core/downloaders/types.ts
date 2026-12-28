export interface CommandResult {
  stdout: string;
  stderr: string;
  code: number;
}

export type CommandRunner = (
  command: string,
  options: { cwd?: string; env?: NodeJS.ProcessEnv },
) => Promise<CommandResult>;

export interface DebugLogger {
  Debug(...args: unknown[]): void;
}
