import { expect } from "chai";
import path from "node:path";
import sinon from "sinon";

import { parseProductionStartArgs, runProductionStart } from "../../../src/cli";
import {
  BUILD_MODULE_SET_CHANGED_EXIT_CODE,
  USAGE_EXIT_CODE,
} from "../../../src/core/output";
import { projectLaunchModule as projectLaunch } from "../../../src/core/repl";
import { BuildModuleSetChangedError } from "../../../src/core/runtime";
import { rejectionOf } from "./fixtures";
import { UNSET_EXIT_CODE } from "../../helpers/exit-code";

function setEnvironment(name: string, value?: string): void {
  if (value === undefined) {
    delete process.env[name];
    return;
  }
  process.env[name] = value;
}

function useProductionStartHooks(): void {
  const originalProject = process.env.ANTELOPEJS_PROJECT;
  const originalEnv = process.env.ANTELOPEJS_LAUNCH_ENV;
  const originalVerbose = process.env.ANTELOPEJS_VERBOSE;

  afterEach(() => {
    sinon.restore();
    process.exitCode = UNSET_EXIT_CODE;
    setEnvironment("ANTELOPEJS_PROJECT", originalProject);
    setEnvironment("ANTELOPEJS_LAUNCH_ENV", originalEnv);
    setEnvironment("ANTELOPEJS_VERBOSE", originalVerbose);
  });
}

describe("production start: option parsing", () => {
  useProductionStartHooks();

  it("parses production launch options", () => {
    const options = parseProductionStartArgs([
      "--project",
      "fixture",
      "--env",
      "production",
      "--concurrency",
      "3",
      "--verbose=runtime,resolution.%",
    ]);

    expect(options).to.deep.equal({
      project: path.resolve("fixture"),
      env: "production",
      verbose: ["runtime", "resolution.*"],
      refreshConfig: false,
    });
  });

  it("reports invalid arguments as a usage error without starting", async () => {
    const launchStub = sinon.stub(projectLaunch, "launchFromBuild").resolves();
    const stderrStub = sinon.stub(process.stderr, "write").returns(true);

    await runProductionStart(["--unknown"]);
    stderrStub.restore();

    expect(launchStub.called).to.equal(false);
    expect(String(stderrStub.firstCall.args[0])).to.include(
      "Unknown option '--unknown'",
    );
    expect(process.exitCode).to.equal(USAGE_EXIT_CODE);
  });

  for (const option of ["-q", "--quiet", "--no-color"]) {
    it(`starts with the global option ${option}`, async () => {
      const launch = sinon.stub(projectLaunch, "launchFromBuild").resolves();

      await runProductionStart([option, "--project", "fixture"]);

      expect(launch.firstCall?.args[0]).to.equal(path.resolve("fixture"));
      expect(process.exitCode).to.equal(UNSET_EXIT_CODE);
    });
  }

  it("never reads the argument after a bare --verbose as channels", () => {
    expect(
      parseProductionStartArgs(["--verbose", "-p", "fixture"]),
    ).to.deep.include({ verbose: ["*"], project: path.resolve("fixture") });
    expect(() => parseProductionStartArgs(["--verbose", "runtime"])).to.throw(
      "Unexpected argument 'runtime'",
    );
  });

  it("supports short options", () => {
    const options = parseProductionStartArgs([
      "-p",
      "fixture",
      "-e",
      "production",
      "-c",
      "2",
    ]);

    expect(options).to.include({
      project: path.resolve("fixture"),
      env: "production",
    });
  });

  it("uses the public environment variables", () => {
    process.env.ANTELOPEJS_PROJECT = "environment-project";
    process.env.ANTELOPEJS_LAUNCH_ENV = "staging";
    process.env.ANTELOPEJS_VERBOSE = "runtime,resolution.%";

    const options = parseProductionStartArgs([]);

    expect(options).to.deep.equal({
      project: path.resolve("environment-project"),
      env: "staging",
      verbose: ["runtime", "resolution.*"],
      refreshConfig: false,
    });
  });

  it("launches the build artifact with the refreshed configuration", async () => {
    const launch = sinon.stub(projectLaunch, "launchFromBuild").resolves();

    await runProductionStart(["--project", "fixture", "--refresh-config"]);

    expect(launch.firstCall.args[2]).to.include({ refreshConfig: true });
  });
});

describe("production start: failure handling", () => {
  useProductionStartHooks();

  it("exits with the module set changed code when the build no longer matches", async () => {
    sinon
      .stub(projectLaunch, "launchFromBuild")
      .rejects(
        new AggregateError(
          [new BuildModuleSetChangedError(["api"])],
          "Failed to launch project",
        ),
      );
    const stderr = sinon.stub(process.stderr, "write").returns(true);

    try {
      await runProductionStart(["--refresh-config"]);
    } finally {
      stderr.restore();
    }

    expect(process.exitCode).to.equal(BUILD_MODULE_SET_CHANGED_EXIT_CODE);
    expect(String(stderr.firstCall.args[0])).to.include("api");
  });

  it("propagates any other start failure", async () => {
    sinon.stub(projectLaunch, "launchFromBuild").rejects(new Error("boom"));

    const thrown = await rejectionOf(runProductionStart(["--refresh-config"]));

    expect(thrown.message).to.equal("boom");
    expect(process.exitCode).to.equal(UNSET_EXIT_CODE);
  });
});
