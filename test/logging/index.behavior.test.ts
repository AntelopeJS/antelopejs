import { RunWithResponsibleModule } from "@antelopejs/interface-core";
import { Logging } from "@antelopejs/interface-core/logging";
import { expect } from "chai";
import * as sinon from "sinon";

import { getProcessTasks } from "../../src/core/output";
import {
  addChannelFilter,
  isLevelName,
  levelMap,
  setLogAudience,
  setupAntelopeProjectLogging,
} from "../../src/logging";
import { CapturedOutput, captureOutput } from "../helpers/capture-output";

const ASYNC_CONTEXT_WARNING =
  "GetResponsibleModule called from within an async context";

function countOccurrences(output: string, needle: string): number {
  return output.split(needle).length - 1;
}

{
  let registerLoggingModule: (this: Mocha.Suite) => void;

  let registerLevelMap: (this: Mocha.Suite) => void;
  {
    registerLevelMap = () => {
      it("should map level names to numbers", () => {
        expect(levelMap.trace).to.equal(0);
        expect(levelMap.debug).to.equal(10);
        expect(levelMap.info).to.equal(20);
        expect(levelMap.warn).to.equal(30);
        expect(levelMap.error).to.equal(40);
      });

      it("names only its own keys as levels", () => {
        expect(isLevelName("warn")).to.equal(true);
        expect(isLevelName("constructor")).to.equal(false);
        expect(isLevelName("toString")).to.equal(false);
      });
    };
  }

  let registerTerminalOutput: (this: Mocha.Suite) => void;
  {
    registerTerminalOutput = () => {
      it("should write an INFO event to stdout when enabled", () => {
        setupAntelopeProjectLogging({ enabled: true });

        const output = captureOutput(() => Logging.Info("service ready"));

        expect(output.stdout).to.contain("[INFO]");
        expect(output.stdout).to.contain("service ready");
        expect(output.stderr).to.equal("");
      });

      it("should write nothing when disabled", () => {
        setupAntelopeProjectLogging({ enabled: false });

        const output = captureOutput(() => Logging.Info("never shown"));

        expect(output.stdout).to.equal("");
        expect(output.stderr).to.equal("");
      });

      it("should route ERROR to stderr", () => {
        setupAntelopeProjectLogging({ enabled: true });

        const output = captureOutput(() => Logging.Error("boom"));

        expect(output.stderr).to.contain("boom");
        expect(output.stdout).to.equal("");
      });

      it("keeps the token a module prints, and hides one in a command core runs", () => {
        setupAntelopeProjectLogging({ enabled: true });
        const address = "http://localhost:3001/onboarding?token=";

        const output = captureOutput(() => {
          Logging.Warn(`open ${address}module-token`);
          new Logging.Channel("loader.git").Warn(`clone ${address}git-token`);
          new Logging.Channel("cli.command").Warn(`run ${address}cli-token`);
        });

        expect(output.stdout).to.contain(`open ${address}module-token`);
        expect(output.stdout).to.contain(`clone ${address}***`);
        expect(output.stdout).to.contain(`run ${address}***`);
      });

      it("should keep each level on its stream while a task is running", () => {
        setupAntelopeProjectLogging({ enabled: true });
        const tasks = getProcessTasks();
        const writeSpy = sinon.spy(tasks, "write");
        const task = tasks.start("Working");

        const output = captureOutput(() => {
          Logging.Error("boom");
          Logging.Info("ready");
        });
        task.dismiss();

        expect(writeSpy.firstCall.args[0]).to.equal(process.stderr);
        expect(writeSpy.secondCall.args[0]).to.equal(process.stdout);
        expect(output.stderr).to.contain("boom");
        expect(output.stdout).to.contain("ready");
        expect(output.stdout).to.not.contain("boom");
      });
    };
  }

  let registerChannelFiltering: (this: Mocha.Suite) => void;
  {
    registerChannelFiltering = () => {
      it("should drop a channel below its threshold", () => {
        setupAntelopeProjectLogging({
          enabled: true,
          channelFilter: { "quiet-probe": "error" },
        });
        const channel = new Logging.Channel("quiet-probe");

        const dropped = captureOutput(() => channel.Info("below threshold"));
        const kept = captureOutput(() => channel.Error("at threshold"));

        expect(dropped.stdout).to.equal("");
        expect(kept.stderr).to.contain("at threshold");
      });

      it("should filter a channel named like an Object.prototype member by its own threshold", () => {
        setupAntelopeProjectLogging({
          enabled: true,
          channelFilter: { constructor: "error" },
        });
        const channel = new Logging.Channel("constructor");

        const dropped = captureOutput(() => channel.Info("below threshold"));
        const kept = captureOutput(() => channel.Error("at threshold"));

        expect(dropped.stdout).to.equal("");
        expect(kept.stderr).to.contain("at threshold");
      });

      it("should read a threshold named like an Object.prototype member as an unknown level", () => {
        setupAntelopeProjectLogging({
          enabled: true,
          channelFilter: { "odd-level-probe": "constructor" },
        });
        const channel = new Logging.Channel("odd-level-probe");

        const dropped = captureOutput(() => channel.Info("below warn"));
        const kept = captureOutput(() => channel.Warn("at warn"));

        expect(dropped.stdout).to.equal("");
        expect(kept.stdout).to.contain("at warn");
      });

      it("should read an empty threshold as an unknown level", () => {
        setupAntelopeProjectLogging({
          enabled: true,
          channelFilter: { "empty-level-probe": "" },
        });
        const channel = new Logging.Channel("empty-level-probe");

        const dropped = captureOutput(() => channel.Info("below warn"));
        const kept = captureOutput(() => channel.Warn("at warn"));

        expect(dropped.stdout).to.equal("");
        expect(kept.stdout).to.contain("at warn");
      });

      it("should leave the channel filters of the caller as they were", () => {
        const channelFilter = { "caller-probe": "error" };
        setupAntelopeProjectLogging({ enabled: true, channelFilter });

        addChannelFilter("caller-probe", levelMap.trace);

        expect(channelFilter).to.deep.equal({ "caller-probe": "error" });
      });

      it("should lower a channel threshold through addChannelFilter", () => {
        setupAntelopeProjectLogging({ enabled: true });
        const channel = new Logging.Channel("verbose-probe");

        const before = captureOutput(() => channel.Debug("hidden"));
        addChannelFilter("verbose-probe", levelMap.trace);
        const after = captureOutput(() => channel.Debug("revealed"));

        expect(before.stdout).to.equal("");
        expect(after.stdout).to.contain("revealed");
      });
    };
  }

  let registerModuleTracking: (this: Mocha.Suite) => void;
  {
    const checkShouldPrefixTheResponsibleModule: (this: Mocha.Suite) => void =
      function () {
        it("should prefix the responsible module", () => {
          setupAntelopeProjectLogging({
            enabled: true,
            moduleTracking: { enabled: true, includes: [], excludes: [] },
          });

          const output = captureOutput(() =>
            RunWithResponsibleModule("tagged-probe", () =>
              Logging.Info("tagged"),
            ),
          );

          expect(output.stdout).to.contain("(tagged-probe)");
        });

        it("should not filter by module when tracking is disabled", () => {
          setupAntelopeProjectLogging({
            enabled: true,
            moduleTracking: {
              enabled: false,
              includes: ["kept-probe"],
              excludes: ["core"],
            },
          });

          const output = captureOutput(() => Logging.Info("unfiltered"));

          expect(output.stdout).to.contain("unfiltered");
          expect(output.stdout).to.not.contain("(core)");
        });

        it("emits one line for a log raised from a timer callback, without asking again for the module of its own GetResponsibleModule warning", async () => {
          setupAntelopeProjectLogging({
            enabled: true,
            moduleTracking: { enabled: true, includes: [], excludes: [] },
          });

          const output = await new Promise<CapturedOutput>((resolve) => {
            setTimeout(() => {
              resolve(
                captureOutput(() => Logging.Info("from a timer callback")),
              );
            }, 1);
          });

          expect(
            countOccurrences(output.stdout, "from a timer callback"),
          ).to.equal(1);
          expect(output.stdout).to.contain("(core)");
          expect(
            countOccurrences(output.stderr, ASYNC_CONTEXT_WARNING),
          ).to.be.at.most(1);
        });

        it("should attribute unmodule logs to the core module", () => {
          setupAntelopeProjectLogging({
            enabled: true,
            moduleTracking: { enabled: true, includes: [], excludes: [] },
          });

          const output = captureOutput(() => Logging.Info("framework"));

          expect(output.stdout).to.contain("(core)");
        });

        it("should hide core logs when core is excluded", () => {
          setupAntelopeProjectLogging({
            enabled: true,
            moduleTracking: { enabled: true, includes: [], excludes: ["core"] },
          });

          const output = captureOutput(() => Logging.Info("framework"));

          expect(output.stdout).to.equal("");
        });

        it("should hide core logs when includes omits core", () => {
          setupAntelopeProjectLogging({
            enabled: true,
            moduleTracking: {
              enabled: true,
              includes: ["kept-probe"],
              excludes: [],
            },
          });

          const output = captureOutput(() => Logging.Info("framework"));

          expect(output.stdout).to.equal("");
        });

        it("should keep core logs when includes lists core", () => {
          setupAntelopeProjectLogging({
            enabled: true,
            moduleTracking: {
              enabled: true,
              includes: ["kept-probe", "core"],
              excludes: [],
            },
          });

          const output = captureOutput(() => Logging.Info("framework"));

          expect(output.stdout).to.contain("framework");
          expect(output.stdout).to.contain("(core)");
        });
      };

    const checkShouldApplyIncludesAndExcludes: (this: Mocha.Suite) => void =
      function () {
        it("should apply includes and excludes together", () => {
          setupAntelopeProjectLogging({
            enabled: true,
            moduleTracking: {
              enabled: true,
              includes: ["kept-probe"],
              excludes: ["noisy-probe"],
            },
          });

          const kept = captureOutput(() =>
            RunWithResponsibleModule("kept-probe", () => Logging.Info("kept")),
          );
          const excluded = captureOutput(() =>
            RunWithResponsibleModule("noisy-probe", () =>
              Logging.Info("noisy"),
            ),
          );
          const unlisted = captureOutput(() =>
            RunWithResponsibleModule("other-probe", () =>
              Logging.Info("other"),
            ),
          );

          expect(kept.stdout).to.contain("kept");
          expect(excluded.stdout).to.equal("");
          expect(unlisted.stdout).to.equal("");
        });
      };

    registerModuleTracking = () => {
      describe("should prefix the responsible module", function () {
        checkShouldPrefixTheResponsibleModule.call(this);
      });

      describe("should apply includes and excludes together", function () {
        checkShouldApplyIncludesAndExcludes.call(this);
      });
    };
  }

  registerLoggingModule = () => {
    beforeEach(() => {
      setLogAudience("app");
    });

    afterEach(() => {
      sinon.restore();
      setupAntelopeProjectLogging({ enabled: false });
    });
    describe("levelMap", function () {
      registerLevelMap.call(this);
    });
    describe("terminal output", function () {
      registerTerminalOutput.call(this);
    });
    describe("channel filtering", function () {
      registerChannelFiltering.call(this);
    });
    describe("module tracking", function () {
      registerModuleTracking.call(this);
    });
  };

  describe("Logging Module", function () {
    registerLoggingModule.call(this);
  });
}

describe("Logging audience", () => {
  afterEach(() => {
    setupAntelopeProjectLogging({ enabled: false });
    setLogAudience("app");
  });

  it("writes every level on stderr for a CLI command", () => {
    setLogAudience("cli");
    setupAntelopeProjectLogging({ enabled: true });
    addChannelFilter("audience-probe", levelMap.trace);
    const probe = new Logging.Channel("audience-probe");

    const output = captureOutput(() => {
      probe.Trace("trace line");
      probe.Debug("debug line");
      probe.Info("info line");
      probe.Warn("warn line");
      probe.Error("error line");
    });

    expect(output.stdout).to.equal("");
    ["trace", "debug", "info", "warn", "error"].forEach((level) =>
      expect(output.stderr).to.contain(`${level} line`),
    );
  });

  it("writes the log lines of an application on stdout, errors on stderr", () => {
    setLogAudience("app");
    setupAntelopeProjectLogging({ enabled: true });

    const output = captureOutput(() => {
      Logging.Warn("warn line");
      Logging.Error("error line");
    });

    expect(output.stdout).to.contain("warn line");
    expect(output.stdout).to.not.contain("error line");
    expect(output.stderr).to.contain("error line");
  });
});
