import { getProcessUi } from "./tasks";
import type { CliProblem } from "./types";

export function success(message: string): void {
  getProcessUi().message("success", message);
}

export function error(message: string): void {
  getProcessUi().message("error", message);
}

export interface CommandOutput {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
  problem(problem: CliProblem): void;
}

export function warning(message: string | Error): void {
  const text = message instanceof Error ? message.message : message;
  getProcessUi().message("warn", text);
}

export function info(message: string): void {
  getProcessUi().message("info", message);
}

export const consoleOutput: CommandOutput = {
  info: (message: string) => info(message),
  warn: (message: string) => warning(message),
  error: (message: string) => error(message),
  problem: (problem: CliProblem) => getProcessUi().problem(problem),
};
