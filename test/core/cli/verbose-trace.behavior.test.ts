import { expect } from "chai";
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { buildRegistry, isolateHome } from "../../helpers/template-registry";
import { makeTempDir } from "../../helpers/temp";
import { COMPILE_ONCE } from "../../helpers/typescript-child";

const CLI = path.resolve(__dirname, "../../../src/core/cli/index.ts");
const SECRET = "s3cretvalue";

describe("ajs --verbose", function () {
  this.timeout(120_000);

  let root: string;
  let restoreHome: () => void;

  beforeEach(() => {
    root = makeTempDir("verbose-trace");
    restoreHome = isolateHome(root);
  });

  afterEach(() => {
    restoreHome();
    rmSync(root, { recursive: true, force: true });
  });

  function initModule(git: string, ...flags: string[]): string {
    const { stdout, stderr } = spawnSync(
      process.execPath,
      [
        "-r",
        COMPILE_ONCE,
        CLI,
        ...flags,
        "module",
        "init",
        path.join(root, "module"),
        "--yes",
        "-g",
        git,
      ],
      { encoding: "utf8", env: { ...process.env, AJS_NO_UPDATE_CHECK: "1" } },
    );
    return `${stdout}${stderr}`;
  }

  it("prints the TRACE lines of the command it runs, and only then", () => {
    const registry = pathToFileURL(buildRegistry(root)).href;

    expect(initModule(registry, "--verbose")).to.contain(
      "Executing command: git clone",
    );
    rmSync(path.join(root, "home", ".antelopejs", "cache"), {
      recursive: true,
    });
    expect(initModule(registry)).to.not.contain("Executing command");
  });

  it("prints no password a git URL holds", () => {
    const output = initModule(
      `http://user:${SECRET}@127.0.0.1:1/registry.git`,
      "--verbose",
    );

    expect(output).to.contain("Executing command: git clone");
    expect(output).to.contain("http://***@127.0.0.1:1/registry.git");
    expect(output).to.not.contain(SECRET);
  });
});
