import { expect } from "chai";
import { Command } from "commander";
import childProcess from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import sinon from "sinon";

import {
  commandsProjectRunCommand as cmdRun,
  Options,
} from "../../../../../src/cli";
import { ModuleCache } from "../../../../../src/core/modules";
import { CliError, getProcessUi } from "../../../../../src/core/output";
import { projectLaunchModule } from "../../../../../src/core/repl";
import { collectStderr } from "../../../../helpers/capture-output";
import { UNSET_EXIT_CODE } from "../../../../helpers/exit-code";
import { cleanupTempDir, makeTempDir } from "../../../../helpers/temp";

describe("project dev --inspect failures", () => {
  let project: string;
  let runnerFolder: string;
  let child: childProcess.ChildProcess;
  let fork: sinon.SinonStubbedMember<typeof childProcess.fork>;
  let report: sinon.SinonStubbedMember<
    ReturnType<typeof getProcessUi>["problem"]
  >;
  let exit: sinon.SinonStubbedMember<typeof process.exit>;

  beforeEach(async () => {
    project = makeTempDir("ajs-inspect-failure-");
    runnerFolder = makeTempDir("ajs-inspect-runner-");
    writeFileSync(
      path.join(project, "antelope.config.ts"),
      'export default { name: "inspect", modules: {} };\n',
    );
    collectStderr();
    sinon.stub(ModuleCache, "getTemp").resolves(runnerFolder);
    child = new childProcess.ChildProcess();
    fork = sinon.stub(childProcess, "fork").returns(child);
    report = sinon.stub(getProcessUi(), "problem");
    exit = sinon.stub(process, "exit");
    const root = new Command().addOption(Options.verbose);
    root.addCommand(new Command("project").addCommand(cmdRun()));
    await root.parseAsync([
      "node",
      "test",
      "--verbose",
      "loader",
      "project",
      "run",
      "--project",
      project,
      "--inspect",
    ]);
  });

  afterEach(() => {
    sinon.restore();
    process.exitCode = UNSET_EXIT_CODE;
    cleanupTempDir(project);
    cleanupTempDir(runnerFolder);
  });

  async function exitCode() {
    while (!exit.called) {
      await nextTurn();
    }
    return exit.firstCall.args[0];
  }

  it("prints the reason, the fix and the trace of a failed launch, as dev does", async () => {
    const [runnerPath, , options] = fork.firstCall.args;
    const problem = { title: "No module loads", fixes: ["Install them"] };
    const cause = new Error("the first cause");
    sinon
      .stub(projectLaunchModule, "launch")
      .rejects(new CliError({ ...problem, exitCode: 7 }, { cause }));
    sinon.stub(process, "argv").value(["node", String(runnerPath)]);
    sinon.stub(process, "env").value(options?.env);

    require(String(runnerPath));

    expect(await exitCode()).to.equal(7);
    expect(report.firstCall.args[0]).to.deep.include(problem);
    expect(report.firstCall.args[0].details?.join("\n")).to.include(
      "the first cause",
    );
  });

  it("says why the process of the project could not start", async () => {
    child.emit("error", new Error("spawn EAGAIN"));

    expect(await exitCode()).to.equal(1);
    expect(report.firstCall.args[0].reason).to.equal("spawn EAGAIN");
  });
});
