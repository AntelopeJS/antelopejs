import { MODULE_CONTEXT_INVALIDATED_CODE } from "@antelopejs/interface-core";

const SETTLE_MS = 20;

/** Resolves once the destroyed generation's work has failed unhandled. */
export function waitForOrphanedFailure(timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = setTimeout(() => {
      process.off("unhandledRejection", onRejection);
      reject(new Error("The destroyed generation's work never failed"));
    }, timeoutMs);
    const onRejection: NodeJS.UnhandledRejectionListener = (reason) => {
      if (!(
        reason instanceof Error &&
        "code" in reason &&
        reason.code === MODULE_CONTEXT_INVALIDATED_CODE
      )) {
        return;
      }
      clearTimeout(deadline);
      process.off("unhandledRejection", onRejection);
      setTimeout(resolve, SETTLE_MS);
    };
    process.on("unhandledRejection", onRejection);
  });
}
