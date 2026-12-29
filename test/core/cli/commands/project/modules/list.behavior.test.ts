import { expect } from "chai";
import { writeFileSync } from "node:fs";
import path from "node:path";
import sinon from "sinon";

import {
  commandsProjectModulesListCommand as cmdList,
  commonModule as common,
} from "../../../../../../src/cli";
import { ConfigLoader } from "../../../../../../src/core/config";
import {
  createMemoryUi,
  type MemoryUi,
} from "../../../../../helpers/memory-ui";
import { cleanupTempDir, makeTempDir } from "../../../../../helpers/temp";
import { loadedConfig, rejectionOf } from "../../../fixtures";
import { UNSET_EXIT_CODE } from "../../../../../helpers/exit-code";

const PROJECT_ARGS = ["node", "test", "--project", "/tmp/project"];

const MIXED_MODULES = {
  "@scope/pkg": {
    source: { type: "package", package: "@scope/pkg", version: "1.2.3" },
  },
  aliased: {
    source: { type: "package", package: "@scope/other", version: "^2.0.0" },
  },
  gitModule: {
    source: {
      type: "git",
      remote: "https://github.com/org/repo.git",
      branch: "main",
      commit: "abcdef1234567890",
    },
  },
  bareGit: {
    source: { type: "git", remote: "https://github.com/org/bare.git" },
  },
  localModule: { source: { type: "local", path: "modules/local" } },
  folderModule: { source: { type: "local-folder", path: "modules" } },
};

type ModuleListFixture =
  | (typeof MIXED_MODULES)[keyof typeof MIXED_MODULES]
  | { source: { type: string; remote: string; branch?: string } };

function stubProject(
  modules: Record<string, ModuleListFixture>,
): sinon.SinonStub {
  sinon.stub(common, "readConfig").resolves({
    name: "test-project",
    environments: { staging: {} },
  });
  const config = loadedConfig();
  sinon.stub(config, "modules").value(modules);
  return sinon.stub(ConfigLoader.prototype, "load").resolves(config);
}

async function runList(
  args: string[],
  options: { isTerminal?: boolean } = {},
): Promise<MemoryUi> {
  const memory = createMemoryUi(options);
  await cmdList(memory.ui).parseAsync([...PROJECT_ARGS, ...args]);
  return memory;
}

describe("project modules list behavior", () => {
  afterEach(() => {
    sinon.restore();
    process.exitCode = UNSET_EXIT_CODE;
  });

  it("leaves stdout empty and suggests a command when no module is configured", async () => {
    const loadStub = stubProject({});

    const { result, feedback } = await runList([]);

    expect(loadStub.firstCall.args[1]).to.equal("default");
    expect(result.text).to.equal("");
    expect(feedback.text).to.equal(
      [
        "ℹ No modules in test-project (default)",
        `→ Add one with ajs project modules add <name> --project ${path.resolve("/tmp/project")}`,
        "",
      ].join("\n"),
    );
  });

  it("writes one tab-separated row per module when piped", async () => {
    stubProject(MIXED_MODULES);

    const { result, feedback } = await runList(["--env", "staging"]);

    expect(result.text.split("\n")).to.deep.equal([
      "@scope/pkg\tnpm\t1.2.3",
      "aliased\tnpm\t@scope/other@^2.0.0",
      "gitModule\tgit\thttps://github.com/org/repo.git branch main commit abcdef12",
      "bareGit\tgit\thttps://github.com/org/bare.git",
      "localModule\tlocal\tmodules/local",
      "folderModule\tfolder\tmodules",
      "",
    ]);
    expect(feedback.text).to.equal("ℹ 6 modules in test-project (staging)\n");
  });

  it("hides the credentials of a git remote", async () => {
    const remote = "https://bot:hunter2@git.example.com/org/repo.git";
    stubProject({
      billing: { source: { type: "git", remote, branch: "main" } },
    });

    const { result } = await runList([]);

    expect(result.text.split("\n")).to.deep.equal([
      "billing\tgit\thttps://***@git.example.com/org/repo.git branch main",
      "",
    ]);
  });

  it("aligns the modules under a header on a terminal", async () => {
    stubProject({ billing: MIXED_MODULES.localModule });

    const { result, feedback } = await runList([], { isTerminal: true });

    expect(result.text.split("\n")).to.deep.equal([
      "NAME     SOURCE  REFERENCE",
      "billing  local   modules/local",
      "",
    ]);
    expect(feedback.text).to.equal("ℹ 1 module in test-project (default)\n");
  });

  it("prints the configured modules as JSON with --json", async () => {
    stubProject({ billing: MIXED_MODULES.localModule });

    const { result, feedback } = await runList(["--json"]);

    expect(JSON.parse(result.text)).to.deep.equal([
      { name: "billing", source: { type: "local", path: "modules/local" } },
    ]);
    expect(feedback.text).to.equal("");
  });

  it("prints an empty JSON array when no module is configured", async () => {
    stubProject({});

    const { result, feedback } = await runList(["--json"]);

    expect(JSON.parse(result.text)).to.deep.equal([]);
    expect(feedback.text).to.equal("");
  });

  for (const [label, source] of [
    ["a package without version", { type: "package", package: "@scope/pkg" }],
    ["a prototype-named type", { type: "constructor", path: "modules/a" }],
    ["a git source without remote", { type: "git" }],
  ] as const) {
    it(`rejects ${label} through ConfigLoader before listing`, async () => {
      const projectDir = makeTempDir("ajs-list-invalid-");
      try {
        writeFileSync(
          path.join(projectDir, "antelope.config.ts"),
          `export default ${JSON.stringify({ name: "bad", modules: { broken: { source } } })};\n`,
        );
        const memory = createMemoryUi();

        const error = await rejectionOf(
          cmdList(memory.ui).parseAsync([
            "node",
            "test",
            "--project",
            projectDir,
          ]),
        );

        expect(error).to.be.instanceOf(Error);
        expect(memory.result.text).to.equal("");
      } finally {
        cleanupTempDir(projectDir);
      }
    });
  }
});
