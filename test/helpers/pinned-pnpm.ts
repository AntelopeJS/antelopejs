import packageJson from "../../package.json";

/** The `pnpm@<version>` the repository pins in its package.json `packageManager` field. */
export const PINNED_PNPM: string = packageJson.packageManager;
