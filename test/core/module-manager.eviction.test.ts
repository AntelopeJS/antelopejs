import { expect } from "chai";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import v8 from "node:v8";
import vm from "node:vm";
import { ModuleManager } from "../../src/core/modules";
import { defined } from "../helpers/defined";
import { manifestFixture, moduleFixture } from "../helpers/module-fixtures";

v8.setFlagsFromString("--expose-gc");

const COLLECTION_ATTEMPTS = 50;
const COLLECTION_PAUSE_MS = 20;

/**
 * Whether forced collections free the object of `ref`. V8 optimizes hot
 * functions on a background thread, and an optimization in progress holds the
 * objects its function reached, so the first collections may keep them.
 */
async function isFreed(ref: WeakRef<object>): Promise<boolean> {
  for (let attempt = 0; attempt < COLLECTION_ATTEMPTS; attempt++) {
    await pause(COLLECTION_PAUSE_MS);
    vm.runInNewContext("gc()");
    if (ref.deref() === undefined) {
      return true;
    }
  }
  return false;
}

describe("ModuleManager eviction", () => {
  let root: string;
  let loaderFile: string;
  let dependencyFile: string;
  let dataFile: string;

  function write(file: string, source: string): string {
    const filePath = path.join(root, file);
    mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileSync(filePath, source);
    return filePath;
  }

  afterEach(() => {
    delete require.cache[loaderFile];
    delete require.cache[dependencyFile];
    delete require.cache[dataFile];
    rmSync(root, { recursive: true, force: true });
  });

  it("frees the old copy of a reloaded module", async () => {
    root = mkdtempSync(path.join(os.tmpdir(), "ajs-reload-"));
    dependencyFile = write("module/node_modules/dep.js", "");
    dataFile = path.join(root, "data.json");
    const firstFile = write("module/first.js", "");
    write("module/second.js", 'require("./node_modules/dep.js");');
    const entryFile = write(
      "module/index.js",
      ['require("./first.js");', 'require("./second.js");'].join("\n"),
    );
    loaderFile = write("loader.js", 'require("./module/index.js");');
    require(loaderFile);
    Reflect.set(require.cache, dataFile, { exports: {}, loaded: true });
    const oldCopy = new WeakRef(defined(require.cache[firstFile]));
    const manager = new ModuleManager();
    manager["loaded"].set("reloaded", {
      module: moduleFixture({
        manifest: manifestFixture({
          folder: path.join(root, "module"),
          main: entryFile,
        }),
      }),
      config: {},
    });

    manager.unrequireModuleFiles("reloaded");

    expect(await isFreed(oldCopy)).to.equal(true);
  });

  it("tears down a module nested in the node_modules another module keeps", async () => {
    root = mkdtempSync(path.join(os.tmpdir(), "ajs-teardown-"));
    dependencyFile = write("outer/node_modules/dep.js", "");
    dataFile = path.join(root, "data.json");
    const outerFile = write("outer/index.js", "");
    const nestedFile = write("outer/node_modules/nested/index.js", "");
    loaderFile = write(
      "loader.js",
      [outerFile, nestedFile, dependencyFile]
        .map((file) => `require(${JSON.stringify(file)});`)
        .join("\n"),
    );
    require(loaderFile);
    const manager = new ModuleManager();
    for (const [id, main] of [
      ["outer", outerFile],
      ["nested", nestedFile],
    ]) {
      manager["loaded"].set(id, {
        module: moduleFixture({
          id,
          manifest: manifestFixture({ folder: path.dirname(main), main }),
        }),
        config: {},
      });
    }

    await manager.destroyAll();

    expect(
      [outerFile, nestedFile, dependencyFile].filter(
        (file) => require.cache[file],
      ),
    ).to.deep.equal([dependencyFile]);
  });
});
