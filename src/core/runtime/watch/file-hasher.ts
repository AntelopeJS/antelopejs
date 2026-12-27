import { createHash } from "node:crypto";

import type { IFileSystem } from "../../../types";

const VANISHED_PATH_ERROR_CODES = new Set(["ENOENT", "ENOTDIR"]);
const UNREADABLE_PATH_ERROR_CODES = new Set(["EACCES", "EPERM", "ELOOP"]);

function hasCodeOf(error: Error, codes: ReadonlySet<string>): boolean {
  const systemError: NodeJS.ErrnoException = error;
  const { code } = systemError;
  return code !== undefined && codes.has(code);
}

export function isVanishedPathError(error: Error): boolean {
  return hasCodeOf(error, VANISHED_PATH_ERROR_CODES);
}

/** Whether the path is there but may not be read, or is a link to itself. */
export function isUnreadablePathError(error: Error): boolean {
  return hasCodeOf(error, UNREADABLE_PATH_ERROR_CODES);
}

export class FileHasher {
  constructor(private fs: IFileSystem) {}

  async hashFile(filePath: string): Promise<string> {
    const content = await this.fs.readFile(filePath);
    return createHash("sha256").update(content).digest("hex");
  }

  /** Hashes the file, or returns `undefined` when it does not exist. */
  async hashFileIfPresent(filePath: string): Promise<string | undefined> {
    try {
      return await this.hashFile(filePath);
    } catch (error) {
      if (error instanceof Error && isVanishedPathError(error)) {
        return undefined;
      }
      throw error;
    }
  }
}
