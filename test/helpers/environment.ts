/**
 * Captures the current values of `names` in `process.env` and returns a
 * function that restores them, deleting variables that were unset.
 */
export function saveEnvironment(names: readonly string[]): () => void {
  const saved = names.map((name) => [name, process.env[name]] as const);
  return () => {
    for (const [name, value] of saved) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  };
}
