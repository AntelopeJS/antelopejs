/**
 * What `process.exitCode` reads when nothing set it. Bun ignores an assignment
 * of `undefined`, so there the tests reset it to `0` and cannot tell an
 * untouched exit code from a successful one.
 */
export const UNSET_EXIT_CODE = process.versions.bun ? 0 : undefined;
