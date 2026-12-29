/**
 * A runner that keeps at most `limit` of the calls given to it running at once.
 * The others start in the order they came, as places free up.
 */
export function createLimiter(limit: number) {
  let running = 0;
  const queued: (() => void)[] = [];
  return async <Result>(run: () => Promise<Result>): Promise<Result> => {
    if (running < limit) {
      running += 1;
    } else {
      await new Promise<void>((resolve) => queued.push(resolve));
    }
    try {
      return await run();
    } finally {
      const startNext = queued.shift();
      if (startNext) {
        startNext();
      } else {
        running -= 1;
      }
    }
  };
}
