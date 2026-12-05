import { expect } from "chai";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";

import { CliError, describeFailure } from "../../../../../src/core/output";
import { rejectionOf, stubInterfaceCheck } from "../../fixtures";
import {
  check,
  DATA_API,
  declareRange,
  rangeBump,
  stubInstall,
  useUpdateProject,
} from "./modules-interface-bumps.fixtures";

function reachableRangeBump(project: string) {
  return rangeBump(project, true, {
    current: "0.1.1",
    target: "0.1.2",
    from: ">=0.1.1 <0.2.0",
  });
}

describe("project modules update behavior: --fix commands of a range bump", () => {
  const env = useUpdateProject();

  it("with --fix runs the npm relock after the update when the module has a lockfile", async () => {
    await declareRange(env.project, ">=0.1.1 <0.2.0");
    await writeFile(path.join(env.project, "package-lock.json"), "");
    const interfaceCheck = stubInterfaceCheck(
      check([reachableRangeBump(env.project)]),
    );
    interfaceCheck.onSecondCall().resolves(check([]));
    const execute = stubInstall(env.project, "0.1.2");

    await env.update("--fix");

    expect(execute.getCalls().map((call) => call.args[0])).to.deep.equal([
      `npm install ${DATA_API}@0.1.2`,
      "npm install --package-lock-only",
    ]);
  });

  it("keeps --project in the hint to run --fix again when a range bump is still unreached", async () => {
    await declareRange(env.project, ">=0.1.1 <0.2.0");
    stubInterfaceCheck(check([reachableRangeBump(env.project)]));
    stubInstall(env.project, "0.1.2");

    const failure = await rejectionOf(env.update("--fix"));

    assert.ok(failure instanceof CliError);
    const hint = describeFailure(failure, false).fixes?.find((fix) =>
      fix.includes("again"),
    );
    expect(hint).to.contain(`--fix --project`);
  });
});
