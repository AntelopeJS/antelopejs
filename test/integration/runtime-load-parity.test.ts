import type { ImportOverride } from "@antelopejs/interface-core/config";
import * as moduleInterface from "@antelopejs/interface-core/modules";
import { expect } from "chai";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

import launch, { type ModuleManager } from "../../src";
import { isObject } from "../../src/utils";
import {
  CORE_INTERFACE_NAME,
  createProject,
  DATA_API,
  DATA_API_FILES,
  DATABASE,
  DATABASE_FILES,
  databaseProvider,
  type FixturePackage,
} from "../helpers/interface-project";

const RESULTS_KEY = "__antelopeRuntimeLoadParityResults";

interface TestGlobals {
  [RESULTS_KEY]?: Record<string, string>;
}
const testGlobals: typeof globalThis & TestGlobals = globalThis;

interface RuntimeDefinition extends moduleInterface.ModuleDefinition {
  connections?: ImportOverride[];
  exportPriority?: Record<string, number>;
}

type RuntimeEntry = Omit<RuntimeDefinition, "source">;

interface StartEntry {
  importOverrides?: ImportOverride[];
  exportPriority?: Record<string, number>;
}

interface RuntimeInfo extends moduleInterface.ModuleInfo {
  connections?: ImportOverride[];
  exportPriority?: Record<string, number>;
}

interface RuntimeModules {
  LoadModule(
    this: void,
    id: string,
    definition: RuntimeDefinition,
    autostart?: boolean,
  ): Promise<string[]>;
  GetModuleInfo(this: void, id: string): Promise<RuntimeInfo>;
}
const { LoadModule, GetModuleInfo }: RuntimeModules = moduleInterface;

const CONNECTIONS = [
  { interface: DATABASE, source: "mongo", id: "main" },
  { interface: DATABASE, source: "pg", id: "client" },
  { interface: DATA_API, id: "client" },
];
const CONSUMER_ENTRY = { importOverrides: CONNECTIONS };
const PREFERRED_ENTRY = { exportPriority: { [DATABASE]: 1 } };

function apiSource(version: string): string {
  return `${DATA_API_FILES["index.js"]}exports.VERSION = "${version}";`;
}

function consumer(): FixturePackage {
  return {
    name: "consumer",
    dependencies: [DATABASE, DATA_API],
    files: {
      "index.js": `
const { GetInterfaceInstance } = require(${JSON.stringify(CORE_INTERFACE_NAME)});
const database = require(${JSON.stringify(DATABASE)});
const reach = (name, id, use) => {
  const connection = GetInterfaceInstance(name, id);
  return connection ? use(require(connection.path)) : "no connection";
};
const query = ({ Query }) => new Query("t").run();
exports.construct = async () => {
  global[${JSON.stringify(RESULTS_KEY)}] = {
    plain: await query(database),
    main: await reach(${JSON.stringify(DATABASE)}, "main", query),
    client: await reach(${JSON.stringify(DATABASE)}, "client", query),
    clientApi: await reach(${JSON.stringify(DATA_API)}, "client", (api) => api.List("t")),
    clientApiVersion: reach(${JSON.stringify(DATA_API)}, "client", (api) => api.VERSION),
  };
};
exports.destroy = () => {};
`,
    },
  };
}

function lister(name: string): FixturePackage {
  return {
    name,
    dependencies: [DATABASE, DATA_API],
    files: {
      "index.js": `
const api = require(${JSON.stringify(DATA_API)});
exports.construct = async () => {
  const results = (global[${JSON.stringify(RESULTS_KEY)}] ??= {});
  results[${JSON.stringify(name)}] = await api.List("t") + "@" + api.VERSION;
};
exports.destroy = () => {};
`,
    },
  };
}

function packages(): FixturePackage[] {
  return [
    { name: DATABASE, files: DATABASE_FILES },
    {
      name: DATA_API,
      files: { "index.js": apiSource("1") },
      dependencies: [DATABASE],
      antelopeJs: { standalone: true },
    },
    databaseProvider("mongo"),
    databaseProvider("pg"),
    consumer(),
    lister("reader"),
    lister("writer"),
  ];
}

let manager: ModuleManager | undefined;
let projectFolder = "";

async function close(): Promise<void> {
  await manager?.stopAll();
  await manager?.destroyAll();
  manager = undefined;
  delete testGlobals[RESULTS_KEY];
  if (projectFolder) {
    await fs.rm(projectFolder, { recursive: true, force: true });
  }
}

async function start(modules: Record<string, StartEntry>): Promise<void> {
  await close();
  projectFolder = await createProject(packages(), modules);
  manager = await launch(projectFolder);
}

function load(
  id: string,
  entry: RuntimeEntry,
  folder = path.join(projectFolder, id),
): Promise<string[]> {
  const source = { type: "local", path: folder, main: "index.js" };
  return LoadModule(id, { source, ...entry }, true);
}

async function observe(id: string) {
  const { importOverrides, connections, exportPriority, status } =
    await GetModuleInfo(id);
  return {
    importOverrides,
    connections,
    exportPriority,
    status,
    answers: testGlobals[RESULTS_KEY],
  };
}

async function rewriteManifest(
  folder: string,
  fields: { version: string; dependencies?: Record<string, string> },
): Promise<void> {
  const file = path.join(folder, "package.json");
  const manifest: unknown = JSON.parse(await fs.readFile(file, "utf8"));
  assert.ok(isObject(manifest));
  await fs.writeFile(file, JSON.stringify({ ...manifest, ...fields }));
}

async function releaseWithNewerApi(id: string, range: string): Promise<string> {
  const options = { recursive: true, verbatimSymlinks: true };
  const api = path.join(projectFolder, "newer-api");
  await fs.cp(path.join(projectFolder, DATA_API), api, options);
  await fs.writeFile(path.join(api, "index.js"), apiSource("2"));
  await rewriteManifest(api, { version: "2.0.0" });

  const folder = path.join(projectFolder, "newer", id);
  await fs.cp(path.join(projectFolder, id), folder, options);
  await rewriteManifest(folder, {
    version: "2.0.0",
    dependencies: { [DATABASE]: "*", [DATA_API]: range },
  });
  const link = path.join(folder, "node_modules", DATA_API);
  await fs.rm(link);
  await fs.symlink(api, link, "dir");
  return folder;
}

describe("a module loaded at runtime runs as a start loads it", () => {
  afterEach(close);

  it("gives it the connection ids and the source-less override of its entry (fails when LoadModule or GetModuleInfo keeps provider names only)", async function () {
    this.timeout(30000);
    await start({ mongo: {}, pg: {}, consumer: CONSUMER_ENTRY });
    const started = await observe("consumer");

    await start({ mongo: {}, pg: {} });
    await load("consumer", { connections: CONNECTIONS });
    const loaded = await observe("consumer");

    expect(started).to.deep.equal({
      importOverrides: { [DATABASE]: ["mongo", "pg"], [DATA_API]: [] },
      connections: CONNECTIONS,
      exportPriority: {},
      status: "active",
      answers: {
        plain: "mongo:t",
        main: "mongo:t",
        client: "pg:t",
        clientApi: "pg:t",
        clientApiVersion: "1",
      },
    });
    expect(loaded).to.deep.equal(started);
  });

  it("loads it again unchanged from what GetModuleInfo returned (fails when a connection is lost on the way)", async function () {
    this.timeout(30000);
    await start({ mongo: {}, pg: {}, consumer: CONSUMER_ENTRY });
    const started = await observe("consumer");
    const info = await GetModuleInfo("consumer");
    delete testGlobals[RESULTS_KEY];

    await LoadModule("consumer", info, true);

    expect(await observe("consumer")).to.deep.equal(started);
  });

  it("follows connections when the map is given too (fails when the map wins or adds its providers)", async function () {
    this.timeout(30000);
    await start({ mongo: {}, pg: {} });
    const connections = [{ interface: DATABASE, source: "pg", id: "client" }];

    await load("consumer", {
      importOverrides: { [DATABASE]: ["mongo"] },
      connections,
    });

    const loaded = await observe("consumer");
    expect(loaded.connections).to.deep.equal(connections);
    expect(loaded.answers).to.include({ plain: "pg:t", client: "pg:t" });
  });

  it("gives it the export priority of its entry (fails when a provider loaded at runtime ranks as priority 0)", async function () {
    this.timeout(30000);
    await start({ mongo: {}, pg: PREFERRED_ENTRY, consumer: {} });
    const started = [await observe("pg"), await observe("consumer")];

    await start({ mongo: {} });
    await load("pg", PREFERRED_ENTRY);
    await load("consumer", {});
    const loaded = [await observe("pg"), await observe("consumer")];

    expect(started[0].exportPriority).to.deep.equal({ [DATABASE]: 1 });
    expect(started[1].answers?.plain).to.equal("pg:t");
    expect(loaded).to.deep.equal(started);
  });

  it("refuses a priority a start refuses, before it stops the running module (fails when the check is missing or runs after the stop)", async function () {
    this.timeout(30000);
    await start({ mongo: {}, pg: {} });

    let failure: unknown;
    try {
      await load("pg", { exportPriority: { [DATABASE]: 0.5 } });
    } catch (error) {
      failure = error;
    }

    assert.ok(failure instanceof Error);
    expect(failure.message).to.equal(
      `Module 'pg' gives '${DATABASE}' the export priority 0.5; priorities are integers.`,
    );
    expect((await observe("pg")).status).to.equal("active");
  });
});

describe("a standalone interface that arrives with a module loaded at runtime", () => {
  afterEach(close);

  it("follows the pin of each module, as at a start (fails when the second module reads the first one's provider)", async function () {
    this.timeout(30000);
    const pin = (source: string) => ({
      importOverrides: [{ interface: DATABASE, source }],
    });
    await start({
      mongo: {},
      pg: {},
      reader: pin("mongo"),
      writer: pin("pg"),
    });
    const started = testGlobals[RESULTS_KEY];

    await start({ mongo: {}, pg: {} });
    await load("reader", { importOverrides: { [DATABASE]: ["mongo"] } });
    await load("writer", { importOverrides: { [DATABASE]: ["pg"] } });

    expect(started).to.deep.equal({ reader: "mongo:t@1", writer: "pg:t@1" });
    expect(testGlobals[RESULTS_KEY]).to.deep.equal(started);
  });

  it("moves to the newer copy an update of its only module needs (fails when a connection still runs the old copy)", async function () {
    this.timeout(30000);
    await start({ mongo: {}, pg: {} });
    await load("consumer", { connections: CONNECTIONS });
    const folder = await releaseWithNewerApi("consumer", "^2.0.0");

    await load("consumer", { connections: CONNECTIONS }, folder);

    expect(testGlobals[RESULTS_KEY]).to.include({
      clientApi: "pg:t",
      clientApiVersion: "2",
    });
  });

  it("keeps the copy a running module uses (fails when a newer copy replaces it under that module)", async function () {
    this.timeout(30000);
    await start({ mongo: {} });
    await load("reader", {});
    const folder = await releaseWithNewerApi("writer", "*");

    await load("writer", {}, folder);

    expect(testGlobals[RESULTS_KEY]).to.deep.equal({
      reader: "mongo:t@1",
      writer: "mongo:t@1",
    });
  });
});
