import type {
  ModuleSourceLocal,
  ModuleSourcePackage,
} from "@antelopejs/interface-core/config";
import { expect } from "chai";
import assert from "node:assert/strict";
import sinon from "sinon";

import type { ExpandedModuleConfig } from "../../src/core/config";
import {
  bumpVersionSpec,
  checkOutdatedModules,
  fetchDistTags,
  fetchLatestVersion,
  isUpToDate,
  toFloatingSpec,
  validateVersionSpec,
} from "../../src/core/modules";
import {
  CliError,
  cliUiModule as cliUi,
  commandModule as command,
} from "../../src/core/output";
import { useAsciiSymbols } from "../helpers/ascii-symbols";

function moduleConfig(
  source: ExpandedModuleConfig["source"],
): ExpandedModuleConfig {
  return { source, config: {}, importOverrides: [], disabledExports: [] };
}

function packageConfig(pkg: string, version: string): ExpandedModuleConfig {
  const source: ModuleSourcePackage = {
    type: "package",
    package: pkg,
    version,
  };
  return moduleConfig(source);
}

describe("fetchLatestVersion", () => {
  afterEach(() => {
    sinon.restore();
  });

  it("returns parsed version when npm view succeeds", async () => {
    sinon.stub(command, "ExecuteFile").resolves({
      code: 0,
      stdout: "1.2.3\n",
      stderr: "",
    });

    const result = await fetchLatestVersion("some-package");

    expect(result).to.equal("1.2.3");
  });
});

describe("checkOutdatedModules: outdated filtering", () => {
  beforeEach(() => {
    sinon.stub(cliUi, "info");
  });

  afterEach(() => {
    sinon.restore();
  });

  it("returns outdated modules only", async () => {
    const execStub = sinon.stub(command, "ExecuteFile");
    execStub.callsFake(async (_executable: string, args: string[]) => {
      if (args.includes("@scope/real-pkg-a"))
        return { code: 0, stdout: "2.0.0\n", stderr: "" };
      if (args.includes("@scope/real-pkg-b"))
        return { code: 0, stdout: "1.0.0\n", stderr: "" };
      return { code: 1, stdout: "", stderr: "not found" };
    });

    const localSource: ModuleSourceLocal = {
      type: "local",
      path: "/some/path",
    };
    const modules = {
      "config-key-a": packageConfig("@scope/real-pkg-a", "1.0.0"),
      "config-key-b": packageConfig("@scope/real-pkg-b", "1.0.0"),
      "mod-c": moduleConfig(localSource),
    } satisfies Record<string, ExpandedModuleConfig>;

    const { outdated: result } = await checkOutdatedModules(modules);

    expect(result).to.have.lengthOf(1);
    expect(result[0]).to.deep.equal({
      name: "config-key-a",
      current: "1.0.0",
      latest: "2.0.0",
    });
  });

  it("does not flag modules whose range already covers the latest version", async () => {
    sinon.stub(command, "ExecuteFile").resolves({
      code: 0,
      stdout: "1.2.0\n",
      stderr: "",
    });

    const modules = {
      "mod-a": packageConfig("mod-a", "^1.0.0"),
    } satisfies Record<string, ExpandedModuleConfig>;

    const { outdated: result } = await checkOutdatedModules(modules);

    expect(result).to.deep.equal([]);
  });

  it("flags modules whose range does not cover the latest version", async () => {
    sinon.stub(command, "ExecuteFile").resolves({
      code: 0,
      stdout: "2.0.0\n",
      stderr: "",
    });

    const modules = {
      "mod-a": packageConfig("mod-a", "^1.0.0"),
    } satisfies Record<string, ExpandedModuleConfig>;

    const { outdated: result } = await checkOutdatedModules(modules);

    expect(result).to.deep.equal([
      { name: "mod-a", current: "^1.0.0", latest: "2.0.0" },
    ]);
  });
});

describe("checkOutdatedModules: up-to-date and probe failures", () => {
  beforeEach(() => {
    sinon.stub(cliUi, "info");
  });

  afterEach(() => {
    sinon.restore();
  });

  it("returns empty array when all modules are up to date", async () => {
    sinon.stub(command, "ExecuteFile").resolves({
      code: 0,
      stdout: "1.0.0\n",
      stderr: "",
    });

    const modules = {
      "mod-a": packageConfig("mod-a", "1.0.0"),
    } satisfies Record<string, ExpandedModuleConfig>;

    const { outdated: result } = await checkOutdatedModules(modules);

    expect(result).to.deep.equal([]);
  });

  it("warns and skips packages whose version probe fails", async () => {
    const execStub = sinon.stub(command, "ExecuteFile");
    execStub.callsFake(async (_executable: string, args: string[]) => {
      if (args.includes("mod-a")) throw new Error("network error");
      return { code: 0, stdout: "1.0.0\n", stderr: "" };
    });
    const warnStub = sinon.stub(cliUi, "warning");

    const modules = {
      "mod-a": packageConfig("mod-a", "1.0.0"),
      "mod-b": packageConfig("mod-b", "1.0.0"),
    } satisfies Record<string, ExpandedModuleConfig>;

    const { outdated: result } = await checkOutdatedModules(modules);

    expect(result).to.deep.equal([]);
    expect(warnStub.calledOnce).to.equal(true);
    const warned = String(warnStub.firstCall.args[0]);
    expect(warned).to.include("mod-a");
    expect(warned).to.include("network error");
  });

  it("cuts a long probe failure with the ASCII ellipsis", async () => {
    useAsciiSymbols();
    sinon.stub(command, "ExecuteFile").rejects(new Error("x".repeat(300)));
    const warnStub = sinon.stub(cliUi, "warning");

    await checkOutdatedModules({
      "mod-a": packageConfig("mod-a", "1.0.0"),
    });

    expect(String(warnStub.firstCall.args[0])).to.equal(
      `Could not check latest version of mod-a: ${"x".repeat(197)}...`,
    );
  });
});

describe("checkOutdatedModules: slow-check warning", () => {
  beforeEach(() => {
    sinon.stub(cliUi, "info");
  });

  afterEach(() => {
    sinon.restore();
  });

  it("emits the slow-check warning when probes exceed the threshold", async () => {
    const clock = sinon.useFakeTimers();
    let resolveExec: (value: {
      code: number;
      stdout: string;
      stderr: string;
    }) => void = () => {};
    sinon.stub(command, "ExecuteFile").returns(
      new Promise((resolve) => {
        resolveExec = resolve;
      }),
    );
    const warnStub = sinon.stub(cliUi, "warning");

    const modules = {
      "mod-a": packageConfig("mod-a", "1.0.0"),
    } satisfies Record<string, ExpandedModuleConfig>;

    const pending = checkOutdatedModules(modules);

    await clock.tickAsync(14_999);
    expect(warnStub.called).to.equal(false);

    await clock.tickAsync(2);
    expect(warnStub.calledOnce).to.equal(true);
    expect(String(warnStub.firstCall.args[0])).to.include(
      "longer than expected",
    );

    resolveExec({ code: 0, stdout: "1.0.0\n", stderr: "" });
    await clock.runAllAsync();
    await pending;

    expect(warnStub.calledOnce).to.equal(true);
  });

  it("does not emit the slow-check warning when probes finish quickly", async () => {
    const clock = sinon.useFakeTimers();
    sinon.stub(command, "ExecuteFile").resolves({
      code: 0,
      stdout: "1.0.0\n",
      stderr: "",
    });
    const warnStub = sinon.stub(cliUi, "warning");

    const modules = {
      "mod-a": packageConfig("mod-a", "1.0.0"),
    } satisfies Record<string, ExpandedModuleConfig>;

    const pending = checkOutdatedModules(modules);
    await clock.runAllAsync();
    await pending;

    expect(warnStub.called).to.equal(false);
  });
});

describe("isUpToDate", () => {
  it("compares exact versions and ranges against the latest version", () => {
    expect(isUpToDate("1.0.0", "1.0.0")).to.equal(true);
    expect(isUpToDate("1.0.0", "1.1.0")).to.equal(false);
    expect(isUpToDate("^1.0.0", "1.5.0")).to.equal(true);
    expect(isUpToDate("^1.0.0", "2.0.0")).to.equal(false);
  });

  it("moves short caret and tilde ranges past their bound", () => {
    expect(isUpToDate("^1", "3.0.0")).to.equal(false);
    expect(isUpToDate("~1.2", "1.3.0")).to.equal(false);
    expect(isUpToDate("=1.0.0", "3.0.0")).to.equal(false);
  });

  it("keeps a range whose bound the configuration sets", () => {
    expect(isUpToDate(">=0.20.2 <0.21.0", "0.22.0")).to.equal(true);
    expect(isUpToDate("1.x", "2.0.0")).to.equal(true);
  });

  it("keeps a version above the latest one, such as a prerelease of the next major", () => {
    expect(isUpToDate("2.0.0-beta.1", "1.9.0")).to.equal(true);
    expect(isUpToDate("^2.0.0-beta.1", "1.9.0")).to.equal(true);
    expect(isUpToDate("2.0.0-beta.1", "2.0.0")).to.equal(false);
  });

  it("treats dist-tags as always up to date since the loader floats them", () => {
    expect(isUpToDate("latest", "1.0.0")).to.equal(true);
    expect(isUpToDate("next", "2.0.0")).to.equal(true);
  });
});

describe("bumpVersionSpec", () => {
  it("preserves range prefixes when bumping", () => {
    expect(bumpVersionSpec("^1.0.0", "2.0.0")).to.equal("^2.0.0");
    expect(bumpVersionSpec("~1.0.0", "1.2.0")).to.equal("~1.2.0");
    expect(bumpVersionSpec("1.0.0", "2.0.0")).to.equal("2.0.0");
  });
});

describe("toFloatingSpec", () => {
  it("prefixes the version with a caret", () => {
    expect(toFloatingSpec("1.2.3")).to.equal("^1.2.3");
  });
});

describe("fetchDistTags", () => {
  afterEach(() => {
    sinon.restore();
  });

  it("parses dist-tags JSON output", async () => {
    sinon.stub(command, "ExecuteFile").resolves({
      code: 0,
      stdout: '{"latest":"1.0.0","next":"2.0.0-rc.1"}',
      stderr: "",
    });

    const tags = await fetchDistTags("some-package");

    expect(tags).to.deep.equal({ latest: "1.0.0", next: "2.0.0-rc.1" });
  });

  it("throws when npm view exits with a non-zero code", async () => {
    sinon.stub(command, "ExecuteFile").resolves({
      code: 1,
      stdout: "",
      stderr: "not found",
    });

    try {
      await fetchDistTags("some-package");
      expect.fail("expected fetchDistTags to throw");
    } catch (err) {
      assert.ok(err instanceof command.ExecError);
      expect(err.command).to.equal(
        `${process.platform === "win32" ? "npm.cmd" : "npm"} view some-package dist-tags --json`,
      );
      expect(err.stderr).to.equal("not found");
    }
  });
});

describe("validateVersionSpec", () => {
  afterEach(() => {
    sinon.restore();
  });

  it("accepts a valid semver range without registry lookup", async () => {
    const execStub = sinon.stub(command, "ExecuteFile");

    await validateVersionSpec("some-package", "^1.2.0");

    expect(execStub.called).to.equal(false);
  });

  it("accepts an existing dist-tag", async () => {
    const execStub = sinon.stub(command, "ExecuteFile").resolves({
      code: 0,
      stdout: '{"latest":"1.0.0","beta":"2.0.0-beta.1"}',
      stderr: "",
    });

    expect(await validateVersionSpec("some-package", "beta")).to.equal(
      undefined,
    );
    expect(execStub.calledOnce).to.equal(true);
  });

  it("rejects an inherited property name as a dist-tag", async () => {
    sinon.stub(command, "ExecuteFile").resolves({
      code: 0,
      stdout: '{"latest":"1.0.0"}',
      stderr: "",
    });

    let thrown: unknown;
    try {
      await validateVersionSpec("some-package", "constructor");
    } catch (err) {
      thrown = err;
    }
    expect(thrown).to.be.instanceOf(CliError);
  });

  it("rejects a spec that is neither range nor dist-tag", async () => {
    sinon.stub(command, "ExecuteFile").resolves({
      code: 0,
      stdout: '{"latest":"1.0.0"}',
      stderr: "",
    });

    try {
      await validateVersionSpec("some-package", "lastest");
      expect.fail("expected validateVersionSpec to throw");
    } catch (err) {
      expect(err).to.be.instanceOf(CliError);
      expect(String(err)).to.include(
        "neither a valid semver range nor a dist-tag",
      );
    }
  });
});
