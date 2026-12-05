import { expect } from "chai";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { NodeFileSystem } from "../../src/core/filesystem";
import { ModuleCache } from "../../src/core/modules";
import {
  cacheFolderNames,
  type IdleProcess,
  manifestKeys,
  seedCache,
  startIdleProcess,
} from "../helpers/cache-leases";
import { cleanupTempDir, makeTempDir, readText } from "../helpers/temp";

const ENTRY = "a@1.0.0";
const SEEDED = "module.exports = {};\n";
const DOWNLOADED = "module.exports = 2;\n";

function busyError(): Error {
  return Object.assign(new Error("EBUSY: resource busy or locked"), {
    code: "EBUSY",
  });
}

/**
 * The real file system, except that the folder `busy` behaves as on Windows
 * while a process has it as its working directory: a rename of it fails with
 * `EBUSY`, and a recursive delete empties it, then fails with `EBUSY`.
 */
class BusyFolderFileSystem extends NodeFileSystem {
  constructor(private readonly busy: string) {
    super();
  }

  override rename(source: string, target: string) {
    return source === this.busy
      ? Promise.reject(busyError())
      : super.rename(source, target);
  }

  override async rm(
    file: string,
    options?: { recursive?: boolean; force?: boolean },
  ) {
    if (file !== this.busy) {
      return super.rm(file, options);
    }
    rmSync(path.join(file, "index.js"), { force: true });
    rmSync(path.join(file, "package.json"), { force: true });
    throw busyError();
  }
}

/** The real file system, except that a delete in the trash of `cachePath` fails with `EPERM`. */
class LockedTrashFileSystem extends NodeFileSystem {
  constructor(private readonly cachePath: string) {
    super();
  }

  override rm(
    file: string,
    options?: { recursive?: boolean; force?: boolean },
  ) {
    const trash = path.join(this.cachePath, ".trash");
    return file.startsWith(`${trash}${path.sep}`)
      ? Promise.reject(
          Object.assign(new Error("EPERM: operation not permitted"), {
            code: "EPERM",
          }),
        )
      : super.rm(file, options);
  }
}

/** The `index.js` in the folder of `ENTRY`, `undefined` once it is gone. */
function entryIndex(cachePath: string): string | undefined {
  const file = path.join(cachePath, ENTRY, "index.js");
  return existsSync(file) ? readText(file) : undefined;
}

const REPLACEMENTS = [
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

describe("ModuleCache replacing a folder that a process keeps busy", () => {
  let root: string;
  let cachePath: string;
  let folder: string;
  let source: string;
  let busy: IdleProcess | undefined;

  beforeEach(() => {
    root = makeTempDir("ajs-cache-busy-");
    cachePath = path.join(root, "cache");
    folder = path.join(cachePath, ENTRY);
    source = path.join(root, "download");
    mkdirSync(source);
    writeFileSync(path.join(source, "index.js"), DOWNLOADED);
    seedCache(cachePath, [ENTRY]);
  });

  afterEach(async () => {
    await busy?.stop();
    busy = undefined;
    cleanupTempDir(root);
  });

  for (const { label, replace, replaced } of REPLACEMENTS) {
    it(`${label} keeps a folder it cannot move whole and listed, and names it, where a recursive delete leaves it half empty with a bare EBUSY`, async () => {
      await assert.rejects(
        replace(
          new ModuleCache(cachePath, new BusyFolderFileSystem(folder)),
          source,
        ),
        (error: Error) =>
          [ENTRY, folder, "EBUSY", "terminal", "Close it"].every((part) =>
            error.message.includes(part),
          ),
      );

      expect(entryIndex(cachePath)).to.equal(SEEDED);
      expect(manifestKeys(cachePath)).to.deep.equal([ENTRY]);
    });

    it(`${label} replaces a folder that a process works in, or refuses naming it and keeps it whole, never leaving it half removed`, async () => {
      busy = await startIdleProcess(folder);

      const failure = await replace(new ModuleCache(cachePath), source).then(
        () => undefined,
        (error: unknown) => String(error),
      );

      if (failure === undefined) {
        expect(entryIndex(cachePath)).to.equal(replaced);
        return;
      }
      expect(failure).to.include(folder).and.include("Close it");
      expect(entryIndex(cachePath)).to.equal(SEEDED);
      expect(manifestKeys(cachePath)).to.deep.equal([ENTRY]);
    });

    it(`${label} replaces the folder when its delete from the trash fails, leaving it to the next prune instead of failing the download`, async () => {
      await replace(
        new ModuleCache(cachePath, new LockedTrashFileSystem(cachePath)),
        source,
      );

      expect(entryIndex(cachePath)).to.equal(replaced);
      expect(cacheFolderNames(cachePath, ".trash")).to.have.length(1);
    });
  }
});
