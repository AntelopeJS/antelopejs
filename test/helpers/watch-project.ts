import fs from "node:fs/promises";

import { getActiveShutdownManager } from "../../src/core/runtime";

const DEFAULT_TIMEOUT_MS = 8000;
const POLL_MS = 50;

export async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  throw new Error(`Timed out waiting for condition after ${timeoutMs}ms`);
}

export async function readMarker(
  markerPath: string,
): Promise<string | undefined> {
  try {
    return await fs.readFile(markerPath, "utf-8");
  } catch {
    return undefined;
  }
}

/**
 * Stops the project, then any project a restart launches once the one it
 * replaces has stopped: a restart under way when the test ends would otherwise
 * keep running into the next test.
 */
export async function stopProjects(): Promise<void> {
  for (
    let running = getActiveShutdownManager();
    running;
    running = getActiveShutdownManager()
  ) {
    await running.shutdown();
  }
}
