import { expect } from "chai";
import assert from "node:assert/strict";

import { ModuleCache } from "../../src/core/modules";
import { InMemoryFileSystem } from "../helpers/in-memory-filesystem";

const PAUSE_MS = 20;

function pause(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, PAUSE_MS));
}

/** An in-memory file system whose copies take a moment, and whose copy of `refused` fails at once. */
class SlowCopyFileSystem extends InMemoryFileSystem {
  running = 0;
  mostRunning = 0;

  constructor(private readonly refused?: string) {
    super();
  }

  override async copyFile(source: string, target: string): Promise<void> {
    if (this.refused !== undefined && source.endsWith(this.refused)) {
      throw new Error("ENOSPC: no space left on device");
    }
    this.running += 1;
    this.mostRunning = Math.max(this.mostRunning, this.running);
    await pause();
    await super.copyFile(source, target);
    this.running -= 1;
  }
}

async function download(fs: InMemoryFileSystem): Promise<ModuleCache> {
  for (const file of ["a.js", "b.js", "lib/c.js", "lib/d.js"]) {
    await fs.writeFile(`/download/${file}`, file);
  }
  return new ModuleCache("/cache", fs);
}

describe("ModuleCache transferring the files of a package", () => {
  it("copies the files of a folder at the same time, where a copy of one file after another takes the sum of their waits", async () => {
    const fs = new SlowCopyFileSystem();
    const cache = await download(fs);

    await cache.transfer("/download", "mod");

    expect(fs.mostRunning).to.be.greaterThan(1);
    expect(await fs.readFileString("/cache/mod/lib/d.js")).to.equal("lib/d.js");
  });

  it("rejects with the failed copy only once no other copy writes into the cache, where Promise.all leaves them running after the download lock is released", async () => {
    const fs = new SlowCopyFileSystem("a.js");
    const cache = await download(fs);

    await assert.rejects(cache.transfer("/download", "mod"), /ENOSPC/);

    expect(fs.running).to.equal(0);
  });
});
