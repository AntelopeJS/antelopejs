import { execFileSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { expect } from "chai";
import sinon from "sinon";

import {
  NodeFileSystem,
  WRITE_TEMP_SUFFIX,
} from "../../../src/core/filesystem";
import {
  FileHasher,
  FileWatcher,
  ScanFileSystem,
} from "../../../src/core/runtime";
import { countFsWatchHandles } from "../../helpers/fs-watch-handles";

const EVENT_SETTLE_MS = 300;

class VanishingFileSystem extends ScanFileSystem {
  constructor(private vanishingPaths: string[]) {
    super();
  }

  async readdir(dirPath: string): Promise<string[]> {
    const entries = await super.readdir(dirPath);
    await Promise.all(
      this.vanishingPaths.map((vanishingPath) =>
        rm(vanishingPath, { recursive: true, force: true }),
      ),
    );
    return entries;
  }
}

describe("FileWatcher Integration", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), "ajs-test-"));
    await writeFile(path.join(tempDir, "test.js"), "export const v = 1;");
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("should detect real file changes", async function () {
    this.timeout(5000);

    const watcher = new FileWatcher(new ScanFileSystem());
    await watcher.scanModule("test", tempDir);

    const changePromise = new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("Timed out waiting for change")),
        2000,
      );
      watcher.onModuleChanged((id) => {
        clearTimeout(timeout);
        resolve(id);
      });
    });

    watcher.startWatching();

    try {
      await writeFile(path.join(tempDir, "test.js"), "export const v = 2;");
      expect(await changePromise).to.equal("test");
    } finally {
      watcher.stopWatching();
    }
  });

  it("reports a config write and ignores its temporary file", async function () {
    this.timeout(5000);
    const fs = new NodeFileSystem();
    const configPath = path.join(tempDir, "antelope.config.ts");
    await writeFile(configPath, "old");
    const watcher = new FileWatcher(fs);
    await watcher.scanModule("test", tempDir);
    const moduleChange = sinon.spy();
    const configChange = sinon.spy();
    watcher.onModuleChanged(moduleChange);
    watcher.watchFile(configPath, configChange, {
      readHashes: new Map([
        [configPath, await new FileHasher(fs).hashFile(configPath)],
      ]),
    });
    watcher.startWatching();

    try {
      await fs.writeFile(configPath, "new");
      await writeFile(`${configPath}.other${WRITE_TEMP_SUFFIX}`, "partial");
      await delay(EVENT_SETTLE_MS);

      expect(configChange.calledOnce).to.equal(true);
      expect(moduleChange.called).to.equal(false);
    } finally {
      watcher.stopWatching();
    }
  });

  it("reloads for a directory created at runtime", async function () {
    this.timeout(5000);

    const watcher = new FileWatcher(new ScanFileSystem());
    await watcher.scanModule("test", tempDir);

    const changePromise = new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("Timed out waiting for change")),
        2000,
      );
      watcher.onModuleChanged((id) => {
        clearTimeout(timeout);
        resolve(id);
      });
    });

    watcher.startWatching();

    try {
      const pageDir = path.join(tempDir, "page");
      await mkdir(pageDir);
      await writeFile(path.join(pageDir, "page.js"), "export const p = 1;");
      expect(await changePromise).to.equal("test");
    } finally {
      watcher.stopWatching();
    }
  });

  it("adopts a file created at runtime so later edits also reload", async function () {
    this.timeout(5000);

    const watcher = new FileWatcher(new ScanFileSystem());
    await watcher.scanModule("test", tempDir);

    let count = 0;
    watcher.onModuleChanged((id) => {
      if (id === "test") {
        count++;
      }
    });

    const reaches = (target: number) =>
      new Promise<void>((resolve, reject) => {
        const check = setInterval(() => {
          if (count >= target) {
            clearInterval(check);
            clearTimeout(timeout);
            resolve();
          }
        }, 25);
        const timeout = setTimeout(() => {
          clearInterval(check);
          reject(new Error(`Timed out waiting for ${target} changes`));
        }, 2000);
      });

    watcher.startWatching();

    try {
      const added = path.join(tempDir, "added.js");
      await writeFile(added, "export const a = 1;");
      await reaches(1);
      const changesAfterCreate = count;
      await writeFile(added, "export const a = 2;");
      await reaches(changesAfterCreate + 1);

      expect(count).to.be.greaterThan(changesAfterCreate);
    } finally {
      watcher.stopWatching();
    }
  });
});

describe("FileWatcher Integration with a project root module", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), "ajs-test-"));
    await writeFile(path.join(tempDir, "test.js"), "export const v = 1;");
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("scans a project root whose files disappear during the scan", async () => {
    const stateDir = path.join(tempDir, ".antelope");
    const tmpFile = path.join(stateDir, "dev.json.tmp");
    const tmpDir = path.join(tempDir, "transient");
    await mkdir(stateDir);
    await writeFile(path.join(stateDir, "dev.json"), "{}");
    await writeFile(tmpFile, "{}");
    await mkdir(tmpDir);
    await writeFile(path.join(tmpDir, "file.js"), "export const t = 1;");

    const fs = new VanishingFileSystem([tmpFile, tmpDir]);
    const watcher = new FileWatcher(fs);
    await watcher.scanModule("project", tempDir);

    const reference = new FileWatcher(new ScanFileSystem());
    await reference.scanModule("project", tempDir);
    expect(watcher.getModuleSignature("project")).to.equal(
      reference.getModuleSignature("project"),
    );
  });

  it("scans a folder linked back to its own parent once", async function () {
    this.timeout(5000);
    const nested = path.join(tempDir, "nested");
    await mkdir(nested);
    await symlink(tempDir, path.join(nested, "up"), "junction");
    await symlink(tempDir, path.join(nested, "again"), "junction");

    const handlesBefore = countFsWatchHandles();
    const watcher = new FileWatcher(new ScanFileSystem());
    await watcher.scanModule("test", tempDir);
    watcher.startWatching();
    try {
      expect(countFsWatchHandles() - handlesBefore).to.equal(2);
    } finally {
      watcher.stopWatching();
    }
  });

  it("scans a module once through a link to the folder that holds it", async function () {
    this.timeout(5000);
    const moduleDir = path.join(tempDir, "mod");
    await mkdir(moduleDir);
    await symlink(tempDir, path.join(moduleDir, "project"), "junction");

    const handlesBefore = countFsWatchHandles();
    const watcher = new FileWatcher(new ScanFileSystem());
    await watcher.scanModule("test", moduleDir);
    watcher.startWatching();
    try {
      expect(countFsWatchHandles() - handlesBefore).to.equal(2);
    } finally {
      watcher.stopWatching();
    }
  });

  it("scans past a named pipe instead of waiting on it", async function () {
    if (process.platform === "win32") {
      this.skip();
    }
    this.timeout(5000);
    const reference = new FileWatcher(new ScanFileSystem());
    await reference.scanModule("test", tempDir);
    const pipe = path.join(tempDir, "events.pipe");
    execFileSync("mkfifo", [pipe]);

    const watcher = new FileWatcher(new ScanFileSystem());
    await watcher.scanModule("test", tempDir);

    expect(watcher.getModuleSignature("test")).to.equal(
      reference.getModuleSignature("test"),
    );
  });

  it("scans past a folder it may not read, with a warning", async function () {
    if (process.platform === "win32" || process.getuid?.() === 0) {
      this.skip();
    }
    const locked = path.join(tempDir, "data");
    await mkdir(locked);
    await chmod(locked, 0o000);
    const warn = sinon.stub(console, "warn");

    const watcher = new FileWatcher(new ScanFileSystem());
    try {
      await watcher.scanModule("test", tempDir);
      expect(warn.args.flat().join(" ")).to.include(locked);
    } finally {
      warn.restore();
      await chmod(locked, 0o700);
    }

    const readable = new FileWatcher(new ScanFileSystem());
    await rm(locked, { recursive: true });
    await readable.scanModule("test", tempDir);
    expect(watcher.getModuleSignature("test")).to.equal(
      readable.getModuleSignature("test"),
    );
  });

  it("does not watch an excluded project state folder", async () => {
    const stateDir = path.join(tempDir, ".antelope");
    await mkdir(stateDir);
    await writeFile(path.join(stateDir, "dev.json"), "{}");

    const watcher = new FileWatcher(new ScanFileSystem());
    watcher.excludePath(stateDir);
    await watcher.scanModule("project", tempDir);
    const baseline = watcher.getModuleSignature("project");

    let changes = 0;
    watcher.onModuleChanged(() => changes++);
    watcher.startWatching();

    try {
      await writeFile(path.join(stateDir, "dev.json.tmp"), "{}");
      await rm(path.join(stateDir, "dev.json.tmp"));
      await writeFile(path.join(stateDir, "dev.json"), "{ }");
      await new Promise((resolve) => setTimeout(resolve, EVENT_SETTLE_MS));
    } finally {
      watcher.stopWatching();
    }

    expect(changes).to.equal(0);
    expect(watcher.getModuleSignature("project")).to.equal(baseline);
  });
});

describe("FileWatcher Integration with a scan made while watching", () => {
  let tempDir: string;
  let file: string;
  let watcher: FileWatcher;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), "ajs-test-"));
    file = path.join(tempDir, "test.js");
    await writeFile(file, "export const v = 1;");
    watcher = new FileWatcher(new ScanFileSystem());
    watcher.startWatching();
  });

  afterEach(async () => {
    watcher.stopWatching();
    await rm(tempDir, { recursive: true, force: true });
  });

  it("checks a watched file whose folder the scan already watches (fails on a check made only when the folder starts being watched)", async () => {
    await watcher.scanModule("test", tempDir);

    const seen = new Promise<string>((resolve) => {
      watcher.watchFile(file, resolve, {
        readHashes: new Map([[file, "the hash of what the project read"]]),
      });
    });

    expect(await seen).to.equal(file);
  });

  it("leaves out a file it may not read (fails on a scan that keeps the entry of a file it could not hash)", async function () {
    if (process.platform === "win32" || process.getuid?.() === 0) {
      this.skip();
    }
    const reference = new FileWatcher(new ScanFileSystem());
    await reference.scanModule("test", tempDir);
    const locked = path.join(tempDir, "locked.js");
    await writeFile(locked, "secret", { mode: 0o000 });
    const warn = sinon.stub(console, "warn");

    try {
      await watcher.scanModule("test", tempDir);
      expect(warn.args.flat().join(" ")).to.include(locked);
    } finally {
      warn.restore();
    }

    expect(watcher.getModuleSignature("test")).to.equal(
      reference.getModuleSignature("test"),
    );
  });

  it("opens no watcher once stopped (fails on a scan that goes on watching)", async () => {
    const baseline = countFsWatchHandles();
    watcher.stopWatching();

    await watcher.scanModule("test", tempDir);

    expect(countFsWatchHandles()).to.equal(baseline);
  });
});

describe("FileWatcher Integration with a module that has no src folder", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), "ajs-test-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("watches the other folders of a module that has no src folder", async function () {
    this.timeout(5000);
    const libFile = path.join(tempDir, "lib", "a.js");
    await mkdir(path.dirname(libFile));
    await writeFile(libFile, "export const a = 1;");
    const consoleError = sinon.stub(console, "error");

    const watcher = new FileWatcher(new ScanFileSystem());
    try {
      await watcher.scanModule("test", tempDir, ["src", "lib"]);
      const changePromise = new Promise<string>((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error("Timed out waiting for change")),
          2000,
        );
        watcher.onModuleChanged((id) => {
          clearTimeout(timeout);
          resolve(id);
        });
      });
      watcher.startWatching();

      await writeFile(libFile, "export const a = 2;");
      expect(await changePromise).to.equal("test");
      expect(consoleError.called).to.equal(false);
    } finally {
      watcher.stopWatching();
      consoleError.restore();
    }
  });
});

describe("FileWatcher Integration with a deleted watched folder", () => {
  let parentDir: string;
  let watchedDir: string;

  const watchersClose = (target: number) =>
    new Promise<void>((resolve, reject) => {
      const check = setInterval(() => {
        if (countFsWatchHandles() <= target) {
          clearInterval(check);
          clearTimeout(timeout);
          resolve();
        }
      }, 25);
      const timeout = setTimeout(() => {
        clearInterval(check);
        reject(
          new Error(`${countFsWatchHandles() - target} watchers stayed open`),
        );
      }, 2000);
    });

  const changesAfterDeletion = async (
    watcher: FileWatcher,
    awaitingFolders = 0,
  ) => {
    const baseline = countFsWatchHandles();
    watcher.startWatching();
    expect(countFsWatchHandles()).to.be.greaterThan(baseline);

    await rm(watchedDir, { recursive: true, force: true });
    await watchersClose(baseline + awaitingFolders);
    await new Promise((resolve) => setTimeout(resolve, EVENT_SETTLE_MS));
    const handleFileChange = sinon.spy(watcher, "handleFileChange");
    await new Promise((resolve) => setTimeout(resolve, EVENT_SETTLE_MS));
    return handleFileChange.callCount;
  };

  beforeEach(async () => {
    parentDir = await mkdtemp(path.join(tmpdir(), "ajs-test-"));
    watchedDir = path.join(parentDir, "watched");
    await mkdir(path.join(watchedDir, "src"), { recursive: true });
    await writeFile(
      path.join(watchedDir, "src", "a.js"),
      "export const a = 1;",
    );
    await writeFile(path.join(watchedDir, "antelope.config.ts"), "export {};");
  });

  afterEach(async () => {
    await rm(parentDir, { recursive: true, force: true });
  });

  it("closes the watchers of a module folder deleted while watching", async function () {
    this.timeout(5000);
    const watcher = new FileWatcher(new ScanFileSystem());
    await watcher.scanModule("test", watchedDir);
    try {
      expect(await changesAfterDeletion(watcher, 1)).to.equal(0);
    } finally {
      watcher.stopWatching();
    }
  });

  it("closes the watcher of a project folder deleted while watching", async function () {
    this.timeout(5000);
    const watcher = new FileWatcher(new ScanFileSystem());
    const configPath = path.join(watchedDir, "antelope.config.ts");
    watcher.watchFile(configPath, () => {}, {
      readHashes: new Map([
        [
          configPath,
          await new FileHasher(new NodeFileSystem()).hashFile(configPath),
        ],
      ]),
    });
    const consoleWarn = sinon.stub(console, "warn");
    try {
      expect(await changesAfterDeletion(watcher, 1)).to.equal(0);
    } finally {
      watcher.stopWatching();
      consoleWarn.restore();
    }
  });
});
