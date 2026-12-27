import { readFileSync } from "node:fs";
import path from "node:path";

import config from "../../verify.config.ts";

/** The one-way door kinds whose path rules a set of changed files hits, with the files per kind. */
export function flaggedDoors(files: string[]): { kind: string; files: string[] }[] {
  return Object.entries(config.doors).flatMap(([kind, rule]) => {
    const hits = rule ? files.filter((file) => rule.globs.some((glob) => path.matchesGlob(file, glob))) : [];
    return hits.length > 0 ? [{ kind, files: hits }] : [];
  });
}

/** The files a git patch changes, both names of a renamed one, read from its `diff --git` headers. */
export function patchFiles(patch: string): string[] {
  const headers = readFileSync(patch, "utf8").matchAll(/^diff --git a\/(.+) b\/(.+)$/gm);
  return [...new Set([...headers].flatMap((header) => [header[1], header[2]]))];
}

/** The `One-way-door:` line for a set of flagged kinds, or nothing when none is flagged. */
export function doorLine(doors: { kind: string }[]): string {
  return doors.length > 0 ? `One-way-door: ${doors.map((door) => door.kind).join(", ")}` : "";
}
