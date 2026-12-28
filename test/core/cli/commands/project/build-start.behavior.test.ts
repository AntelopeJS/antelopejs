import type { AntelopeConfig } from "@antelopejs/interface-core/config";
import { expect } from "chai";
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import sinon from "sinon";

import {
  commandsProjectBuildCommand as cmdBuild,
  commandsProjectStartCommand as cmdStart,
  commonModule as common,
  writeConfig,
} from "../../../../../src/cli";
import {
  BUILD_MODULE_SET_CHANGED_EXIT_CODE,
  cliUiModule as cliUi,
  getProcessUi,
} from "../../../../../src/core/output";
import { projectLaunchModule as projectLaunch } from "../../../../../src/core/repl";
import {
  BuildModuleSetChangedError,
  getActiveShutdownManager,
} from "../../../../../src/core/runtime";
import { setupAntelopeProjectLogging } from "../../../../../src/logging";
import {
  captureOutputAsync,
  collectStderr,
} from "../../../../helpers/capture-output";
import { expectProjectNotFound } from "../../../../helpers/cli-error";
import {
  cleanupTempDir,
  expectJsonFile,
  makeTempDir,
  writeJson,
} from "../../../../helpers/temp";
import { UNSET_EXIT_CODE } from "../../../../helpers/exit-code";

{
  let registerProjectBuildStartBehavior: (this: Mocha.Suite) => void;

  function stubProjectSpinners(): void {
    sinon.stub(cliUi.Spinner.prototype, "start").resolves();
    sinon.stub(cliUi.Spinner.prototype, "succeed").resolves();
    sinon.stub(cliUi.Spinner.prototype, "fail").resolves();
  }

  const checkFailsBuildWhenProjectConfig: (this: Mocha.Suite) => void =
    function () {
      it("fails build when project config is missing", async () => {
        sinon.stub(common, "readConfig").resolves(undefined);
        stubProjectSpinners();

        await expectProjectNotFound(() =>
          cmdBuild().parseAsync(["node", "test", "--project", "/tmp/project"]),
        );
      });

      it("sets exit code when start command fails", async () => {
        sinon.stub(common, "readConfig").resolves({ name: "project" });
        sinon.stub(projectLaunch, "launchFromBuild").rejects(new Error("boom"));

        stubProjectSpinners();
        collectStderr();
        sinon.stub(cliUi, "info");
        const errorStub = sinon.stub(getProcessUi(), "problem");

        const cmd = cmdStart();
        await cmd.parseAsync(["node", "test", "--project", "/tmp/project"]);

        expect(errorStub.called).to.equal(true);
        expect(process.exitCode).to.equal(1);
      });
    };

  const checkExitsWithTheModuleSetChangedCode: (this: Mocha.Suite) => void =
    function () {
      it("exits with the module set changed code when the build no longer matches", async () => {
        sinon.stub(common, "readConfig").resolves({ name: "project" });
        sinon
          .stub(projectLaunch, "launchFromBuild")
          .rejects(new BuildModuleSetChangedError(["api"]));

        stubProjectSpinners();
        collectStderr();
        sinon.stub(cliUi, "info");
        const errorStub = sinon.stub(getProcessUi(), "problem");

        const cmd = cmdStart();
        await cmd.parseAsync([
          "node",
          "test",
          "--project",
          "/tmp/project",
          "--refresh-config",
        ]);

        expect(errorStub.called).to.equal(true);
        expect(process.exitCode).to.equal(BUILD_MODULE_SET_CHANGED_EXIT_CODE);
      });
    };

  registerProjectBuildStartBehavior = () => {
    afterEach(() => {
      sinon.restore();
      process.exitCode = UNSET_EXIT_CODE;
    });

    describe("fails build when project config is missing", function () {
      checkFailsBuildWhenProjectConfig.call(this);
    });

    describe("exits with the module set changed code", function () {
      checkExitsWithTheModuleSetChangedCode.call(this);
    });
  };

  describe("project build/start behavior", function () {
    registerProjectBuildStartBehavior.call(this);
  });
}

describe("project build/start on a project", () => {
  let project: string;

  beforeEach(async () => {
    project = makeTempDir("ajs-build-start-");
    const recorder = path.join(project, "recorder");
    writeJson(path.join(recorder, "package.json"), {
      name: "recorder",
      version: "1.0.0",
      main: "index.js",
    });
    writeFileSync(
      path.join(recorder, "index.js"),
      `const fs = require("node:fs");
exports.construct = (config) =>
  fs.writeFileSync(${JSON.stringify(startedFile())}, JSON.stringify(config));
`,
    );
    const configured = (from: string): Pick<AntelopeConfig, "modules"> => ({
      modules: {
        recorder: {
          source: { type: "local", path: "./recorder" },
          config: { from },
        },
      },
    });
    await writeConfig(project, {
      name: "project",
      ...configured("base"),
      environments: {
        production: configured("production"),
        staging: configured("staging"),
      },
    });
  });

  afterEach(async () => {
    await getActiveShutdownManager()?.shutdown();
    setupAntelopeProjectLogging({ enabled: false });
    cleanupTempDir(project);
  });

  function startedFile(): string {
    return path.join(project, "started.json");
  }

  function run(command: typeof cmdBuild, ...options: string[]) {
    return captureOutputAsync(() =>
      command().parseAsync(["node", "test", "--project", project, ...options]),
    );
  }

  it("writes the build of the environment and prints how to start it", async () => {
    const output = await run(cmdBuild, "--env", "production");

    const artifact = path.join(project, ".antelope", "build", "build.json");
    expectJsonFile(artifact).to.have.property("env", "production");
    expectJsonFile(artifact)
      .to.have.nested.property("modules.recorder.config")
      .that.deep.equals({ from: "production" });
    expect(output.stderr).to.contain("Built 1 module");
    expect(output.stderr).to.contain(artifact);
    expect(output.stderr).to.contain(
      `ajs project start --project ${project} --env production`,
    );
  });

  it("starts a build deployed without the configuration of its project", async () => {
    await run(cmdBuild, "--env", "production");
    rmSync(path.join(project, "antelope.config.ts"));

    await run(cmdStart, "--env", "production");

    expectJsonFile(startedFile()).to.deep.equal({ from: "production" });
    expect(process.exitCode).to.equal(UNSET_EXIT_CODE);
  });

  it("starts the modules with the configuration of the build", async () => {
    await run(cmdBuild, "--env", "production");

    const output = await run(
      cmdStart,
      "--env",
      "staging",
      "--concurrency",
      "3",
    );

    expectJsonFile(startedFile()).to.deep.equal({ from: "production" });
    expect(output.combined).to.contain(
      "build created for environment 'production' with runtime env 'staging'",
    );
  });

  it("starts the modules with the current configuration under --refresh-config", async () => {
    await run(cmdBuild, "--env", "production");

    await run(cmdStart, "--env", "staging", "--refresh-config");

    expectJsonFile(startedFile()).to.deep.equal({ from: "staging" });
  });
});
