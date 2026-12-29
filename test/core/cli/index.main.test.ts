import { expect } from "chai";
import { Command } from "commander";
import fs from "node:fs";
import Module from "node:module";
import path from "node:path";
import sinon from "sinon";

import {
  FORCED_EXIT_GRACE_MS,
  fullCliModule as fullCli,
  versionCheckModule as versionCheck,
} from "../../../src/cli";
import {
  CANCELLED_EXIT_CODE,
  CANCELLED_MESSAGE,
  CancelledError,
  FAILURE_EXIT_CODE,
  getProcessUi,
} from "../../../src/core/output";
import * as logging from "../../../src/logging";

const COMMAND_LINE = [process.execPath, "ajs", "project"];

/**
 * Loads `file` as the program's entry, and returns what makes the entry the
 * previous one again. Bun names the entry in `Bun.main`, and its
 * `Module._load` does nothing.
 */
function loadAsMain(file: string): () => void {
  const bun = globalThis.Bun;
  if (!bun) {
    Module._load(file, null, true);
    return () => {};
  }
  const previous = bun.main;
  bun.main = file;
  require(file);
  return () => {
    bun.main = previous;
  };
}

const cliPath = require.resolve("../../../src/core/cli/index");

function stubRunCliDeps() {
  const packageJsonPath = path.join(
    path.dirname(cliPath),
    "../../../package.json",
  );
  sinon
    .stub(fs, "readFileSync")
    .callThrough()
    .withArgs(packageJsonPath)
    .returns(JSON.stringify({ version: "0.0.0" }));
  sinon.stub(logging, "setupAntelopeProjectLogging");
  sinon.stub(versionCheck, "startUpdateCheck").returns(undefined);
  sinon.stub(Command.prototype, "getOptionValue").returns(undefined);
  sinon.stub(process, "argv").value([...COMMAND_LINE]);
}

function loadCliAsMain() {
  delete require.cache[cliPath];
  delete Module._cache[cliPath];
  const restoreMain = loadAsMain(cliPath);
  return () => {
    restoreMain();
    delete Module._cache[cliPath];
  };
}

async function runMainUntilForcedExit(): Promise<sinon.SinonStub> {
  const previousExitCode = process.exitCode;
  const exitStub = sinon.stub(process, "exit");
  const clock = sinon.useFakeTimers({ shouldAdvanceTime: true });
  const originalListeners = process.listeners("SIGINT");
  process.removeAllListeners("SIGINT");
  const restoreMain = loadCliAsMain();
  try {
    await clock.tickAsync(FORCED_EXIT_GRACE_MS);
    return exitStub;
  } finally {
    clock.restore();
    restoreMain();
    process.removeAllListeners("SIGINT");
    for (const listener of originalListeners) {
      process.on("SIGINT", listener);
    }
    exitStub.restore();
    process.exitCode = previousExitCode;
  }
}

describe("CLI main guard", () => {
  afterEach(() => {
    sinon.restore();
  });

  it("does not register its own SIGINT listener in module scope", () => {
    delete require.cache[cliPath];
    require(cliPath);
    const listenersFromDependencies = process.listenerCount("SIGINT");

    delete require.cache[cliPath];
    require(cliPath);
    expect(process.listenerCount("SIGINT")).to.equal(listenersFromDependencies);
  });

  for (const stream of [process.stdout, process.stderr]) {
    it(`goes on when the reader of file descriptor ${stream.fd} closes it`, async () => {
      stubRunCliDeps();
      sinon.stub(fullCli, "runCLI").resolves();
      await runMainUntilForcedExit();
      const fail = (code: string) => () =>
        stream.emit("error", Object.assign(new Error(code), { code }));

      expect(fail("EPIPE")).to.not.throw();
      expect(fail("EIO")).to.throw("EIO");
    });
  }

  it("exits with the cancelled code when a prompt outside the commands is cancelled", async () => {
    stubRunCliDeps();
    sinon.stub(fullCli, "runCLI").rejects(new CancelledError());
    const errorStub = sinon.stub(console, "error");

    const exitStub = await runMainUntilForcedExit();

    expect(errorStub.calledOnceWith(CANCELLED_MESSAGE)).to.equal(true);
    expect(exitStub.calledOnceWith(CANCELLED_EXIT_CODE)).to.equal(true);
  });

  it("forces the process out when a command reported a failure", async () => {
    stubRunCliDeps();
    sinon.stub(Command.prototype, "parseAsync").callsFake(async () => {
      process.exitCode = 1;
      return new Command();
    });

    const exitStub = await runMainUntilForcedExit();

    expect(exitStub.calledWith(1)).to.equal(true);
  });

  it("reports an unexpected error without its stack trace", async () => {
    stubRunCliDeps();
    sinon.stub(Command.prototype, "parseAsync").rejects(new Error("boom"));
    const problemStub = sinon.stub(getProcessUi(), "problem");
    const errorStub = sinon.stub(console, "error");

    const exitStub = await runMainUntilForcedExit();

    expect(problemStub.calledOnce).to.equal(true);
    expect(problemStub.firstCall.args[0]).to.deep.equal({
      title: "boom",
      details: ["Run with --verbose for the full trace."],
    });
    expect(errorStub.called).to.equal(false);
    expect(exitStub.calledOnceWith(FAILURE_EXIT_CODE)).to.equal(true);
  });

  it("shows the stack trace of an unexpected error with --verbose", async () => {
    stubRunCliDeps();
    const originalArgv = process.argv;
    process.argv = [...originalArgv, "--verbose"];
    sinon.stub(Command.prototype, "parseAsync").rejects(new Error("boom"));
    const problemStub = sinon.stub(getProcessUi(), "problem");

    try {
      await runMainUntilForcedExit();
    } finally {
      process.argv = originalArgv;
    }

    const details = problemStub.firstCall.args[0].details ?? [];
    expect(details[0]).to.equal("Error: boom");
    expect(details.some((line) => line.trim().startsWith("at "))).to.equal(
      true,
    );
  });
});
