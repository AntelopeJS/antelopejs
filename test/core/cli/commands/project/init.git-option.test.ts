import { expect } from "chai";
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import sinon from "sinon";

import { commandsProjectInitCommand as cmdInit } from "../../../../../src/cli";
import { cliUiModule as cliUi } from "../../../../../src/core/output";
import {
  buildRegistry,
  TEMPLATE_NAME,
  UNREACHABLE_REGISTRY,
  useInitSandbox,
} from "../../../../helpers/template-registry";

describe("project init interface repository", function () {
  this.timeout(60_000);

  const sandbox = useInitSandbox("antelopejs-init-git-");
  let registry: string;

  function initArguments(...extra: string[]): string[] {
    return [
      "node",
      "test",
      sandbox.projectDir,
      "--template",
      TEMPLATE_NAME,
      "--no-git-init",
      "--yes",
      ...extra,
    ];
  }

  function expectProjectCreated(): void {
    expect(
      existsSync(path.join(sandbox.projectDir, "antelope.config.ts")),
    ).to.equal(true);
  }

  beforeEach(() => {
    registry = buildRegistry(sandbox.root);
    sinon.stub(cliUi, "info");
    sinon.stub(cliUi, "warning");
  });

  it("reads the templates of the repository given with --git", async () => {
    await cmdInit().parseAsync(
      initArguments("--git", pathToFileURL(registry).href),
    );

    expectProjectCreated();
  });

  it("reads the templates of the repository in ANTELOPEJS_GIT", async () => {
    process.env.ANTELOPEJS_GIT = pathToFileURL(registry).href;

    await cmdInit().parseAsync(initArguments());

    expectProjectCreated();
  });

  it("prefers --git over ANTELOPEJS_GIT", async () => {
    process.env.ANTELOPEJS_GIT = UNREACHABLE_REGISTRY;

    await cmdInit().parseAsync(initArguments("--git", registry));

    expectProjectCreated();
  });
});
