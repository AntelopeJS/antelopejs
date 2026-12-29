import { expect } from "chai";
import childProcess from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import sinon from "sinon";

import { commandsProjectInitCommand as cmdInit } from "../../../../../src/cli";
import {
  buildRegistry,
  TEMPLATE_NAME,
  useInitSandbox,
} from "../../../../helpers/template-registry";

const WORKSPACE_TEMPLATE_FILES = {
  "pnpm-workspace.yaml": "packages:\n  - demo\n",
  "demo/package.json": JSON.stringify({
    name: "demo",
    private: true,
    dependencies: { dep: "file:../dep" },
  }),
  "dep/package.json": JSON.stringify({ name: "dep", version: "1.0.0" }),
};

describe("project init for a template with a pnpm workspace", function () {
  this.timeout(120_000);

  const sandbox = useInitSandbox("antelopejs-init-workspace-");

  beforeEach(() => {
    const execSync = childProcess.execSync;
    sinon
      .stub(childProcess, "execSync")
      .callsFake((command: string, options?: childProcess.ExecSyncOptions) => {
        if (command.startsWith("corepack")) {
          throw new Error("corepack is left out so the test runs pnpm itself");
        }
        return execSync(command, options);
      });
  });

  it("installs the workspace packages of the template too", async () => {
    const registry = buildRegistry(
      sandbox.root,
      { packageManager: "pnpm" },
      WORKSPACE_TEMPLATE_FILES,
    );

    await cmdInit().parseAsync([
      "node",
      "test",
      sandbox.projectDir,
      "--git",
      registry,
      "--template",
      TEMPLATE_NAME,
      "--no-git-init",
      "--yes",
    ]);

    expect(
      existsSync(
        path.join(
          sandbox.projectDir,
          "demo",
          "node_modules",
          "dep",
          "package.json",
        ),
      ),
    ).to.equal(true);
  });
});
