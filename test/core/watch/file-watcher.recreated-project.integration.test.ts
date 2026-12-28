import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect } from "chai";

import { NodeFileSystem } from "../../../src/core/filesystem";
import { FileWatcher } from "../../../src/core/runtime";

const CHANGE_TIMEOUT_MS = 2000;
const SETTLE_MS = 200;

describe("FileWatcher Integration with a recreated project folder", () => {
  let parentDir: string;
  let projectDir: string;
  let configPath: string;
  let watcher: FileWatcher;

  const sha256 = (content: string) =>
    createHash("sha256").update(content).digest("hex");

  const settle = () => new Promise((resolve) => setTimeout(resolve, SETTLE_MS));

  const happens = async (condition: () => boolean): Promise<boolean> => {
    const deadline = Date.now() + CHANGE_TIMEOUT_MS;
    while (!condition() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return condition();
  };

  const watchConfig = (content: string): (string | undefined)[] => {
    const hashes: (string | undefined)[] = [];
    watcher.watchFile(configPath, (_, { hash }) => hashes.push(hash), {
      readHashes: new Map([[configPath, sha256(content)]]),
    });
    return hashes;
  };

  const writeProject = async (config: string) => {
    await mkdir(projectDir, { recursive: true });
    await writeFile(configPath, config);
  };

  beforeEach(async () => {
    parentDir = await mkdtemp(path.join(tmpdir(), "ajs-test-"));
    projectDir = path.join(parentDir, "package", "project");
    configPath = path.join(projectDir, "antelope.config.ts");
    await writeProject("one");
    watcher = new FileWatcher(new NodeFileSystem());
  });

  afterEach(async () => {
    watcher.stopWatching();
    await rm(parentDir, { recursive: true, force: true });
  });

  it("reports the edits of a watched file once its folder is recreated", async () => {
    const hashes = watchConfig("one");
    watcher.startWatching();

    await rm(projectDir, { recursive: true, force: true });
    await settle();
    await writeProject("two");
    expect(await happens(() => hashes.at(-1) === sha256("two"))).to.equal(true);

    await writeFile(configPath, "three");
    expect(await happens(() => hashes.at(-1) === sha256("three"))).to.equal(
      true,
    );
  });

  it("still watches the module that holds the recreated folder of a watched file", async () => {
    const changes: string[] = [];
    watcher.onModuleChanged((id) => changes.push(id));
    await watcher.scanModule("outer", path.dirname(projectDir));
    const hashes = watchConfig("one");
    watcher.startWatching();

    await rm(projectDir, { recursive: true, force: true });
    await settle();
    await writeProject("two");
    expect(await happens(() => hashes.at(-1) === sha256("two"))).to.equal(true);
    await settle();
    const seen = changes.length;
    await writeFile(path.join(projectDir, "added.js"), "");

    expect(await happens(() => changes.length > seen)).to.equal(true);
  });
});
