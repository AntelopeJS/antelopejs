import { availableParallelism } from "node:os";

/** The most journeys one `journeys` command runs at once, whatever the host offers. */
export const MAX_JOBS = 4;

/**
 * How many journeys run at once when `--jobs` is not given: one per core,
 * between 2 and `MAX_JOBS`. A journey waits on timers and polls for much of
 * its time, so an orb's 4 cores hold 4, and `MAX_JOBS` leaves the other agents
 * of a larger shared host their share.
 */
export function defaultJobs(cores = availableParallelism()): number {
  return Math.min(MAX_JOBS, Math.max(2, cores));
}

/**
 * Starts every task, at most `limit` at a time, in the order given. The
 * promises come back in that order, so a caller can report them in it while
 * later tasks are still running.
 */
export function runLimited<T>(tasks: (() => Promise<T>)[], limit: number): Promise<T>[] {
  let running = 0;
  const waiting: (() => void)[] = [];
  const release = (): void => {
    running -= 1;
    waiting.shift()?.();
  };
  const acquire = async (): Promise<void> => {
    while (running >= limit) {
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
    running += 1;
  };
  return tasks.map(async (task) => {
    await acquire();
    try {
      return await task();
    } finally {
      release();
    }
  });
}
