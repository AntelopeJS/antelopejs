import { randomUUID } from "node:crypto";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

import type { IFileSystem } from "../../types";

/**
 * Ends the name of the file {@link NodeFileSystem.writeFile} fills before
 * renaming it over its target.
 */
export const WRITE_TEMP_SUFFIX = ".ajs-write.tmp";

/** Windows refuses a rename over a file that another process has open. */
const BUSY_CODES = new Set(["EACCES", "EBUSY", "EPERM"]);
/** What creating a file beside the target, or renaming one over it, fails with. */
const IN_PLACE_CODES = new Set([...BUSY_CODES, "EROFS"]);
const RENAME_ATTEMPTS = 10;
const RENAME_DELAY_MS = 20;

function errorCode(error: Error): string {
  return "code" in error ? String(error.code) : "";
}

async function renameOnceFree(from: string, to: string): Promise<void> {
  for (let attempt = 1; attempt < RENAME_ATTEMPTS; attempt += 1) {
    try {
      await fs.rename(from, to);
      return;
    } catch (error) {
      if (!(error instanceof Error && BUSY_CODES.has(errorCode(error)))) {
        throw error;
      }
      await delay(RENAME_DELAY_MS * attempt);
    }
  }
  await fs.rename(from, to);
}

export class NodeFileSystem implements IFileSystem {
  async readFile(filePath: string): Promise<Buffer> {
    return fs.readFile(filePath);
  }

  async readFileString(
    filePath: string,
    encoding: BufferEncoding = "utf-8",
  ): Promise<string> {
    return fs.readFile(filePath, encoding);
  }

  /**
   * Replaces the file in one rename, so that a read made meanwhile gets the
   * whole previous content or the whole new one. A symbolic link and the file
   * mode stay, and a file that may not be written is refused. A file that
   * cannot be replaced, because its folder takes no new file or because it is
   * a mount point, is written in place.
   */
  async writeFile(filePath: string, data: Buffer | string): Promise<void> {
    let target: string;
    try {
      target = await fs.realpath(filePath);
    } catch (error) {
      if (!(error instanceof Error && errorCode(error) === "ENOENT")) {
        throw error;
      }
      await fs.writeFile(filePath, data);
      return;
    }
    await fs.access(target, fsSync.constants.W_OK);
    const { mode } = await fs.stat(target);
    const temp = `${target}.${randomUUID()}${WRITE_TEMP_SUFFIX}`;
    try {
      await fs.writeFile(temp, data, { mode });
      await fs.chmod(temp, mode);
      await renameOnceFree(temp, target);
    } catch (error) {
      await fs.rm(temp, { force: true });
      if (!(error instanceof Error && IN_PLACE_CODES.has(errorCode(error)))) {
        throw error;
      }
      await fs.writeFile(target, data);
    }
  }

  async readdir(dirPath: string): Promise<string[]> {
    return fs.readdir(dirPath);
  }

  async stat(filePath: string): Promise<fsSync.Stats> {
    return fs.stat(filePath);
  }

  async mkdir(
    dirPath: string,
    options?: { recursive?: boolean },
  ): Promise<void> {
    await fs.mkdir(dirPath, options);
  }

  async rm(
    filePath: string,
    options?: { recursive?: boolean; force?: boolean },
  ): Promise<void> {
    await fs.rm(filePath, options);
  }

  async exists(filePath: string): Promise<boolean> {
    try {
      await fs.access(filePath);
      return true;
    } catch {
      return false;
    }
  }

  async access(filePath: string): Promise<void> {
    await fs.access(filePath);
  }

  async copyFile(src: string, dest: string): Promise<void> {
    await fs.copyFile(src, dest);
  }

  async rename(oldPath: string, newPath: string): Promise<void> {
    await fs.rename(oldPath, newPath);
  }

  async realpath(filePath: string): Promise<string> {
    return fs.realpath(filePath);
  }
}
