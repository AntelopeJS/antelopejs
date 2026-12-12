import path from "node:path";

import { FileHasher } from "../../src/core/runtime";
import type { InMemoryFileSystem } from "./in-memory-filesystem";

/** The read hashes of `file` as the project would read it now. */
export async function readNow(
  fs: InMemoryFileSystem,
  file: string,
): Promise<Map<string, string | undefined>> {
  const resolved = path.resolve(file);
  const hash = (await fs.exists(resolved))
    ? await new FileHasher(fs).hashFile(resolved)
    : undefined;
  return new Map([[resolved, hash]]);
}
