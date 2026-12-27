import { expect } from "chai";
import sinon from "sinon";

import {
  gitOperationsModule as gitOps,
  runCLI,
  versionCheckModule as versionCheck,
  writeConfig,
} from "../../../src/cli";
import * as indexModule from "../../../src/core/build";
import { ConfigLoader, findConfigPath } from "../../../src/core/config";
import { NodeFileSystem } from "../../../src/core/filesystem";
import { buildArtifactModule } from "../../../src/core/modules";
import {
  cliUiModule as cliUi,
  getProcessUi,
  runWithErrorBoundary,
  stripAnsi,
  USAGE_EXIT_CODE,
} from "../../../src/core/output";
import { launchModule } from "../../../src/core/repl";
import * as logging from "../../../src/logging";
import { cleanupTempDir, makeTempDir, readText } from "../../helpers/temp";
import { buildArtifact } from "./fixtures";
import { UNSET_EXIT_CODE } from "../../helpers/exit-code";

const UNKNOWN_ENVIRONMENT = "staging";
const ACCEPTED_ENVIRONMENT = "PRODUCTION";

interface UnknownEnvironmentCase {
  name: string;
  args: string[];
}

const COMMANDS: UnknownEnvironmentCase[] = [
  { name: "project build", args: ["project", "build"] },
  { name: "project dev", args: ["project", "dev"] },
  { name: "project run", args: ["project", "run"] },
  { name: "project modules list", args: ["project", "modules", "list"] },
  {
    name: "project modules add",
    args: ["project", "modules", "add", "@antelopejs/api"],
  },
  {
    name: "project modules remove",
    args: ["project", "modules", "remove", "billing"],
  },
  { name: "project modules update", args: ["project", "modules", "update"] },
  { name: "project modules install", args: ["project", "modules", "install"] },
  {
    name: "project logging show",
    args: ["project", "logging", "show", "--json"],
  },
  {
    name: "project logging set",
    args: ["project", "logging", "set", "--enable"],
  },
];

async function runCommand(
  projectDir: string,
  args: string[],
): Promise<number | string | null | undefined> {
  const fullArgs = [...args, "--project", projectDir];
  process.argv = ["node", "ajs", ...fullArgs];
  await runWithErrorBoundary(() => runCLI(fullArgs));
  return process.exitCode;
}

function reportedLines(write: sinon.SinonStub): string[] {
  const written = write.args.map((args) => String(args[0])).join("");
  return stripAnsi(written).split("\n");
}

describe("unknown --env", () => {
  const originalArgv = process.argv.slice();
  let projectDir: string;
  let configSource: string;
  let workStubs: sinon.SinonStub[];
  let log: sinon.SinonStub;
  let stderr: sinon.SinonStub;

  beforeEach(async () => {
    projectDir = makeTempDir();
    await writeConfig(projectDir, {
      name: "acme-shop",
      modules: { billing: "1.0.0" },
      environments: { production: {} },
    });
    configSource = readText(
      await findConfigPath(projectDir, new NodeFileSystem()),
    );
    sinon.stub(logging, "setupAntelopeProjectLogging");
    sinon.stub(versionCheck, "startUpdateCheck").returns(undefined);
    sinon.stub(cliUi.Spinner.prototype, "start").resolves();
    sinon.stub(cliUi, "error");
    sinon.stub(cliUi, "info");
    log = sinon.stub(console, "log");
    sinon.stub(console, "error");
    stderr = sinon.stub(process.stderr, "write").returns(true);
    workStubs = [
      sinon.stub(indexModule, "build").resolves(),
      sinon.stub(launchModule, "launch").resolves(),
      sinon.stub(ConfigLoader.prototype, "load").resolves(),
      sinon.stub(gitOps, "loadManifestFromGit").resolves(),
    ];
  });

  afterEach(() => {
    sinon.restore();
    process.argv = originalArgv.slice();
    process.exitCode = UNSET_EXIT_CODE;
    cleanupTempDir(projectDir);
  });

  async function run(
    args: string[],
  ): Promise<number | string | null | undefined> {
    return runCommand(projectDir, [...args, "--env", UNKNOWN_ENVIRONMENT]);
  }

  COMMANDS.forEach(({ name, args }) => {
    it(`${name} exits 2 before doing any work`, async () => {
      const code = await run(args);

      expect(code).to.equal(USAGE_EXIT_CODE);
      expect(reportedLines(stderr)).to.include.members([
        `${getProcessUi().symbols.levels.error} Unknown environment '${UNKNOWN_ENVIRONMENT}'`,
        "  Known environments: default, production",
      ]);
      expect(workStubs.some((stub) => stub.called)).to.equal(false);
      expect(log.called).to.equal(false);
      expect(
        readText(await findConfigPath(projectDir, new NodeFileSystem())),
      ).to.equal(configSource);
    });
  });

  it("refuses an Object.prototype key as an environment", async () => {
    const code = await runCommand(projectDir, [
      "project",
      "build",
      "--env",
      "toString",
    ]);

    expect(code).to.equal(USAGE_EXIT_CODE);
    expect(reportedLines(stderr)).to.include(
      `${getProcessUi().symbols.levels.error} Unknown environment 'toString'`,
    );
  });

  it("names ANTELOPEJS_LAUNCH_ENV when it sets the unknown environment", async () => {
    sinon
      .stub(process, "env")
      .value({ ...process.env, ANTELOPEJS_LAUNCH_ENV: UNKNOWN_ENVIRONMENT });

    const code = await runCommand(projectDir, ["project", "build"]);

    expect(code).to.equal(USAGE_EXIT_CODE);
    expect(reportedLines(stderr)).to.include(
      `  ${getProcessUi().symbols.arrow} '${UNKNOWN_ENVIRONMENT}' is set by ANTELOPEJS_LAUNCH_ENV: change it (or pass --env) to one of them, or add an "environments.${UNKNOWN_ENVIRONMENT}" entry to the project configuration`,
    );
    expect(workStubs.some((stub) => stub.called)).to.equal(false);
  });
});

describe("--env without declared environments", () => {
  const originalArgv = process.argv.slice();
  let projectDir: string;
  let buildStub: sinon.SinonStub;

  beforeEach(async () => {
    projectDir = makeTempDir();
    await writeConfig(projectDir, { name: "acme-shop" });
    sinon.stub(logging, "setupAntelopeProjectLogging");
    sinon.stub(versionCheck, "startUpdateCheck").returns(undefined);
    sinon.stub(cliUi.Spinner.prototype, "start").resolves();
    sinon.stub(cliUi.Spinner.prototype, "succeed").resolves();
    sinon.stub(cliUi, "info");
    sinon.stub(console, "log");
    sinon.stub(process.stderr, "write").returns(true);
    sinon
      .stub(buildArtifactModule, "readBuildArtifact")
      .resolves(buildArtifact());
    buildStub = sinon.stub(indexModule, "build").resolves();
  });

  afterEach(() => {
    sinon.restore();
    process.argv = originalArgv.slice();
    process.exitCode = UNSET_EXIT_CODE;
    cleanupTempDir(projectDir);
  });

  it("project build accepts any --env and builds it", async () => {
    const code = await runCommand(projectDir, [
      "project",
      "build",
      "--env",
      ACCEPTED_ENVIRONMENT,
    ]);

    expect(code).to.equal(UNSET_EXIT_CODE);
    expect(buildStub.firstCall.args[1]).to.equal(ACCEPTED_ENVIRONMENT);
  });

  it("project build accepts any ANTELOPEJS_LAUNCH_ENV and builds it", async () => {
    sinon
      .stub(process, "env")
      .value({ ...process.env, ANTELOPEJS_LAUNCH_ENV: ACCEPTED_ENVIRONMENT });

    const code = await runCommand(projectDir, ["project", "build"]);

    expect(code).to.equal(UNSET_EXIT_CODE);
    expect(buildStub.firstCall.args[1]).to.equal(ACCEPTED_ENVIRONMENT);
  });
});
