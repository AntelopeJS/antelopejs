import { expect } from "chai";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import sinon from "sinon";

import {
  readConfig,
  runCLI,
  versionCheckModule as versionCheck,
  writeConfig,
} from "../../../../../src/cli";
import {
  FAILURE_EXIT_CODE,
  runWithErrorBoundary,
  SUCCESS_EXIT_CODE,
} from "../../../../../src/core/output";
import { collectStderr } from "../../../../helpers/capture-output";
import {
  type PackageRegistry,
  redirectPackageManagers,
  startPackageRegistry,
} from "../../../../helpers/package-registry";
import { cleanupTempDir, makeTempDir } from "../../../../helpers/temp";
import { UNSET_EXIT_CODE } from "../../../../helpers/exit-code";

const INTERFACE = "@test-scope/interface-greeter";
const REQUIRES_INTERFACE = { dependencies: { [INTERFACE]: "^1.0.0" } };

describe("project modules update behavior: a module version that requires another interface", function () {
  this.timeout(120_000);

  const originalArgv = process.argv.slice();
  let sandbox: string;
  let registry: PackageRegistry;
  let restoreEnvironment: () => void;

  before(async () => {
    sandbox = makeTempDir("ajs-missing-provider-");
    registry = await startPackageRegistry(path.join(sandbox, "registry"), [
      {
        name: INTERFACE,
        versions: ["1.0.0"],
        manifests: { "1.0.0": { antelopeJs: {} } },
      },
      {
        name: "welcome",
        versions: ["1.0.0", "2.0.0"],
        manifests: { "2.0.0": REQUIRES_INTERFACE },
      },
      {
        name: "greeter",
        versions: ["1.0.0"],
        manifests: {
          "1.0.0": {
            ...REQUIRES_INTERFACE,
            antelopeJs: { implements: [INTERFACE] },
          },
        },
      },
    ]);
    restoreEnvironment = redirectPackageManagers(registry, sandbox);
  });

  after(async () => {
    restoreEnvironment();
    await registry.close();
    cleanupTempDir(sandbox);
  });

  afterEach(() => {
    sinon.restore();
    process.argv = originalArgv.slice();
    process.exitCode = UNSET_EXIT_CODE;
  });

  async function update(name: string, modules: Record<string, string>) {
    const project = path.join(sandbox, name);
    await mkdir(project);
    await writeConfig(project, { name, modules });
    sinon.stub(versionCheck, "startUpdateCheck").returns(undefined);
    const stderr = collectStderr();
    const args = ["project", "modules", "update", "--fix"];
    process.argv = ["node", "ajs", ...args, "--project", project];
    await runWithErrorBoundary(() => runCLI(process.argv.slice(2)));
    return {
      exitCode: process.exitCode ?? SUCCESS_EXIT_CODE,
      stderr: stderr(),
      modules: (await readConfig(project))?.modules,
    };
  }

  it("--fix exits 1 and names the interface and the module when no module of the project provides it", async () => {
    const result = await update("no-provider", { welcome: "1.0.0" });

    expect(result.modules).to.deep.equal({ welcome: "2.0.0" });
    expect(result.exitCode).to.equal(FAILURE_EXIT_CODE);
    expect(result.stderr).to.contain(`welcome requires ${INTERFACE}`);
    expect(result.stderr).not.to.contain("ajs project dev");
  });

  it("--fix exits 0 when a module of the project provides the interface", async () => {
    const result = await update("provided", {
      welcome: "1.0.0",
      greeter: "1.0.0",
    });

    expect(result.modules).to.deep.equal({
      welcome: "2.0.0",
      greeter: "1.0.0",
    });
    expect(result.stderr).not.to.contain("Unresolved interface");
    expect(result.exitCode).to.equal(SUCCESS_EXIT_CODE);
  });
});
