import { lstat, readdir, realpath, rename, stat } from "node:fs/promises";
import * as path from "node:path";
import { extract as extractTarball } from "tar";

import { isObject, isString } from "../../utils";

/** The folder `npm pack` puts the files of a package in. */
export const PACKAGE_FOLDER = "package";

/**
 * Unpacks the tarball `from` into `to`, then rejects when tar refused or
 * rewrote any entry (a `..` path, an absolute path or link, a link that leaves
 * `to`), naming the first. tar skips such an entry and goes on, so the
 * rejection comes only once nothing writes into `to` any more. A tarball that
 * holds one top folder of another name has it renamed to `package`, as npm
 * reads any name. It then rejects a `package` folder that is not
 * self-contained, as {@link assertSelfContained} checks.
 */
export async function extractPackage(from: string, to: string): Promise<void> {
  const refused: string[] = [];
  await extractTarball({
    file: from,
    cwd: to,
    onwarn: (code, message, data) => {
      refused.push(`entry ${refusedEntryPath(data)}: ${code}: ${message}`);
    },
  });
  if (refused.length > 0) {
    throw new Error(refused[0]);
  }
  const folders = (await readdir(to, { withFileTypes: true })).filter((entry) =>
    entry.isDirectory(),
  );
  if (folders.length === 1 && folders[0].name !== PACKAGE_FOLDER) {
    await rename(path.join(to, folders[0].name), path.join(to, PACKAGE_FOLDER));
  }
  await assertSelfContained(to);
}

function entryError(entry: string, reason: string): Error {
  return new Error(`entry ${entry}: ${reason}`);
}

function isInside(folder: string, target: string): boolean {
  const relative = path.relative(folder, target);
  return (
    relative !== "" &&
    !path.isAbsolute(relative) &&
    relative.split(path.sep)[0] !== ".."
  );
}

async function assertLinkStaysInside(
  absolute: string,
  entry: string,
  realRoot: string,
): Promise<void> {
  let target: string;
  try {
    target = await realpath(absolute);
  } catch (error) {
    const code = isObject(error) && isString(error.code) ? error.code : "";
    throw entryError(entry, `is a symlink that does not resolve (${code})`);
  }
  if (!isInside(realRoot, target)) {
    throw entryError(entry, "is a symlink whose real path leaves the package");
  }
  if ((await stat(target)).isDirectory()) {
    throw entryError(entry, "is a symlink to a folder");
  }
}

/**
 * Rejects when the extracted `package` folder under `to` holds an entry that
 * would bring a file from outside it into the module cache, whose copy follows
 * every link: a symlink that does not resolve, whose real path leaves the
 * folder, or that names a folder (a followed folder link can loop), and a hard
 * link with a name outside the folder. tar writes only files, folders,
 * symlinks and hard links, and warns on any other entry type.
 */
async function assertSelfContained(to: string): Promise<void> {
  const root = path.join(to, PACKAGE_FOLDER);
  const rootStat = await lstat(root).catch(() => undefined);
  if (rootStat === undefined) {
    return;
  }
  if (!rootStat.isDirectory()) {
    throw entryError(PACKAGE_FOLDER, "is not a folder");
  }
  const realRoot = await realpath(root);
  const hardLinks = new Map<
    string,
    { entry: string; nlink: bigint; names: number }
  >();
  const folders = [PACKAGE_FOLDER];
  for (
    let folder = folders.pop();
    folder !== undefined;
    folder = folders.pop()
  ) {
    for (const name of (await readdir(path.join(to, folder))).sort()) {
      const entry = path.posix.join(folder, name);
      const absolute = path.join(to, entry);
      const entryStat = await lstat(absolute, { bigint: true });
      if (entryStat.isDirectory()) {
        folders.push(entry);
      } else if (entryStat.isSymbolicLink()) {
        await assertLinkStaysInside(absolute, entry, realRoot);
      } else if (entryStat.nlink > 1n) {
        const key = `${entryStat.dev}:${entryStat.ino}`;
        const names = (hardLinks.get(key)?.names ?? 0) + 1;
        hardLinks.set(key, { entry, nlink: entryStat.nlink, names });
      }
    }
  }
  for (const { entry, nlink, names } of hardLinks.values()) {
    if (BigInt(names) < nlink) {
      throw entryError(entry, "is a hard link to a file outside the package");
    }
  }
}

/** The path of the entry a tar warning is about, as the archive holds it when tar rewrote it. */
function refusedEntryPath(data: unknown): string {
  const warning = isObject(data) ? data : {};
  if (isString(warning.path)) {
    return warning.path;
  }
  const entry = isObject(warning.entry) ? warning.entry : {};
  return isString(entry.path) ? entry.path : "(unnamed)";
}
