import type { AntelopeConfig } from "@antelopejs/interface-core/config";
import { expect } from "chai";
import { writeFileSync } from "node:fs";
import path from "node:path";

import { readConfig, writeConfig } from "../../../src/cli";
import { CliError } from "../../../src/core/output";
import { cleanupTempDir, makeTempDir, readText } from "../../helpers/temp";
import { expectInstanceOf, rejectionOf } from "./fixtures";

function useConfigFile() {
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

  return { writeChange, refusedChange };
}

describe("writeConfig on the shapes an antelope.config.ts takes", () => {
  const { writeChange, refusedChange } = useConfigFile();

  const renameToMail = (config: AntelopeConfig) => {
    config.name = "mail";
  };

  const editedSources = {
    "a constant exported by name":
      'const config = { name: "shop", config: 1 };\nexport default config;\n',
    "a constant holding defineConfig under an alias":
      'import { defineConfig as define } from "@antelopejs/interface-core/config";\nconst config = define({ name: "shop" });\nexport default config;\n',
  };
  for (const [name, source] of Object.entries(editedSources)) {
    it(`edits ${name}`, async () => {
      expect(await writeChange(source, renameToMail)).to.equal(
        source.replace('"shop"', '"mail"'),
      );
    });
  }

  const refusedSources = {
    "a constant the file changes after declaring it":
      'const config = { name: "shop" };\nconfig.name = "shop";\nexport default config;\n',
    "a CommonJS export": 'module.exports = { name: "shop" };\n',
  };
  for (const [name, source] of Object.entries(refusedSources)) {
    it(`says which exports it edits when it refuses ${name}`, async () => {
      const { problem } = await refusedChange(source, renameToMail);

      expect(problem.title).to.not.include("function");
      expect(problem.reason).to.include("export default");
    });
  }

  const repeatedKeys = {
    "declared twice":
      'export default { name: "shop", modules: { api: "1.0.0", api: "1.1.0" } };\n',
    "a computed key may set again":
      'const API = "api";\nexport default { name: "shop", modules: { api: "1.0.0", [API]: "1.1.0" } };\n',
  };
  for (const [name, source] of Object.entries(repeatedKeys)) {
    it(`refuses to remove a module ${name}`, async () => {
      const { problem } = await refusedChange(source, (config) => {
        delete config.modules?.api;
      });

      expect(problem.title).to.equal(
        "Cannot update modules.api in antelope.config.ts",
      );
      expect(problem.reason).to.include("computed");
    });
  }
});

describe("writeConfig on a value the same object sets again", () => {
  const { refusedChange } = useConfigFile();

  it("refuses to change a value before a computed key that may set it", async () => {
    const { problem } = await refusedChange(
      'export default { name: "old", [["na", "me"].join("")]: "shop" };\n',
      (config) => {
        config.name = "mail";
      },
    );

    expect(problem.reason).to.include("computed");
  });
});

describe("writeConfig on the comments around what it changes", () => {
  const { writeChange, refusedChange } = useConfigFile();

  it("keeps the comment of the module after an inline one it removes", async () => {
    const source =
      'export default { name: "shop", modules: { api: "1.0.0", /* the web */ web: "1.0.0" } };\n';

    const written = await writeChange(source, (config) => {
      delete config.modules?.api;
    });

    expect(written).to.equal(source.replace('api: "1.0.0", ', ""));
  });

  it("keeps a header a blank line separates from the module it removes", async () => {
    const source = `export default {
  name: "shop",
  modules: {
    // ---- first-party modules, reviewed by team A ----

    // the api
    // on port 80
    api: "1.0.0",
    web: "1.0.0",
  },
};
`;

    const written = await writeChange(source, (config) => {
      delete config.modules?.api;
    });

    expect(written).to.equal(
      source.replace(
        '    // the api\n    // on port 80\n    api: "1.0.0",\n',
        "",
      ),
    );
  });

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
