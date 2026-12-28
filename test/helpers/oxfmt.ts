import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { cleanupTempDir, makeTempDir, readText } from "./temp";

const REPOSITORY = path.resolve(__dirname, "../..");
const OXFMT = path.join(
  path.dirname(require.resolve("oxfmt/package.json")),
  "bin",
  "oxfmt",
);
const CONFIG = path.join(REPOSITORY, "oxfmt.config.ts");
const OUTPUT_LIMIT = 256 * 1024 * 1024;

/**
 * `source` as oxfmt formats it with the house preset in `oxfmt.config.ts`,
 * for a file named `fileName`, which picks the parser and its rules.
 */
export function oxfmt(source: string, fileName: string): string {
  const args = [OXFMT, "-c", CONFIG, "--stdin-filepath", fileName];
  return execFileSync(process.execPath, args, {
    input: source,
    encoding: "utf-8",
    maxBuffer: OUTPUT_LIMIT,
    stdio: ["pipe", "pipe", "ignore"],
  });
}

/** Each of `sources` as `oxfmt` formats it, in one process, whose start costs far more than a file. */
export function oxfmtAll(
  sources: readonly string[],
  fileName: string,
): string[] {
  const folder = makeTempDir("ajs-oxfmt-");
  try {
    const files = sources.map((source, index) => {
      const file = path.join(folder, String(index), fileName);
      mkdirSync(path.dirname(file));
      writeFileSync(file, source);
      return file;
    });
    execFileSync(process.execPath, [OXFMT, "-c", CONFIG, folder], {
      stdio: "ignore",
    });
    return files.map(readText);
  } finally {
    cleanupTempDir(folder);
  }
}
