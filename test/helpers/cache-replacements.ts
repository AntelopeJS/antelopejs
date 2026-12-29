import { existsSync } from "node:fs";
import path from "node:path";

import type { ModuleCache } from "../../src/core/modules";
import { readText } from "./temp";

export const ENTRY = "a@1.0.0";
export const SEEDED = "module.exports = {};\n";
export const DOWNLOADED = "module.exports = 2;\n";

/** The `index.js` in the folder of `ENTRY`, `undefined` once the folder is gone. */
export function entryIndex(cachePath: string): string | undefined {
  const file = path.join(cachePath, ENTRY, "index.js");
  return existsSync(file) ? readText(file) : undefined;
}

export const REPLACEMENTS = [
  {
    label: "getFolder",
    replace: (cache: ModuleCache) => cache.getFolder(ENTRY, false, true),
    replaced: undefined,
  },
  {
    label: "transfer",
    replace: (cache: ModuleCache, source: string) =>
      cache.transfer(source, ENTRY),
    replaced: DOWNLOADED,
  },
];
