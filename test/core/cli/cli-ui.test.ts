import { expect } from "chai";
import * as sinon from "sinon";

import {
  consoleOutput,
  error,
  getProcessUi,
  info,
  stripAnsi,
  success,
  warning,
} from "../../../src/core/output";
import { captureOutput } from "../../helpers/capture-output";

const { symbols } = getProcessUi();
const originalStdoutIsTTY = process.stdout.isTTY;
const originalStderrIsTTY = process.stderr.isTTY;

function restoreProcessStreams(): void {
  sinon.restore();
  process.stdout.isTTY = originalStdoutIsTTY;
  process.stderr.isTTY = originalStderrIsTTY;
}

describe("CLI UI display", () => {
  afterEach(restoreProcessStreams);

  it("writes errors, warnings and info to stderr", () => {
    const output = captureOutput(() => {
      error("Failed");
      warning("Careful");
      info("Note");
    });

    expect(output.stdout).to.equal("");
    expect(stripAnsi(output.stderr)).to.equal(
      [
        `${symbols.levels.error} Failed`,
        `${symbols.levels.warn} Careful`,
        `${symbols.levels.info} Note`,
        "",
      ].join("\n"),
    );
  });

  it("writes success feedback to stderr", () => {
    const output = captureOutput(() => success("Done"));

    expect(output.stdout).to.equal("");
    expect(stripAnsi(output.stderr)).to.equal(
      `${symbols.levels.success} Done\n`,
    );
  });

  it("handles Error objects in warning", () => {
    const err = new Error("test-error");

    const output = captureOutput(() => {
      warning(err);
    });

    expect(output.stdout).to.equal("");
    expect(stripAnsi(output.stderr)).to.equal(
      `${symbols.levels.warn} test-error\n`,
    );
  });

  it("routes the command output adapter to stderr", () => {
    const output = captureOutput(() => {
      consoleOutput.info("Running");
      consoleOutput.warn("Skipped");
      consoleOutput.error("Broken");
      consoleOutput.problem({ title: "Failed", fixes: ["Retry"] });
    });

    expect(output.stdout).to.equal("");
    expect(stripAnsi(output.stderr)).to.equal(
      `${symbols.levels.info} Running\n` +
        `${symbols.levels.warn} Skipped\n` +
        `${symbols.levels.error} Broken\n` +
        `${symbols.levels.error} Failed\n` +
        `  ${symbols.levels.hint} Retry\n`,
    );
  });
});
