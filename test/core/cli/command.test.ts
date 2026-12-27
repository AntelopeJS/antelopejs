import { expect } from "chai";
import { ChildProcess } from "node:child_process";
import { PassThrough } from "node:stream";
import sinon from "sinon";

import { expectInstanceOf, rejectionOf } from "./fixtures";

import {
  closeStdin,
  ExecError,
  ExecuteCMD,
  ExecuteFile,
  nonInteractiveOptions,
} from "../../../src/core/output";

const FAILING_COMMAND = `node -e "console.log('partial'); console.error('oops'); process.exit(3)"`;

describe("Command Execution", () => {
  afterEach(() => {
    sinon.restore();
  });

  describe("ExecuteCMD spawn options", () => {
    it("adds CI to the caller environment", () => {
      const options = nonInteractiveOptions({
        cwd: "/tmp",
        env: { FOO: "bar" },
      });

      expect(options.cwd).to.equal("/tmp");
      expect(options.env?.CI).to.equal("1");
      expect(options.env?.GIT_TERMINAL_PROMPT).to.equal("0");
      expect(options.env?.FOO).to.equal("bar");
    });

    it("falls back on the process environment", () => {
      const options = nonInteractiveOptions({});

      expect(options.env?.PATH).to.equal(process.env.PATH);
      expect(options.env?.CI).to.equal("1");
    });

    it("closes the child stdin", () => {
      const child = new ChildProcess();
      const stdin = new PassThrough();
      Object.defineProperty(child, "stdin", { value: stdin });
      const end = sinon.spy(stdin, "end");
      closeStdin(child);

      expect(end.calledOnce).to.equal(true);
    });

    it("tolerates a child without stdin", () => {
      expect(() => closeStdin(new ChildProcess())).to.not.throw();
    });
  });

  describe("ExecuteCMD non-interactive execution", () => {
    it("exposes CI=1 to the executed command", async () => {
      const result = await ExecuteCMD("sh -c 'echo CI=$CI'", {});
      expect(result.stdout.trim()).to.equal("CI=1");
    });

    it("does not hang when the command reads stdin", async function () {
      this.timeout(10000);
      const result = await ExecuteCMD("sh -c 'cat; echo drained'", {});
      expect(result.stdout.trim()).to.equal("drained");
    });
  });

  describe("ExecuteCMD", () => {
    it("should execute simple command", async () => {
      const result = await ExecuteCMD("echo hello", {});
      expect(result.stdout.trim()).to.equal("hello");
      expect(result.code).to.equal(0);
    });

    it("should capture stderr", async () => {
      const result = await ExecuteCMD("echo error 1>&2", {});
      expect(result.stderr.trim()).to.equal("error");
    });

    it("rejects with an ExecError carrying the command, its output and exit code", async () => {
      try {
        await ExecuteCMD(FAILING_COMMAND, {});
        expect.fail("Should have rejected");
      } catch (failure) {
        expectInstanceOf(failure, ExecError);
        expect(failure.name).to.equal("ExecError");
        expect(failure.command).to.equal(FAILING_COMMAND);
        expect(failure.stdout.trim()).to.equal("partial");
        expect(failure.stderr.trim()).to.equal("oops");
        expect(failure.exitCode).to.equal(3);
        expect(failure.output.trim()).to.equal("oops\npartial");
        expect(failure.message).to.equal(
          `Command '${FAILING_COMMAND}' failed with exit code 3`,
        );
      }
    });

    it("falls back to stdout when the command wrote nothing on stderr", () => {
      const failure = new ExecError({
        command: "npm install",
        stdout: "only stdout",
        stderr: "",
        code: 1,
      });

      expect(failure.output).to.equal("only stdout");
    });

    it("defaults the exit code to 1 when the command was killed", async () => {
      try {
        await ExecuteCMD("kill -TERM $$", {});
        expect.fail("Should have rejected");
      } catch (err) {
        expectInstanceOf(err, ExecError);
        expect(err.exitCode).to.equal(1);
      }
    });
  });

  describe("ExecuteFile", () => {
    it("passes the arguments to the executable without a shell", async () => {
      const result = await ExecuteFile("echo", ["$CI", "a  b"], {});
      expect(result.stdout.trim()).to.equal("$CI a  b");
    });

    it("exposes CI=1 to the executable", async () => {
      const result = await ExecuteFile("sh", ["-c", "echo CI=$CI"], {});
      expect(result.stdout.trim()).to.equal("CI=1");
    });

    it("rejects with an ExecError naming the command and its exit code", async () => {
      try {
        await ExecuteFile("sh", ["-c", "exit 4"], {});
        expect.fail("Should have rejected");
      } catch (err) {
        expectInstanceOf(err, ExecError);
        expect(err.command).to.equal("sh -c exit 4");
        expect(err.exitCode).to.equal(4);
      }
    });

    it("terminates the executable when the signal aborts", async () => {
      const controller = new AbortController();
      const pending = ExecuteFile("sleep", ["30"], {
        signal: controller.signal,
      });
      controller.abort();

      const thrown = await rejectionOf(pending);
      expect(thrown).to.be.instanceOf(ExecError);
    });
  });
});

describe("A command that fails without an exit code", () => {
  it("names the signal that killed it", async function () {
    if (process.platform === "win32") {
      this.skip();
    }
    const failure = await rejectionOf(ExecuteCMD("kill -KILL $$", {}));

    expectInstanceOf(failure, ExecError);
    expect(failure.output).to.include("SIGKILL");
  });

  it("names the executable that could not start", async () => {
    const failure = await rejectionOf(ExecuteFile("no-such-tool", [], {}));

    expectInstanceOf(failure, ExecError);
    expect(failure.output).to.include("no-such-tool ENOENT");
  });
});

describe("A command that prints over 1 MiB", () => {
  it("resolves with its whole output from a shell", async () => {
    const result = await ExecuteCMD(
      `node -e "process.stdout.write('x'.repeat(2e6))"`,
      {},
    );
    expect(result.stdout).to.have.lengthOf(2e6);
  });

  it("resolves with its whole output from an executable", async () => {
    const result = await ExecuteFile(
      process.execPath,
      ["-e", "process.stdout.write('x'.repeat(2e6))"],
      {},
    );
    expect(result.stdout).to.have.lengthOf(2e6);
  });
});
