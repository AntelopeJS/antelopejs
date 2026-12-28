import * as path from "node:path";

import type { IFileSystem } from "../../types";

/**
 * Copies the content of the folder `source` into `dest`, which it creates,
 * several files at a time. A link is copied as the file it names.
 *
 * @throws the failure of the first entry that cannot be copied, once every
 * other copy has ended, so that nothing writes into `dest` afterwards.
 */
export async function copyFolder(
  source: string,
  dest: string,
  fs: IFileSystem,
): Promise<void> {
  await fs.mkdir(dest, { recursive: true });
  const entries = await fs.readdir(source);
  const copies = await Promise.allSettled(
    entries.map((entry) =>
      copyEntry(path.join(source, entry), path.join(dest, entry), fs),
    ),
  );
  const failed = copies.find((copy) => copy.status === "rejected");
  if (failed !== undefined) {
    throw failed.reason;
  }
}

async function copyEntry(
  source: string,
  dest: string,
  fs: IFileSystem,
): Promise<void> {
  const stat = await fs.stat(source);
  await (stat.isDirectory()
    ? copyFolder(source, dest, fs)
    : fs.copyFile(source, dest));
}
