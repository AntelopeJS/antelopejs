import type { AntelopeConfig } from "@antelopejs/interface-core/config";
import fc from "fast-check";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";

import { writeConfig } from "../../../src/cli";
import { oxfmtAll } from "../../helpers/oxfmt";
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

const CONFIG_FILE = "antelope.config.ts";

/** Every config file as each write of `writes` in turn left it, in a folder that first held `start`. */
async function writtenConfigs(
  writes: readonly Partial<AntelopeConfig>[],
  start?: string,
): Promise<string[]> {
  const folder = makeTempDir("antelopejs-fixpoint-");
  try {
    const file = path.join(folder, CONFIG_FILE);
    if (start !== undefined) {
      writeFileSync(file, start);
    }
    const written: string[] = [];
    for (const config of writes) {
      await writeConfig(folder, config);
      written.push(readText(file));
    }
    return written;
  } finally {
    cleanupTempDir(folder);
  }
}

function assertFixpoints(written: string[]): void {
  assert.deepEqual(written, oxfmtAll(written, CONFIG_FILE));
}

/** `count` samples in one run of the property, whose configs then share one oxfmt process. */
function batchOf<Sample>(
  sample: fc.Arbitrary<Sample>,
  count: number,
): fc.Arbitrary<Sample[]> {
  return fc.array(sample, { minLength: count, maxLength: count });
}

describe("CLI writers emit what oxfmt keeps", () => {
  it("writeConfig output is an oxfmt fixpoint after one to three writes", async function () {
    this.timeout(0);
    const project = fc.array(moduleMap, { minLength: 1, maxLength: 3 });
    await fc.assert(
      fc.asyncProperty(batchOf(project, 20), async (projects) => {
        const written: string[] = [];
        for (const maps of projects) {
          written.push(
            ...(await writtenConfigs(
              maps.map((modules) => ({ name: "shop", modules })),
            )),
          );
        }
        assertFixpoints(written);
      }),
      { numRuns: 1 },
    );
  });

  it("writes and removals on a hand-written config end on an oxfmt fixpoint", async function () {
    this.timeout(0);
    const project = fc.record({
      start: handWrittenConfig,
      maps: fc.array(shortModuleMap, { minLength: 1, maxLength: 3 }),
    });
    await fc.assert(
      fc.asyncProperty(batchOf(project, 40), async (projects) => {
        const written: string[] = [];
        for (const { start, maps } of projects) {
          written.push(
            ...(await writtenConfigs(
              maps.map((modules) => ({ name: "shop", modules })),
              start,
            )),
          );
        }
        assertFixpoints(written);
      }),
      { numRuns: 1 },
    );
  });

  it("an inline modules map emptied to {} is an oxfmt fixpoint", async () => {
    assertFixpoints(
      await writtenConfigs(
        [{ name: "shop", modules: {} }],
        'export default {\n  name: "shop",\n  modules: { api: "^1.0.0" },\n};\n',
      ),
    );
  });
});
