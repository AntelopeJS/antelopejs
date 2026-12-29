import { expect } from "chai";
import sinon from "sinon";

import {
  commandsConfigGetCommand as cmdGet,
  commandsConfigResetCommand as cmdReset,
  commandsConfigSetCommand as cmdSet,
  commandsConfigShowCommand as cmdShow,
  commonModule as common,
} from "../../../../src/cli";
import {
  FAILURE_EXIT_CODE,
  getProcessUi,
  USAGE_EXIT_CODE,
} from "../../../../src/core/output";
import { useAsciiSymbols } from "../../../helpers/ascii-symbols";
import { collectStderr } from "../../../helpers/capture-output";
import { captureCliError } from "../../../helpers/cli-error";
import { CANCEL, fakePrompts } from "../../../helpers/fake-prompts";
import { createMemoryUi, type MemoryUi } from "../../../helpers/memory-ui";
import { rejectionOf } from "../fixtures";
import { UNSET_EXIT_CODE } from "../../../helpers/exit-code";

const CUSTOM_REPOSITORY = "https://example.com/interfaces.git";
const { levels } = getProcessUi().symbols;

function stubUserConfig(
  config: Partial<common.UserConfig> & Record<string, string>,
): void {
  const readUserConfig: sinon.SinonStub = sinon.stub(common, "readUserConfig");
  readUserConfig.callsFake(async () => ({ ...config }));
}

async function runShow(args: string[] = []): Promise<MemoryUi> {
  const memory = createMemoryUi();
  await cmdShow(memory.ui).parseAsync(["node", "test", ...args]);
  return memory;
}

async function runGet(args: string[]): Promise<MemoryUi> {
  const memory = createMemoryUi();
  await cmdGet(memory.ui).parseAsync(["node", "test", ...args]);
  return memory;
}

describe("config show behavior", () => {
  afterEach(() => {
    sinon.restore();
  });

  it("aligns every setting and marks a non-default value", async () => {
    stubUserConfig({ git: CUSTOM_REPOSITORY, token: "" });

    const { result, feedback } = await runShow();

    expect(result.text).to.equal(
      [`git    ${CUSTOM_REPOSITORY} (custom)`, "token  not set", ""].join("\n"),
    );
    expect(feedback.text).to.equal("");
  });

  it("shows the default repository without a marker", async () => {
    stubUserConfig({ git: common.DEFAULT_GIT_REPO });

    const { result } = await runShow();

    expect(result.text).to.equal(`git  ${common.DEFAULT_GIT_REPO}\n`);
  });

  it("does not mark a setting named like an Object.prototype member as custom", async () => {
    stubUserConfig({ git: common.DEFAULT_GIT_REPO, constructor: "mine" });

    const { result } = await runShow();

    expect(result.text).to.equal(
      [`git          ${common.DEFAULT_GIT_REPO}`, "constructor  mine", ""].join(
        "\n",
      ),
    );
  });

  it("prints the configuration as JSON with --json", async () => {
    stubUserConfig({ git: CUSTOM_REPOSITORY });

    const { result, feedback } = await runShow(["--json"]);

    expect(JSON.parse(result.text)).to.deep.equal({ git: CUSTOM_REPOSITORY });
    expect(feedback.text).to.equal("");
  });
});

describe("config get behavior", () => {
  afterEach(() => {
    sinon.restore();
  });

  it("prints only the value on stdout", async () => {
    stubUserConfig({ git: CUSTOM_REPOSITORY });

    const { result, feedback } = await runGet(["git"]);

    expect(result.text).to.equal(`${CUSTOM_REPOSITORY}\n`);
    expect(feedback.text).to.equal("");
  });

  it("prints the value as a JSON string with --json", async () => {
    stubUserConfig({ git: CUSTOM_REPOSITORY });

    const { result } = await runGet(["git", "--json"]);

    expect(JSON.parse(result.text)).to.equal(CUSTOM_REPOSITORY);
  });

  it("leaves stdout empty when the value is empty", async () => {
    stubUserConfig({ git: "" });

    const { result, feedback } = await runGet(["git"]);

    expect(result.text).to.equal("");
    expect(feedback.text).to.equal("ℹ git is not set\n");
  });

  it("rejects an invalid key before reading the configuration", async () => {
    const readStub = sinon.stub(common, "readUserConfig");

    const cliError = await captureCliError(() => runGet(["invalid"]));

    expect(cliError.problem).to.deep.equal({
      title: "Invalid configuration key 'invalid'",
      reason: "Valid keys: git",
    });
    expect(cliError.exitCode).to.equal(FAILURE_EXIT_CODE);
    expect(readStub.called).to.equal(false);
  });
});

describe("config set behavior", () => {
  afterEach(() => {
    sinon.restore();
    process.exitCode = UNSET_EXIT_CODE;
  });

  it("sets configuration value and warns on non-default git", async () => {
    stubUserConfig({ git: common.DEFAULT_GIT_REPO });
    const writeStub = sinon.stub(common, "writeUserConfig").resolves();
    const warnStub = sinon
      .stub(common, "displayNonDefaultGitWarning")
      .returns();
    const feedback = collectStderr();

    const cmd = cmdSet();
    await cmd.parseAsync(["node", "test", "git", "https://example.com"]);

    expect(warnStub.called).to.equal(true);
    expect(writeStub.calledOnce).to.equal(true);
    expect(feedback()).to.equal(
      `${levels.success} Set git to https://example.com\n  Previous value: ${common.DEFAULT_GIT_REPO}\n`,
    );
  });

  it("accepts every git repository address git can clone", async () => {
    const addresses = [
      "https://github.com/acme/interfaces.git",
      "ssh://git@github.com/acme/interfaces.git",
      "git@github.com:acme/interfaces.git",
      "file:///srv/git/interfaces.git",
      "/srv/git/interfaces",
    ];
    stubUserConfig({ git: common.DEFAULT_GIT_REPO });
    const writeStub = sinon.stub(common, "writeUserConfig").resolves();
    sinon.stub(common, "displayNonDefaultGitWarning").returns();
    collectStderr();

    for (const address of addresses) {
      await cmdSet().parseAsync(["node", "test", "git", address]);
    }

    expect(writeStub.args.map(([config]) => config.git)).to.deep.equal(
      addresses,
    );
  });

  it("rejects a value that is not a git repository with a usage error", async () => {
    const readStub = sinon.stub(common, "readUserConfig");

    const cliError = await captureCliError(() =>
      cmdSet().parseAsync(["node", "test", "git", "not-a-url"]),
    );

    expect(cliError.problem).to.deep.equal({
      title: "Invalid git repository URL 'not-a-url'",
      reason:
        "Expected an https or ssh URL, an scp-like address (git@host:org/repo.git) or an absolute path.",
      fixes: [
        "Pass a valid value, e.g. ajs config set git https://github.com/acme/interfaces.git",
      ],
      exitCode: USAGE_EXIT_CODE,
    });
    expect(cliError.exitCode).to.equal(USAGE_EXIT_CODE);
    expect(readStub.called).to.equal(false);
  });

  it("rejects an empty git repository URL with a usage error", async () => {
    const readStub = sinon.stub(common, "readUserConfig");

    const cliError = await captureCliError(() =>
      cmdSet().parseAsync(["node", "test", "git", ""]),
    );

    expect(cliError.problem).to.deep.equal({
      title: "Invalid git repository URL ''",
      reason:
        "Expected an https or ssh URL, an scp-like address (git@host:org/repo.git) or an absolute path.",
      fixes: [
        "Pass a valid value, e.g. ajs config set git https://github.com/acme/interfaces.git",
      ],
      exitCode: USAGE_EXIT_CODE,
    });
    expect(cliError.exitCode).to.equal(USAGE_EXIT_CODE);
    expect(readStub.called).to.equal(false);
  });

  it("shows not set as previous value when setting git from empty", async () => {
    stubUserConfig({ git: "" });
    const writeStub = sinon.stub(common, "writeUserConfig").resolves();
    sinon.stub(common, "displayNonDefaultGitWarning").returns();
    const feedback = collectStderr();

    await cmdSet().parseAsync(["node", "test", "git", CUSTOM_REPOSITORY]);

    expect(writeStub.calledOnce).to.equal(true);
    expect(feedback()).to.equal(
      `${levels.success} Set git to ${CUSTOM_REPOSITORY}\n  Previous value: not set\n`,
    );
  });

  it("says the value is already set without writing or warning", async () => {
    stubUserConfig({ git: CUSTOM_REPOSITORY });
    const writeStub = sinon.stub(common, "writeUserConfig").resolves();
    const warnStub = sinon.stub(common, "displayNonDefaultGitWarning");
    const feedback = collectStderr();

    await cmdSet().parseAsync(["node", "test", "git", CUSTOM_REPOSITORY]);

    expect(writeStub.called).to.equal(false);
    expect(warnStub.called).to.equal(false);
    expect(feedback()).to.equal(
      `${levels.info} git is already set to ${CUSTOM_REPOSITORY}\n`,
    );
  });

  it("rejects invalid key on set", async () => {
    const readStub = sinon.stub(common, "readUserConfig");

    const cliError = await captureCliError(() =>
      cmdSet().parseAsync(["node", "test", "invalid", "value"]),
    );

    expect(cliError.problem).to.deep.equal({
      title: "Invalid configuration key 'invalid'",
      reason: "Valid keys: git",
    });
    expect(cliError.exitCode).to.equal(FAILURE_EXIT_CODE);
    expect(readStub.called).to.equal(false);
  });
});

describe("config reset behavior", () => {
  afterEach(() => {
    sinon.restore();
    process.exitCode = UNSET_EXIT_CODE;
  });

  it("does nothing when reset has no changes", async () => {
    stubUserConfig({ ...common.getDefaultUserConfig() });
    const feedback = collectStderr();
    const writeStub = sinon.stub(common, "writeUserConfig").resolves();

    const cmd = cmdReset();
    await cmd.parseAsync(["node", "test", "--yes"]);

    expect(feedback()).to.equal(
      `${levels.info} Configuration is already at default values\n`,
    );
    expect(writeStub.called).to.equal(false);
  });

  it("resets configuration with --yes", async () => {
    stubUserConfig({ git: "https://example.com" });
    const writeStub = sinon.stub(common, "writeUserConfig").resolves();
    const feedback = collectStderr();

    const cmd = cmdReset();
    await cmd.parseAsync(["node", "test", "--yes"]);

    expect(writeStub.calledOnce).to.equal(true);
    expect(writeStub.firstCall.args[0]).to.deep.equal(
      common.getDefaultUserConfig(),
    );
    expect(feedback()).to.equal(
      [
        `${levels.success} Reset the configuration to its default values`,
        "",
        `git  https://example.com → ${common.DEFAULT_GIT_REPO}`,
        "",
      ].join("\n"),
    );
  });

  it("points from the current to the default value in ASCII", async () => {
    useAsciiSymbols();
    stubUserConfig({ git: "https://example.com" });
    sinon.stub(common, "writeUserConfig").resolves();
    const feedback = collectStderr();

    await cmdReset().parseAsync(["node", "test", "--yes"]);

    expect(feedback()).to.equal(
      [
        "v Reset the configuration to its default values",
        "",
        `git  https://example.com -> ${common.DEFAULT_GIT_REPO}`,
        "",
      ].join("\n"),
    );
  });

  it("shows not set for empty values in reset summary", async () => {
    stubUserConfig({ git: "" });
    const writeStub = sinon.stub(common, "writeUserConfig").resolves();
    const feedback = collectStderr();

    const cmd = cmdReset();
    await cmd.parseAsync(["node", "test", "--yes"]);

    expect(writeStub.calledOnce).to.equal(true);
    expect(feedback()).to.include(`git  not set → ${common.DEFAULT_GIT_REPO}`);
  });

  it("cancels reset when confirmation is declined", async () => {
    stubUserConfig({ git: "https://example.com" });
    const writeStub = sinon.stub(common, "writeUserConfig").resolves();
    const prompts = fakePrompts({ answers: [false] });
    const feedback = collectStderr();

    const cmd = cmdReset();
    await cmd.parseAsync(["node", "test"]);

    expect(writeStub.called).to.equal(false);
    expect(prompts.asked[0].kind).to.equal("confirm");
    expect(feedback()).to.equal(
      `${levels.skip} Reset cancelled: nothing changed\n`,
    );
  });

  it("asks for --yes instead of prompting without a terminal", async () => {
    stubUserConfig({ git: "https://example.com" });
    const writeStub = sinon.stub(common, "writeUserConfig").resolves();
    const prompts = fakePrompts({ isInteractive: false });

    const error = await captureCliError(() =>
      cmdReset().parseAsync(["node", "test"]),
    );

    expect(error.exitCode).to.equal(USAGE_EXIT_CODE);
    expect(error.problem.fixes).to.deep.equal([
      "Pass it as a flag: ajs config reset --yes",
    ]);
    expect(writeStub.called).to.equal(false);
    expect(prompts.asked).to.deep.equal([]);
  });

  it("stops without resetting when the confirmation is cancelled", async () => {
    stubUserConfig({ git: "https://example.com" });
    const writeStub = sinon.stub(common, "writeUserConfig").resolves();
    fakePrompts({ answers: [CANCEL] });

    const thrown = await rejectionOf(cmdReset().parseAsync(["node", "test"]));

    expect(thrown.name).to.equal("CancelledError");
    expect(writeStub.called).to.equal(false);
  });
});
