import type { AntelopeConfig } from "@antelopejs/interface-core/config";
import { expect } from "chai";
import { writeFileSync } from "node:fs";
import path from "node:path";

import { readConfig, writeConfig } from "../../../src/cli";
import { CliError } from "../../../src/core/output";
import { cleanupTempDir, makeTempDir, readText } from "../../helpers/temp";
import { expectInstanceOf, rejectionOf } from "./fixtures";

describe("writeConfig on the shapes an antelope.config.ts takes", () => {
  let folder: string;

  beforeEach(() => {
    folder = makeTempDir("antelopejs-config-write-");
  });

  afterEach(() => {
    cleanupTempDir(folder);
  });

  async function writeChange(
    source: string,
    change: (config: AntelopeConfig) => void,
  ): Promise<string> {
    const configPath = path.join(folder, "antelope.config.ts");
    writeFileSync(configPath, source);
    const config = await readConfig(folder);
    if (!config) {
      throw new Error("config not found");
    }
    change(config);
    await writeConfig(folder, config);
    return readText(configPath);
  }

  async function refusedChange(
    source: string,
    change: (config: AntelopeConfig) => void,
  ): Promise<CliError> {
    const failure = await rejectionOf(writeChange(source, change));
    expect(readText(path.join(folder, "antelope.config.ts"))).to.equal(source);
    expectInstanceOf(failure, CliError);
    return failure;
  }

  it("refuses to rewrite a list that holds comments", async () => {
    const { problem } = await refusedChange(
      `export default {
  name: "shop",
  logging: {
    moduleTracking: {
      includes: [
        "https://api", // payments go through here
        "web",
      ],
    },
  },
};
`,
      (config) => config.logging?.moduleTracking?.includes?.push("mail"),
    );

    expect(problem.title).to.equal(
      "Cannot update logging.moduleTracking.includes in antelope.config.ts",
    );
    expect(problem.reason).to.include("comments");
  });
});
