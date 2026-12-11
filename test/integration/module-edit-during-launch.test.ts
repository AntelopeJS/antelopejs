import { expect } from "chai";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import launch from "../../src";
import { getActiveShutdownManager } from "../../src/core/runtime";

const RELOAD_TIMEOUT_MS = 8000;
const POLL_MS = 50;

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
    await getActiveShutdownManager()?.shutdown();
    await fs.rm(projectFolder, { recursive: true, force: true });
  });

  it("reloads a local module whose folder changed after it loaded and before the watcher started", async function () {
    this.timeout(30000);
    const startsPath = path.join(projectFolder, "a-starts.txt");
    const modulePath = path.join(projectFolder, "a");
    await fs.mkdir(modulePath, { recursive: true });
    await fs.writeFile(
      path.join(modulePath, "package.json"),
      JSON.stringify({ name: "a", version: "1.0.0", main: "index.js" }),
    );
    await fs.writeFile(
      path.join(modulePath, "index.js"),
      EDITING_MODULE_SOURCE,
    );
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
});
