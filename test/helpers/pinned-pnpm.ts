import { readFileSync } from "node:fs";
import path from "node:path";

/** The `pnpm@<version>` the repository pins in its package.json `packageManager` field. */
export const PINNED_PNPM: string =
  // SAFETY: the repository's package.json pins its package manager.
  (
    JSON.parse(
      readFileSync(path.join(__dirname, "../../package.json"), "utf8"),
    ) as { packageManager: string }
  ).packageManager;
