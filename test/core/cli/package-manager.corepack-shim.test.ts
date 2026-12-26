import { expect } from "chai";
import sinon from "sinon";

import { getInstallCommand } from "../../../src/core/output";
import { InMemoryFileSystem } from "../../helpers/in-memory-filesystem";

describe("getInstallCommand with a versionless packageManager", () => {
  afterEach(() => sinon.restore());

  it("goes through corepack only when the bare binary is refused", async () => {
    const execSync = sinon
      .stub(require("node:child_process"), "execSync")
      .returns("0.20.0");
    const fs = new InMemoryFileSystem();
    await fs.writeFile(
      "/project/package.json",
      JSON.stringify({ packageManager: "pnpm" }),
    );

    expect(await getInstallCommand("/project", false, fs)).to.equal(
      "pnpm install --ignore-workspace",
    );

    execSync
      .withArgs("pnpm --version", sinon.match({ cwd: "/project" }))
      .throws(new Error("No version specified for pnpm"));
    expect(await getInstallCommand("/project", false, fs)).to.equal(
      "corepack pnpm@10 install --ignore-workspace",
    );
  });
});
