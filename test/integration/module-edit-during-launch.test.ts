import { expect } from "chai";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sinon from "sinon";

import launch from "../../src";
import { FileWatcher, getActiveShutdownManager } from "../../src/core/runtime";

const RELOAD_TIMEOUT_MS = 8000;
const POLL_MS = 50;
const NO_RELOAD_WINDOW_MS = 1500;
const ASSET_TIME = new Date("2026-01-01T00:00:00Z");

const EDITING_MODULE_SOURCE = `const fs = require("node:fs");
const path = require("node:path");
let cfg;
exports.construct = (c) => { cfg = c; };
exports.start = () => {
  fs.appendFileSync(cfg.startsPath, "started\\n");
  const edited = path.join(__dirname, "edited.js");
  if (!fs.existsSync(edited)) {
    fs.writeFileSync(edited, "module.exports = 1;\\n");
  }
};
exports.stop = () => {};
exports.destroy = () => {};
`;

const REWRITING_MODULE_SOURCE = `const fs = require("node:fs");
const path = require("node:path");
let cfg;
exports.construct = (c) => { cfg = c; };
exports.start = () => {
  fs.appendFileSync(cfg.startsPath, "started\\n");
  const asset = path.join(__dirname, "asset.txt");
  const { atime, mtime } = fs.statSync(asset);
  fs.writeFileSync(asset, "new");
  fs.utimesSync(asset, atime, mtime);
};
exports.stop = () => {};
exports.destroy = () => {};
`;

const LOADING_MODULE_SOURCE = `const fs = require("node:fs");
const path = require("node:path");
const { LoadModule } = require("@antelopejs/interface-core/modules");
let cfg;
exports.construct = (c) => { cfg = c; };
exports.start = async () => {
  await LoadModule(
    "b",
    {
      source: { type: "local", path: cfg.loadedPath, main: "index.js" },
      config: { startsPath: cfg.startsPath },
    },
    true,
  );
  const edited = path.join(cfg.loadedPath, "edited.js");
  if (!fs.existsSync(edited)) {
    fs.writeFileSync(edited, "module.exports = 1;\\n");
  }
};
exports.stop = () => {};
exports.destroy = () => {};
`;

const QUIET_LOADING_MODULE_SOURCE = LOADING_MODULE_SOURCE.replace(
  /  const edited = [\s\S]*?\n  }\n/,
  "",
);

const COUNTING_MODULE_SOURCE = `const fs = require("node:fs");
let cfg;
exports.construct = (c) => { cfg = c; };
exports.start = () => { fs.appendFileSync(cfg.startsPath, "started\\n"); };
exports.stop = () => {};
exports.destroy = () => {};
`;

async function writeModule(
  projectFolder: string,
  name: string,
  source: string,
): Promise<string> {
  const modulePath = path.join(projectFolder, name);
  await fs.mkdir(modulePath, { recursive: true });
  await fs.writeFile(
    path.join(modulePath, "package.json"),
    JSON.stringify({ name, version: "1.0.0", main: "index.js" }),
  );
  await fs.writeFile(path.join(modulePath, "index.js"), source);
  return modulePath;
}

async function writeAssetProject(
  projectFolder: string,
  source: string,
): Promise<{ startsPath: string; assetPath: string }> {
  const startsPath = path.join(projectFolder, "a-starts.txt");
  const assetPath = path.join(
    await writeModule(projectFolder, "a", source),
    "asset.txt",
  );
  await fs.writeFile(assetPath, "old");
  await fs.utimes(assetPath, ASSET_TIME, ASSET_TIME);
  const modules = {
    a: {
      source: { type: "local", path: "./a", main: "index.js" },
      config: { startsPath },
    },
  };
  await fs.writeFile(
    path.join(projectFolder, "antelope.config.ts"),
    `export default ${JSON.stringify({ name: "mod-race", modules })};\n`,
  );
  return { startsPath, assetPath };
}

async function countStarts(startsPath: string): Promise<number> {
  const starts = await fs.readFile(startsPath, "utf-8").catch(() => "");
  return starts.split("\n").filter(Boolean).length;
}

async function waitForStarts(
  startsPath: string,
  expected: number,
): Promise<number> {
  const deadline = Date.now() + RELOAD_TIMEOUT_MS;
  let starts = await countStarts(startsPath);
  while (starts < expected && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    starts = await countStarts(startsPath);
  }
  return starts;
}

describe("module edit during a watch-mode launch", () => {
  let projectFolder: string;

  beforeEach(async () => {
    projectFolder = await fs.mkdtemp(path.join(os.tmpdir(), "ajs-mod-race-"));
  });

  afterEach(async () => {
    sinon.restore();
    await getActiveShutdownManager()?.shutdown();
    await fs.rm(projectFolder, { recursive: true, force: true });
  });

  it("reloads a local module whose folder changed after it loaded and before the watcher started", async function () {
    this.timeout(30000);
    const startsPath = path.join(projectFolder, "a-starts.txt");
    await writeModule(projectFolder, "a", EDITING_MODULE_SOURCE);
    const modules = {
      a: {
        source: { type: "local", path: "./a", main: "index.js" },
        config: { startsPath },
      },
    };
    await fs.writeFile(
      path.join(projectFolder, "antelope.config.ts"),
      `export default ${JSON.stringify({ name: "mod-race", modules })};\n`,
    );

    await launch(projectFolder, "default", { watch: true });

    expect(await waitForStarts(startsPath, 2)).to.equal(2);
  });

  it("reloads a local module whose file was rewritten with the same size and modification time (fails on a second scan that trusts them)", async function () {
    this.timeout(30000);
    const { startsPath } = await writeAssetProject(
      projectFolder,
      REWRITING_MODULE_SOURCE,
    );

    await launch(projectFolder, "default", { watch: true });

    expect(await waitForStarts(startsPath, 2)).to.equal(2);
  });

  it("reloads a local module edited once the second scan read it (fails on a scan that watches its folders only when it ends)", async function () {
    this.timeout(30000);
    const { startsPath, assetPath } = await writeAssetProject(
      projectFolder,
      COUNTING_MODULE_SOURCE,
    );
    const scan = sinon.stub(FileWatcher.prototype, "scanModule");
    scan.callsFake(async function (this: FileWatcher, ...args) {
      await scan.wrappedMethod.apply(this, args);
      if (scan.callCount === 2) {
        await fs.writeFile(assetPath, "new");
      }
    });

    await launch(projectFolder, "default", { watch: true });

    expect(await waitForStarts(startsPath, 2)).to.equal(2);
  });

  it("reloads a local module that another module loaded during the launch and edited before the watcher started", async function () {
    this.timeout(30000);
    const startsPath = path.join(projectFolder, "b-starts.txt");
    await writeModule(projectFolder, "a", LOADING_MODULE_SOURCE);
    const loadedPath = await writeModule(
      projectFolder,
      "b",
      COUNTING_MODULE_SOURCE,
    );
    const modules = {
      a: {
        source: { type: "local", path: "./a", main: "index.js" },
        config: { loadedPath, startsPath },
      },
    };
    await fs.writeFile(
      path.join(projectFolder, "antelope.config.ts"),
      `export default ${JSON.stringify({ name: "mod-race", modules })};\n`,
    );

    await launch(projectFolder, "default", { watch: true });

    expect(await waitForStarts(startsPath, 2)).to.equal(2);
  });

  it("does not reload a local module that another module loaded during the launch when nothing changed", async function () {
    this.timeout(30000);
    const startsPath = path.join(projectFolder, "b-starts.txt");
    await writeModule(projectFolder, "a", QUIET_LOADING_MODULE_SOURCE);
    const loadedPath = await writeModule(
      projectFolder,
      "b",
      COUNTING_MODULE_SOURCE,
    );
    const modules = {
      a: {
        source: { type: "local", path: "./a", main: "index.js" },
        config: { loadedPath, startsPath },
      },
    };
    await fs.writeFile(
      path.join(projectFolder, "antelope.config.ts"),
      `export default ${JSON.stringify({ name: "mod-race", modules })};\n`,
    );

    await launch(projectFolder, "default", { watch: true });

    await new Promise((resolve) => setTimeout(resolve, NO_RELOAD_WINDOW_MS));
    expect(await countStarts(startsPath)).to.equal(1);
  });
});
