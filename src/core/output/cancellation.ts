import { CANCELLED_EXIT_CODE } from "./exit-codes";
import { isObject } from "../../utils";

export const CANCELLED_ERROR_NAME = "CancelledError";
export const CANCELLED_MESSAGE = "Cancelled";

export function isPromptCancellation(error: unknown): boolean {
  return isObject(error) && error.name === CANCELLED_ERROR_NAME;
}

export function reportCancellation(): void {
  console.error(CANCELLED_MESSAGE);
  process.exitCode = CANCELLED_EXIT_CODE;
}
