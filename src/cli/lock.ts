import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import lockfile from "proper-lockfile";

const DEFAULT_LOCK_TIMEOUT_MS = 30000;

export async function acquireLock(
  lockName: string,
): Promise<() => Promise<void>> {
  const sanitizedLockName = lockName.replace(/[^a-zA-Z0-9_]/g, "_");
  const lockDir = path.join(homedir(), ".antelopejs", "locks");
  const lockFile = path.join(lockDir, `${sanitizedLockName}.lock`);

  if (!existsSync(lockFile)) {
    mkdirSync(lockDir, { recursive: true });
    writeFileSync(lockFile, "");
  }

  await lockfile.lock(lockFile, {
    retries: {
      retries: Math.floor(DEFAULT_LOCK_TIMEOUT_MS / 100),
      factor: 1,
      minTimeout: 100,
      maxTimeout: 100,
    },
    stale: DEFAULT_LOCK_TIMEOUT_MS,
  });

  return async () => {
    try {
      await lockfile.unlock(lockFile);
    } catch {
      return;
    }
  };
}
