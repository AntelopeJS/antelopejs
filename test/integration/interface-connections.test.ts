import { expect } from "chai";
import assert from "node:assert/strict";
import fs from "node:fs/promises";

import launch, { type ModuleManager } from "../../src";
import {
  CORE_INTERFACE_NAME,
  createProject,
} from "../helpers/interface-project";

const RESULTS_KEY = "__antelopeInterfaceConnectionsResults";
const SOLO = "@instances/interface-solo";

interface ProviderConnection {
  provider?: string;
  selected: boolean;
  answer?: string;
  path?: string;
}

type Results = Record<string, ProviderConnection[]>;

interface TestGlobals {
  [RESULTS_KEY]?: Results;
}
const testGlobals: typeof globalThis & TestGlobals = globalThis;

function connectionsOf(moduleId: string): ProviderConnection[] {
  const results = testGlobals[RESULTS_KEY];
  const connections =
    results && Object.hasOwn(results, moduleId) ? results[moduleId] : undefined;
  assert.ok(connections);
  return connections;
}

describe("interface connections", () => {
  let manager: ModuleManager | undefined;
  let projectFolder = "";

  beforeEach(() => {
    testGlobals[RESULTS_KEY] = {};
  });

  afterEach(async () => {
    await manager?.stopAll();
    await manager?.destroyAll();
    manager = undefined;
    delete testGlobals[RESULTS_KEY];
    await fs.rm(projectFolder, { recursive: true, force: true });
  });

  it("marks selected a source-less connection to a self-hosted interface, the one its plain import reaches", async function () {
    this.timeout(20000);
    projectFolder = await createProject(
      [
        {
          name: SOLO,
          files: { "index.js": "exports.Ping = () => 'pong';" },
          antelopeJs: { standalone: true },
        },
        {
          name: "consumer",
          dependencies: [SOLO],
          files: {
            "index.js": `
const { GetInterfaceInstances } = require(${JSON.stringify(CORE_INTERFACE_NAME)});
exports.construct = () => {
  global[${JSON.stringify(RESULTS_KEY)}].consumer = GetInterfaceInstances(${JSON.stringify(SOLO)}).map(
    ({ selected, path }) => ({ selected, path }),
  );
};
exports.destroy = () => {};
`,
          },
        },
      ],
      { consumer: { importOverrides: [{ interface: SOLO }] } },
    );

    manager = await launch(projectFolder);

    expect(connectionsOf("consumer")).to.deep.equal([
      { selected: true, path: SOLO },
    ]);
  });
});
