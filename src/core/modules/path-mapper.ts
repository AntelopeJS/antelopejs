import { statSync } from "node:fs";
import * as path from "node:path";

import type { ModuleManifest } from "./module-manifest";

/** Whether a path names a file, not a folder. */
export type IsFileSync = (filePath: string) => boolean;

function defaultIsFile(filePath: string): boolean {
  try {
    return statSync(filePath, { throwIfNoEntry: false })?.isFile() ?? false;
  } catch {
    return false;
  }
}

/** What `require` appends to a path that is not itself a file, in its order. */
const REQUIRED_FILES = [
  "",
  ".js",
  ".json",
  ".node",
  `${path.sep}package.json`,
  `${path.sep}index.js`,
];

export class PathMapper {
  constructor(private isFile: IsFileSync = defaultIsFile) {}

  resolve(request: string, manifest: ModuleManifest): string | undefined {
    if (manifest.srcAliases) {
      for (const { alias, replace } of manifest.srcAliases) {
        if (request === alias || request.startsWith(`${alias}/`)) {
          return request.length > alias.length
            ? path.join(replace, request.substring(alias.length))
            : replace;
        }
      }
    }

    for (const entry of manifest.paths) {
      if (request.startsWith(entry.key)) {
        const part = request.substring(entry.key.length);
        for (const testPathPart of entry.values) {
          const testPath = path.join(testPathPart, part);
          if (REQUIRED_FILES.some((end) => this.isFile(testPath + end))) {
            return testPath;
          }
        }
      }
    }

    return undefined;
  }
}
