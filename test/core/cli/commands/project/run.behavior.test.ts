import { expect } from "chai";
import { Command } from "commander";
import childProcess from "node:child_process";
import nodeFs from "node:fs";
import sinon from "sinon";

import {
  commandsProjectRunCommand as cmdRun,
  commonModule as common,
  Options,
} from "../../../../../src/cli";
import { ModuleCache } from "../../../../../src/core/modules";
import {
  cliUiModule as cliUi,
  getProcessUi,
} from "../../../../../src/core/output";
import { projectLaunchModule as indexModule } from "../../../../../src/core/repl";
import { collectStderr } from "../../../../helpers/capture-output";
import { UNSET_EXIT_CODE } from "../../../../helpers/exit-code";

const fsPromises = nodeFs.promises;

function stubFork(): sinon.SinonStub<
  [string | URL, (readonly string[])?, childProcess.ForkOptions?],
  unknown
> {
  return sinon.stub(childProcess, "fork");
}

async function waitForAsyncWork(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

function useRunHooks(): void {
  afterEach(() => {
    sinon.restore();
    process.exitCode = UNSET_EXIT_CODE;
  });
}

describe("project run behavior: direct launch", () => {
  useRunHooks();

  it("warns when watch mode is enabled", async () => {
    sinon.stub(common, "readConfig").resolves({ name: "test-project" });
    const startStub = sinon.stub(indexModule, "launch").resolves();
    sinon.stub(cliUi.Spinner.prototype, "start").resolves();
    sinon.stub(cliUi.Spinner.prototype, "succeed").resolves();
    collectStderr();
    const warningStub = sinon.stub(cliUi, "warning");

    const cmd = cmdRun();
    await cmd.parseAsync([
      "node",
      "test",
      "--project",
      "/tmp/project",
      "--watch",
    ]);

    expect(startStub.called).to.equal(true);
    expect(warningStub.called).to.equal(true);
  });

  it("sets exit code when startAntelope throws", async () => {
    sinon.stub(common, "readConfig").resolves({ name: "test-project" });
    const startStub = sinon
      .stub(indexModule, "launch")
      .rejects(new Error("boom"));
    sinon.stub(cliUi.Spinner.prototype, "start").resolves();
    sinon.stub(cliUi.Spinner.prototype, "succeed").resolves();
    collectStderr();
    const errorStub = sinon.stub(getProcessUi(), "problem");

    const cmd = cmdRun();
    await cmd.parseAsync(["node", "test", "--project", "/tmp/project"]);

    expect(startStub.called).to.equal(true);
    expect(errorStub.called).to.equal(true);
    expect(process.exitCode).to.equal(1);
  });

  it("handles non-error failures from startAntelope", async () => {
    sinon.stub(common, "readConfig").resolves({ name: "test-project" });
    const startStub = sinon.stub(indexModule, "launch").callsFake(async () => {
      throw 123;
    });
    sinon.stub(cliUi.Spinner.prototype, "start").resolves();
    sinon.stub(cliUi.Spinner.prototype, "succeed").resolves();
    collectStderr();
    const errorStub = sinon.stub(getProcessUi(), "problem");

    const cmd = cmdRun();
    await cmd.parseAsync(["node", "test", "--project", "/tmp/project"]);

    expect(startStub.called).to.equal(true);
    expect(errorStub.firstCall.args[0].title).to.equal("123");
    expect(process.exitCode).to.equal(1);
  });
});

describe("project run behavior: forked inspector", () => {
  useRunHooks();

  it("uses string inspect options and verbose channels in forked run", async () => {
    const readConfig: sinon.SinonStub = sinon.stub(common, "readConfig");
    readConfig.resolves({});
    const forkStub = stubFork().returns({
      on: sinon.stub().returnsThis(),
    });

    sinon.stub(ModuleCache, "getTemp").resolves("/tmp");
    sinon.stub(fsPromises, "rm").resolves();
    sinon.stub(require("node:fs"), "writeFileSync");

    const startStub = sinon.stub(cliUi.Spinner.prototype, "start").resolves();
    const succeedStub = sinon
      .stub(cliUi.Spinner.prototype, "succeed")
      .resolves();
    const feedback = collectStderr();

    const root = new Command();
    root.addOption(Options.verbose);
    const project = new Command("project");
    project.addCommand(cmdRun());
    root.addCommand(project);

    await root.parseAsync([
      "node",
      "test",
      "--verbose",
      "a,b",
      "project",
      "run",
      "--project",
      "/tmp/project",
      "--inspect",
      "127.0.0.1:9333",
      "--watch",
      "--concurrency",
      "2",
    ]);

    expect(startStub.called).to.equal(true);
    expect(succeedStub.calledWithMatch("unnamed")).to.equal(true);
    expect(feedback()).to.match(/Inspector\s+127\.0\.0\.1:9333/);

    const forkOptions = forkStub.firstCall.args[2];
    expect(forkOptions?.execArgv).to.deep.equal(["--inspect=127.0.0.1:9333"]);
    expect(forkOptions?.env?.ANTELOPE_WATCH).to.equal("true");
    expect(forkOptions?.env?.ANTELOPE_VERBOSE).to.equal("a,b");
  });

  const exitCases: readonly [number | null, number][] = [
    [0, 0],
    [1, 1],
    [null, 1],
  ];

  for (const [childCode, expectedExitCode] of exitCases) {
    it(`forwards inspector exit code ${String(childCode)} as ${expectedExitCode} even when cleanup fails`, async () => {
      sinon.stub(common, "readConfig").resolves({ name: "test-project" });
      const callbacks: Record<string, (...args: unknown[]) => void> = {};
      const child = {
        on(event: string, cb: (...args: unknown[]) => void) {
          callbacks[event] = cb;
          return child;
        },
      };
      stubFork().returns(child);

      sinon.stub(ModuleCache, "getTemp").resolves("/tmp");
      const rmStub = sinon
        .stub(fsPromises, "rm")
        .rejects(new Error("rm failed"));
      sinon.stub(require("node:fs"), "writeFileSync");

      sinon.stub(cliUi.Spinner.prototype, "start").resolves();
      sinon.stub(cliUi.Spinner.prototype, "succeed").resolves();
      collectStderr();
      const exitStub = sinon.stub(process, "exit");

      const cmd = cmdRun();
      await cmd.parseAsync([
        "node",
        "test",
        "--project",
        "/tmp/project",
        "--inspect",
      ]);
      callbacks.exit?.(childCode);
      await waitForAsyncWork();

      expect(rmStub.called).to.equal(true);
      expect(exitStub.calledWith(expectedExitCode)).to.equal(true);
      expect(process.exitCode).to.equal(UNSET_EXIT_CODE);
    });
  }
});
