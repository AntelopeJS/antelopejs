import type { AntelopeConfig } from "@antelopejs/interface-core/config";
import fc from "fast-check";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";

import { writeConfig } from "../../../src/cli";
import { oxfmt } from "../../helpers/oxfmt";
import { cleanupTempDir, makeTempDir, readText } from "../../helpers/temp";

const moduleEntry = fc.oneof(
  fc.constant("^1.0.0"),
  fc.record({
    source: fc.record({
      type: fc.constant("package" as const),
      package: fc.constantFrom("api", "web", "@scope/storage"),
      version: fc.constantFrom("1.0.0", "^2.1.0"),
    }),
  }),
  fc.record({
    source: fc.record({
      type: fc.constant("local" as const),
      path: fc.constantFrom("./web", "../api"),
    }),
    config: fc.record(
      { port: fc.nat(9999), tags: fc.array(fc.constantFrom("a", "b")) },
      { requiredKeys: [] },
    ),
  }),
);

const moduleMap = fc.dictionary(
  fc.constantFrom("api", "web", "storage", "my-module"),
  moduleEntry,
  { maxKeys: 3 },
);

const shortModuleMap = fc.dictionary(
  fc.constantFrom("api", "web", "storage", "café", "模块", "my-module"),
  fc.constant("^1.0.0"),
  { maxKeys: 3 },
);

const handWrittenConfig = fc.constantFrom(
  'export default {\n  name: "shop",\n  modules: { api: "^1.0.0" },\n};\n',
  'export default {\n  name: "shop",\n  modules: { api: "^1.0.0", web: "^1.0.0" },\n};\n',
  'export default {\n  name: "shop",\n  modules: {\n    api: "^1.0.0",\n    web: "^1.0.0",\n  },\n};\n',
  'export default {\n  name: "shop",\n  modules: {\n    api: "^1.0.0",\n  },\n};\n',
  'export default {\n  name: "shop",\n  modules: {},\n};\n',
);

describe("CLI writers emit what oxfmt keeps", () => {
  it("writeConfig output is an oxfmt fixpoint after one to three writes", async function () {
    this.timeout(0);
    await fc.assert(
      fc.asyncProperty(
        fc.array(moduleMap, { minLength: 1, maxLength: 3 }),
        async (maps) => {
          const folder = makeTempDir("antelopejs-fixpoint-");
          try {
            for (const modules of maps) {
              const config: Partial<AntelopeConfig> = { name: "shop", modules };
              await writeConfig(folder, config);
              const file = path.join(folder, "antelope.config.ts");
              const written = readText(file);
              assert.equal(written, oxfmt(written, file));
            }
          } finally {
            cleanupTempDir(folder);
          }
        },
      ),
      { numRuns: 20 },
    );
  });

  it("writes and removals on a hand-written config end on an oxfmt fixpoint", async function () {
    this.timeout(0);
    await fc.assert(
      fc.asyncProperty(
        handWrittenConfig,
        fc.array(shortModuleMap, { minLength: 1, maxLength: 3 }),
        async (start, maps) => {
          const folder = makeTempDir("antelopejs-fixpoint-");
          try {
            const file = path.join(folder, "antelope.config.ts");
            writeFileSync(file, start);
            for (const modules of maps) {
              await writeConfig(folder, { name: "shop", modules });
              const written = readText(file);
              assert.equal(written, oxfmt(written, file));
            }
          } finally {
            cleanupTempDir(folder);
          }
        },
      ),
      { numRuns: 40 },
    );
  });

  it("an inline modules map emptied to {} is an oxfmt fixpoint", async () => {
    const folder = makeTempDir("antelopejs-fixpoint-");
    try {
      const file = path.join(folder, "antelope.config.ts");
      writeFileSync(
        file,
        'export default {\n  name: "shop",\n  modules: { api: "^1.0.0" },\n};\n',
      );
      await writeConfig(folder, { name: "shop", modules: {} });
      const written = readText(file);
      assert.equal(written, oxfmt(written, file));
    } finally {
      cleanupTempDir(folder);
    }
  });
});
