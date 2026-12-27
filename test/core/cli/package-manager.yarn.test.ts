import { expect } from "chai";
import sinon from "sinon";

import {
  findModuleLockfile,
  getInstallCommand,
  getInstallPackagesCommand,
  getModuleCacheInstallCommand,
  getUpdatePackagesPlan,
} from "../../../src/core/output";
import { InMemoryFileSystem } from "../../helpers/in-memory-filesystem";

const FOLDER = "/module";

async function yarnFolder(files: string[] = []): Promise<InMemoryFileSystem> {
  const fs = new InMemoryFileSystem();
  await fs.writeFile(
    `${FOLDER}/package.json`,
    JSON.stringify({ packageManager: "yarn@3.6.4" }),
  );
  for (const file of files) {
    await fs.writeFile(`${FOLDER}/${file}`, "lock");
  }
  return fs;
}

describe("A folder that declares Yarn 2 or later", () => {
  beforeEach(() => {
    sinon.stub(require("node:child_process"), "execSync").returns("0.30.0");
  });
  afterEach(() => sinon.restore());

  it("installs from its lockfile without the flags of Yarn 1", async () => {
    const fs = await yarnFolder(["yarn.lock"]);

    expect(await getInstallCommand(FOLDER, false, fs)).to.equal(
      "corepack yarn@3.6.4 install --immutable",
    );
    expect(await getInstallCommand(FOLDER, false, fs, "update")).to.equal(
      "corepack yarn@3.6.4 install --no-immutable",
    );
  });

  it("adds packages without the flags of Yarn 1", async () => {
    expect(
      await getInstallPackagesCommand(
        ["a", "b"],
        true,
        FOLDER,
        await yarnFolder(),
      ),
    ).to.equal("corepack yarn@3.6.4 add -D a b");
  });

  it("moves a package to an exact version", async () => {
    expect(
      await getUpdatePackagesPlan(
        FOLDER,
        [{ name: "a", version: "1.2.3" }],
        await yarnFolder(),
      ),
    ).to.deep.equal({ update: "corepack yarn@3.6.4 up a@1.2.3" });
  });

  it("is installed in the module cache with npm, from the lockfile npm wrote", async () => {
    const fs = await yarnFolder(["yarn.lock"]);

    expect(await getModuleCacheInstallCommand(FOLDER, fs)).to.equal(
      "npm install --omit=dev --legacy-peer-deps",
    );
    expect(await findModuleLockfile(FOLDER, fs)).to.equal(undefined);

    await fs.writeFile(`${FOLDER}/package-lock.json`, "lock");
    expect(await getModuleCacheInstallCommand(FOLDER, fs)).to.equal(
      "npm ci --prefer-offline --omit=dev --legacy-peer-deps",
    );
    expect(await findModuleLockfile(FOLDER, fs)).to.equal("package-lock.json");
  });
});
