import { expect } from "chai";
import sinon from "sinon";

import { handlers } from "../../../../../src/cli";
import { defined } from "../../../../helpers/defined";
import { UNSET_EXIT_CODE } from "../../../../helpers/exit-code";
describe("project modules behavior: git-handler", () => {
  afterEach(() => {
    sinon.restore();
    process.exitCode = UNSET_EXIT_CODE;
  });

  it("accepts a git URL and names the module after its repository", async () => {
    const handler = defined(handlers.get("git"));
    const [name, config] = await handler("https://example.com/repo.git", {
      mode: "git",
      project: "/tmp/project",
    });
    expect(name).to.equal("repo");
    expect(config).to.have.nested.property(
      "source.remote",
      "https://example.com/repo.git",
    );
  });
});
