import { mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect } from "chai";
import sinon from "sinon";

import { FileWatcher, ScanFileSystem } from "../../../src/core/runtime";

const FILE_COUNT = 40;
const LARGE_FILE_BYTES = 1024 * 1024;

async function countEventLoopTurns(work: () => Promise<void>): Promise<number> {
  let turns = 0;
  let next: NodeJS.Immediate;
  const countTurn = () => {
    turns += 1;
    next = setImmediate(countTurn);
  };
  next = setImmediate(countTurn);
  try {
    await work();
  } finally {
    clearImmediate(next);
  }
  return turns;
}

describe("ScanFileSystem", () => {
  let folder: string;

  beforeEach(async () => {
    folder = await mkdtemp(path.join(tmpdir(), "ajs-scan-fs-"));
  });

  afterEach(async () => {
    sinon.restore();
    await rm(folder, { recursive: true, force: true });
  });

  it("gives the event loop turns during a scan (fails on one that keeps the thread until it ends)", async () => {
    for (let index = 0; index < FILE_COUNT; index += 1) {
      await writeFile(path.join(folder, `${index}.js`), `${index}`);
    }
    let now = 0;
    sinon.stub(performance, "now").callsFake(() => (now += 1));
    const watcher = new FileWatcher(new ScanFileSystem());

    const turns = await countEventLoopTurns(() =>
      watcher.scanModule("test", folder),
    );

    expect(turns).to.be.at.least(FILE_COUNT / 5);
  });

  it("reads a large file in the background (fails on a read that holds the event loop)", async () => {
    const file = path.join(folder, "large.bin");
    await writeFile(file, "");
    await truncate(file, LARGE_FILE_BYTES);
    sinon.stub(performance, "now").returns(0);
    const fs = new ScanFileSystem();
    let content: Buffer | undefined;

    const turns = await countEventLoopTurns(async () => {
      content = await fs.readFile(file);
    });

    expect(content?.length).to.equal(LARGE_FILE_BYTES);
    expect(turns).to.be.at.least(1);
  });
});
