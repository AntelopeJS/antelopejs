import { expect } from "chai";
import assert from "node:assert/strict";
import fs from "node:fs/promises";

import launch, { type ModuleManager } from "../../src";
import {
  CORE_INTERFACE_NAME,
  createProject,
  type FixturePackage,
} from "../helpers/interface-project";
import { reloadProjectModule } from "../helpers/reload-module";

interface TestGlobals {
  [STATE_KEY]?: SharedOwnerState;
}
const testGlobals: typeof globalThis & TestGlobals = globalThis;

const STATE_KEY = "__antelopeSharedInterfaceOwner";
const INTERFACE_NAME = "shared-owner-interface";
const DEPENDENCY_NAME = "shared-owner-dependency";
const IMPORTER_ID = "importer";
const PROVIDER_ID = "provider";
const BUILT_IN_ENTRY = "built-in";
const BUILT_IN_VALUE = "registered while the interface package was evaluated";
const DEPENDENCY_VALUE = "dependency value";
const TEST_TIMEOUT_MS = 20000;

type ProviderEntries = Record<string, string>;

interface SharedOwnerState {
  evaluatedBy?: string;
  generations: ProviderEntries[];
  readDependency?: () => Promise<string>;
}

/**
 * The interface package registers an entry through its own registering proxy
 * while it is evaluated, and keeps a function that reaches another interface
 * package it imported at load time.
 */
function interfaceSource(): string {
  return `
const { RegisteringProxy } = require(${JSON.stringify(CORE_INTERFACE_NAME)});
const { GetModuleContext } = require(${JSON.stringify(`${CORE_INTERFACE_NAME}/modules`)});
const dependency = require(${JSON.stringify(DEPENDENCY_NAME)});
const state = global[${JSON.stringify(STATE_KEY)}];
state.evaluatedBy = GetModuleContext()?.module;
state.readDependency = () => dependency.GetValue();
exports.Entries = new RegisteringProxy();
exports.Entries.register(${JSON.stringify(BUILT_IN_ENTRY)}, ${JSON.stringify(BUILT_IN_VALUE)});
`;
}

function dependencySource(): string {
  return `
const { InterfaceFunction } = require(${JSON.stringify(CORE_INTERFACE_NAME)});
exports.GetValue = InterfaceFunction();
`;
}

function providerSource(): string {
  return `
const { ImplementInterface } = require(${JSON.stringify(CORE_INTERFACE_NAME)});
const declaration = require(${JSON.stringify(INTERFACE_NAME)});
const dependency = require(${JSON.stringify(DEPENDENCY_NAME)});
const state = global[${JSON.stringify(STATE_KEY)}];
exports.construct = async () => {
  const entries = {};
  state.generations.push(entries);
  await ImplementInterface(declaration, {
    Entries: {
      register: (id, value) => { entries[id] = value; },
      unregister: (id) => { delete entries[id]; },
    },
  });
  await ImplementInterface(dependency, {
    GetValue: async () => ${JSON.stringify(DEPENDENCY_VALUE)},
  });
};
exports.destroy = () => {};
`;
}

function importerSource(): string {
  return `
require(${JSON.stringify(INTERFACE_NAME)});
exports.construct = () => {};
exports.destroy = () => {};
`;
}

function fixturePackages(): FixturePackage[] {
  return [
    {
      name: DEPENDENCY_NAME,
      files: { "index.js": dependencySource() },
    },
    {
      name: INTERFACE_NAME,
      files: { "index.js": interfaceSource() },
      dependencies: [DEPENDENCY_NAME],
    },
    {
      name: IMPORTER_ID,
      files: { "index.js": importerSource() },
      dependencies: [INTERFACE_NAME],
    },
    {
      name: PROVIDER_ID,
      files: { "index.js": providerSource() },
      dependencies: [INTERFACE_NAME, DEPENDENCY_NAME],
      implementedInterfaces: [INTERFACE_NAME, DEPENDENCY_NAME],
    },
  ];
}

function sharedOwnerState(): SharedOwnerState {
  const value = testGlobals[STATE_KEY];
  assert.ok(value);
  return value;
}

function latestProviderEntries(): ProviderEntries {
  const generations = sharedOwnerState().generations;
  return generations[generations.length - 1];
}

async function readDependencyWithoutContext(): Promise<
  string | Error | undefined
> {
  try {
    return await sharedOwnerState().readDependency?.();
  } catch (error) {
    assert.ok(error instanceof Error);
    return error;
  }
}

async function destroyProject(
  manager: ModuleManager | undefined,
  projectFolder: string,
): Promise<void> {
  if (manager) {
    await manager.stopAll();
    await manager.destroyAll();
  }
  delete testGlobals[STATE_KEY];
  if (projectFolder) {
    await fs.rm(projectFolder, { recursive: true, force: true });
  }
}

describe("registrations made while an interface package is evaluated", () => {
  let manager: ModuleManager | undefined;
  let projectFolder = "";

  async function launchProject(moduleOrder: string[]): Promise<void> {
    const state: SharedOwnerState = { generations: [] };
    testGlobals[STATE_KEY] = state;
    projectFolder = await createProject(
      fixturePackages(),
      Object.fromEntries(moduleOrder.map((id) => [id, {}])),
    );
    manager = await launch(projectFolder);
    expect(state.evaluatedBy).to.equal(INTERFACE_NAME);
    expect(latestProviderEntries()).to.deep.equal({
      [BUILT_IN_ENTRY]: BUILT_IN_VALUE,
    });
  }

  afterEach(async () => {
    await destroyProject(manager, projectFolder);
    manager = undefined;
  });

  it("stay registered when the module that imported the package first reloads", async function () {
    this.timeout(TEST_TIMEOUT_MS);
    await launchProject([IMPORTER_ID, PROVIDER_ID]);

    assert.ok(manager);
    await reloadProjectModule(manager, projectFolder, IMPORTER_ID);

    expect(latestProviderEntries()).to.deep.equal({
      [BUILT_IN_ENTRY]: BUILT_IN_VALUE,
    });
  });

  it("are replayed to each new generation of the provider", async function () {
    this.timeout(TEST_TIMEOUT_MS);
    await launchProject([IMPORTER_ID, PROVIDER_ID]);

    assert.ok(manager);
    await reloadProjectModule(manager, projectFolder, IMPORTER_ID);
    assert.ok(manager);
    await reloadProjectModule(manager, projectFolder, PROVIDER_ID);

    expect(sharedOwnerState().generations).to.have.length(2);
    expect(latestProviderEntries()).to.deep.equal({
      [BUILT_IN_ENTRY]: BUILT_IN_VALUE,
    });
  });

  it("survive reloads of the provider when it imported the package first", async function () {
    this.timeout(TEST_TIMEOUT_MS);
    await launchProject([PROVIDER_ID, IMPORTER_ID]);

    assert.ok(manager);
    await reloadProjectModule(manager, projectFolder, PROVIDER_ID);
    assert.ok(manager);
    await reloadProjectModule(manager, projectFolder, PROVIDER_ID);

    expect(sharedOwnerState().generations).to.have.length(3);
    expect(latestProviderEntries()).to.deep.equal({
      [BUILT_IN_ENTRY]: BUILT_IN_VALUE,
    });
  });

  it("keep reaching their provider once the importer that loaded the package reloads", async function () {
    this.timeout(TEST_TIMEOUT_MS);
    await launchProject([IMPORTER_ID, PROVIDER_ID]);
    expect(await readDependencyWithoutContext()).to.equal(DEPENDENCY_VALUE);

    assert.ok(manager);
    await reloadProjectModule(manager, projectFolder, IMPORTER_ID);

    expect(await readDependencyWithoutContext()).to.equal(DEPENDENCY_VALUE);
  });
});
