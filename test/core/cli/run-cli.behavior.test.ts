import { Logging } from "@antelopejs/interface-core/logging";
import { expect } from "chai";
import { Command, CommanderError } from "commander";
import fs from "node:fs";
import path from "node:path";
import sinon from "sinon";
import { captureOutputAsync } from "../../helpers/capture-output";
import { createMemoryUi } from "../../helpers/memory-ui";
import { cleanupTempDir, makeTempDir } from "../../helpers/temp";

import {
  commonModule as common,
  getCoreVersion,
  runFullCLI as runCLI,
  versionCheckModule as versionCheck,
} from "../../../src/cli";
import {
  CANCELLED_EXIT_CODE,
  CANCELLED_MESSAGE,
  CancelledError,
  CliError,
  FAILURE_EXIT_CODE,
  runWithErrorBoundary,
  stripAnsi,
  SUCCESS_EXIT_CODE,
  USAGE_EXIT_CODE,
} from "../../../src/core/output";
import * as logging from "../../../src/logging";
import { expectInstanceOf } from "./fixtures";
import { UNSET_EXIT_CODE } from "../../helpers/exit-code";

{
  let registerRunCLIBehavior: (this: Mocha.Suite) => void;

  const initializeOriginalArgv = () => process.argv.slice();
  let originalArgv: ReturnType<typeof initializeOriginalArgv>;

  function stubCommon() {
    sinon
      .stub(fs, "readFileSync")
      .returns(JSON.stringify({ version: "0.0.0" }));
    sinon.stub(logging, "setupAntelopeProjectLogging");
    const updateCheckStub = sinon
      .stub(versionCheck, "startUpdateCheck")
      .returns(undefined);
    const parseStub = sinon.stub(Command.prototype, "parseAsync").resolves();
    sinon.stub(Command.prototype, "getOptionValue").returns(undefined);
    return { parseStub, updateCheckStub };
  }

  const checkReportsTheCommandOutcome: (this: Mocha.Suite) => void =
    function () {
      it("prints the help on stdout instead of parsing when no args are provided", async () => {
        process.argv = ["node", "ajs"];
        const { parseStub } = stubCommon();
        const output = await captureOutputAsync(() => runCLI());

        expect(parseStub.called).to.equal(false);
        expect(output.stdout).to.contain("Usage: ajs [options] [command]");
        expect(output.stdout).to.contain("AntelopeJS CLI v0.0.0");
        expect(output.stderr).to.equal("");
      });

      it("cancels the update check when the command fails", async () => {
        process.argv = ["node", "ajs", "config", "show"];
        const { parseStub, updateCheckStub } = stubCommon();
        const check = sinon.createStubInstance(versionCheck.UpdateCheck);
        updateCheckStub.returns(check);
        parseStub.rejects(new Error("boom"));
        const reportStub = sinon.stub(versionCheck, "reportAvailableUpdate");

        let thrown: unknown;
        try {
          await runCLI();
        } catch (err) {
          thrown = err;
        }

        expectInstanceOf(thrown, Error);
        expect(thrown.message).to.equal("boom");
        expect(reportStub.called).to.equal(false);
        expect(check.cancel.calledOnce).to.equal(true);
      });

      it("reports a cancelled prompt with the cancelled exit code", async () => {
        process.argv = ["node", "ajs", "project", "init", "demo"];
        const { parseStub, updateCheckStub } = stubCommon();
        const check = sinon.createStubInstance(versionCheck.UpdateCheck);
        updateCheckStub.returns(check);
        parseStub.rejects(new CancelledError());
        const exitStub = sinon.stub(process, "exit");
        const errorStub = sinon.stub(console, "error");
        const { ui, feedback } = createMemoryUi();

        await runWithErrorBoundary(runCLI, { ui });

        expect(exitStub.called).to.equal(false);
        expect(errorStub.calledOnceWith(CANCELLED_MESSAGE)).to.equal(true);
        expect(feedback.text).to.equal("");
        expect(process.exitCode).to.equal(CANCELLED_EXIT_CODE);
        expect(check.cancel.calledOnce).to.equal(true);
      });

      it("reports a command error once with its own exit code", async () => {
        process.argv = ["node", "ajs", "project", "build", "-e", "staging"];
        const { parseStub } = stubCommon();
        parseStub.rejects(
          new CliError({
            title: "Unknown environment 'staging'",
            reason: "Known environments: default",
            exitCode: USAGE_EXIT_CODE,
          }),
        );
        const { ui, result, feedback } = createMemoryUi();

        await runWithErrorBoundary(runCLI, { ui, verbose: false });

        expect(feedback.text).to.equal(
          "✖ Unknown environment 'staging'\n  Known environments: default\n",
        );
        expect(result.text).to.equal("");
        expect(process.exitCode).to.equal(USAGE_EXIT_CODE);
      });
    };

  const checkReportsAnUnexpectedFailureWithout: (this: Mocha.Suite) => void =
    function () {
      it("reports an unexpected failure without its stack trace", async () => {
        process.argv = ["node", "ajs", "config", "show"];
        const { parseStub } = stubCommon();
        parseStub.rejects(new Error("boom"));
        const { ui, feedback } = createMemoryUi();

        await runWithErrorBoundary(runCLI, { ui, verbose: false });

        expect(feedback.text).to.equal(
          "✖ boom\n  Run with --verbose for the full trace.\n",
        );
        expect(process.exitCode).to.equal(FAILURE_EXIT_CODE);
      });

      it("keeps the usage exit code when commander prints help after an incomplete command", async () => {
        process.argv = ["node", "ajs", "project"];
        const { parseStub } = stubCommon();
        parseStub.rejects(
          new CommanderError(1, "commander.help", "(outputHelp)"),
        );
        const { ui, feedback } = createMemoryUi();

        await runWithErrorBoundary(runCLI, { ui });

        expect(feedback.text).to.equal("");
        expect(process.exitCode).to.equal(USAGE_EXIT_CODE);
      });

      it("keeps a successful exit code when commander exits after help", async () => {
        process.argv = ["node", "ajs", "--help"];
        const { parseStub } = stubCommon();
        parseStub.rejects(
          new CommanderError(0, "commander.helpDisplayed", "(outputHelp)"),
        );
        const { ui, feedback } = createMemoryUi();

        await runWithErrorBoundary(runCLI, { ui });

        expect(feedback.text).to.equal("");
        expect(process.exitCode).to.equal(SUCCESS_EXIT_CODE);
      });
    };

  registerRunCLIBehavior = () => {
    originalArgv = initializeOriginalArgv();

    afterEach(() => {
      process.argv = originalArgv.slice();
      process.exitCode = UNSET_EXIT_CODE;
      sinon.restore();
    });

    describe("reports the outcome of the command", function () {
      checkReportsTheCommandOutcome.call(this);
    });

    describe("reports an unexpected failure without its stack trace", function () {
      checkReportsAnUnexpectedFailureWithout.call(this);
    });
  };

  describe("runCLI behavior", function () {
    registerRunCLIBehavior.call(this);
  });
}

describe("runCLI usage errors", () => {
  const originalArgv = process.argv.slice();

  afterEach(() => {
    process.argv = originalArgv.slice();
    process.exitCode = UNSET_EXIT_CODE;
    sinon.restore();
  });

  async function runUsage(args: string[]) {
    process.argv = ["node", "ajs", ...args];
    sinon.stub(logging, "setupAntelopeProjectLogging");
    sinon.stub(versionCheck, "startUpdateCheck").returns(undefined);
    const stderrStub = sinon.stub(process.stderr, "write").returns(true);
    const { ui, result, feedback } = createMemoryUi();
    try {
      await runWithErrorBoundary(runCLI, { ui, verbose: false });
    } finally {
      stderrStub.restore();
    }
    return { result, feedback, commanderOutput: stderrStub };
  }

  it("formats an unknown command with the suggestion and a help hint", async () => {
    const { result, feedback, commanderOutput } = await runUsage([
      "projet",
      "init",
      "demo",
    ]);

    expect(feedback.text).to.equal(
      [
        "✖ Unknown command 'projet'",
        "  Usage: ajs [options] [command]",
        "  → Did you mean project?",
        "  → Run ajs --help for usage",
        "",
      ].join("\n"),
    );
    expect(result.text).to.equal("");
    expect(commanderOutput.called).to.equal(false);
    expect(process.exitCode).to.equal(USAGE_EXIT_CODE);
  });

  it("formats a missing argument with the usage of the subcommand", async () => {
    const { feedback } = await runUsage(["config", "set", "git"]);

    expect(feedback.text).to.equal(
      [
        "✖ Missing required argument 'value'",
        "  Usage: ajs config set [options] <key> <value>",
        "  → Run ajs config set --help for usage",
        "",
      ].join("\n"),
    );
    expect(process.exitCode).to.equal(USAGE_EXIT_CODE);
  });

  it("accepts --no-color after a subcommand", async () => {
    sinon.stub(common, "readUserConfig").resolves({ git: "repository" });
    const stdoutWrite = sinon.stub(process.stdout, "write").returns(true);
    const { feedback } = await runUsage([
      "config",
      "get",
      "git",
      "--no-color",
    ]).finally(() => stdoutWrite.restore());

    expect(feedback.text).to.equal("");
    expect(process.exitCode).to.equal(UNSET_EXIT_CODE);
  });

  it("formats an unknown option of a nested command", async () => {
    const { feedback } = await runUsage(["project", "modules", "--bogus"]);

    expect(feedback.text.split("\n")[0]).to.equal("✖ Unknown option '--bogus'");
    expect(feedback.text).to.contain(
      "→ Run ajs project modules --help for usage",
    );
    expect(process.exitCode).to.equal(USAGE_EXIT_CODE);
  });
});

describe("runCLI output", () => {
  const originalArgv = process.argv.slice();
  let folder: string;

  beforeEach(() => {
    folder = makeTempDir("ajs-run-cli-");
    logging.setLogAudience("app");
  });

  afterEach(() => {
    process.argv = originalArgv.slice();
    sinon.restore();
    logging.setLogAudience("app");
    logging.setupAntelopeProjectLogging({ enabled: false });
    cleanupTempDir(folder);
  });

  function printed(args: string[], afterwards: () => void = () => undefined) {
    process.argv = ["node", "ajs", ...args];
    return captureOutputAsync(async () => {
      await runCLI();
      afterwards();
    });
  }

  function stubGitSetting(whileReading: () => void = () => undefined): void {
    sinon.stub(common, "readUserConfig").callsFake(async () => {
      whileReading();
      return { git: "repository" };
    });
  }

  it("prints the log lines of a command on stderr, apart from its result", async () => {
    stubGitSetting(() =>
      new Logging.Channel("run-cli").Warn("reading the settings"),
    );

    const output = await printed(["config", "get", "git"]);

    expect(output.stdout).to.equal("repository\n");
    expect(output.stderr).to.contain("reading the settings");
  });

  it("prints the TRACE lines of the --verbose channels only", async () => {
    stubGitSetting();

    const output = await printed(
      ["--verbose=run-cli.first,run-cli.second", "config", "get", "git"],
      () => {
        for (const name of ["first", "second", "third"]) {
          new Logging.Channel(`run-cli.${name}`).Trace(`traced ${name}`);
        }
      },
    );

    expect(output.stderr).to.contain("traced first");
    expect(output.stderr).to.contain("traced second");
    expect(output.stderr).to.not.contain("traced third");
  });

  it("runs the command that follows a bare --verbose", async () => {
    stubGitSetting();
    sinon.stub(logging, "addChannelFilter");

    const output = await printed(["--verbose", "config", "get", "git"]);

    expect(output.stdout).to.equal("repository\n");
  });

  it("prints an available update after the result of the command", async () => {
    stubGitSetting();
    sinon.stub(versionCheck, "startUpdateCheck").returns(
      new versionCheck.UpdateCheck({
        fetch: async () => Response.json({ version: "99.0.0" }),
        cachePath: path.join(folder, "update-check.json"),
        now: Date.now,
      }),
    );

    const output = await printed(["config", "get", "git"]);

    expect(output.combined).to.match(/^repository\n.*Update available/);
    expect(stripAnsi(output.stderr)).to.contain(
      `Update available ${getCoreVersion()} → 99.0.0`,
    );
  });
});
