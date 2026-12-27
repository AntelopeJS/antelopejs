import { expect } from "chai";
import path from "node:path";
import sinon from "sinon";

import {
  commandsModuleInitActionModule as moduleInitModule,
  commandsProjectInitCommand as cmdInit,
} from "../../../../../src/cli";
import { USAGE_EXIT_CODE } from "../../../../../src/core/output";
import { collectStderr } from "../../../../helpers/capture-output";
import { captureCliError } from "../../../../helpers/cli-error";
import { UNSET_EXIT_CODE } from "../../../../helpers/exit-code";
import { fakePrompts } from "../../../../helpers/fake-prompts";
import {
  cleanupTempDir,
  listDirectory,
  makeTempDir,
} from "../../../../helpers/temp";

describe("project init with an empty --name", () => {
  let root: string;

  beforeEach(() => {
    root = makeTempDir("ajs-init-name-");
    collectStderr();
  });

  afterEach(() => {
    sinon.restore();
    cleanupTempDir(root);
    process.exitCode = UNSET_EXIT_CODE;
  });

  it("refuses it before asking or writing anything", async () => {
    const moduleInit = sinon
      .stub(moduleInitModule, "moduleInitCommand")
      .resolves();
    const prompts = fakePrompts({ answers: [false] });

    const cliError = await captureCliError(() =>
      cmdInit().parseAsync([
        "node",
        "test",
        path.join(root, "my-project"),
        "--name",
        "",
      ]),
    );

    expect(cliError.exitCode).to.equal(USAGE_EXIT_CODE);
    expect(cliError.problem.title).to.equal("--name needs a value");
    expect(prompts.asked).to.deep.equal([]);
    expect(moduleInit.called).to.equal(false);
    expect(listDirectory(root)).to.deep.equal([]);
  });
});
