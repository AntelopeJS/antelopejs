import { Logging } from "@antelopejs/interface-core/logging";
import { expect } from "chai";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import sinon from "sinon";

import launch from "../../src";
import {
  getActiveShutdownManager,
  processClaimModule as processClaim,
  type ShutdownManager,
} from "../../src/core/runtime";

const VALUE_VARIABLE_PREFIX = "AJS_ENV_RELOAD_VALUE_";
const MARKER_TIMEOUT_MS = 8000;
const MARKER_POLL_MS = 50;
const SETTLE_MS = 500;
const SHUTDOWN_PRIORITY_FIRST = 100;

const MODULE_SOURCE = `const fs = require("node:fs");
let cfg;
exports.construct = (c) => { cfg = c; };
exports.start = () => { fs.writeFileSync(cfg.markerPath, String(cfg.value)); };
exports.stop = () => {};
exports.destroy = () => {};
`;

async function readMarker(markerPath: string): Promise<string | undefined> {
  try {
    return await fs.readFile(markerPath, "utf-8");
  } catch {
    return undefined;
  }
}

async function waitForMarker(markerPath: string, value: string): Promise<void> {
  const deadline = Date.now() + MARKER_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if ((await readMarker(markerPath)) === value) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, MARKER_POLL_MS));
  }
  throw new Error(
    `Marker is ${await readMarker(markerPath)}, expected ${value}`,
  );
}

interface EnvProject {
  configPath: string;
  markerPath: string;
  envPath: string;
}

/**
 * The variable the project in `projectFolder` reads its value from, its own
 * so that a launch of another test still loading its `.env` sets nothing
 * this project reads.
 */
function valueVariable(projectFolder: string): string {
  return `${VALUE_VARIABLE_PREFIX}${path.basename(projectFolder).replace(/\W/g, "_")}`;
}

async function writeEnvProject(projectFolder: string): Promise<EnvProject> {
  const configPath = path.join(projectFolder, "antelope.config.ts");
  const modulePath = path.join(projectFolder, "mod");
  const markerPath = path.join(projectFolder, "marker.txt");
  await fs.mkdir(modulePath, { recursive: true });
  await fs.writeFile(
    path.join(modulePath, "package.json"),
    JSON.stringify({ name: "mod", version: "1.0.0", main: "index.js" }),
  );
  await fs.writeFile(path.join(modulePath, "index.js"), MODULE_SOURCE);
  const config = {
    name: "env-reload",
    modules: {
      mod: {
        source: { type: "local", path: "./mod", main: "index.js" },
        config: { markerPath, value: "unset" },
      },
    },
    envOverrides: {
      [valueVariable(projectFolder)]: "modules.mod.config.value",
    },
  };
  await fs.writeFile(configPath, `export default ${JSON.stringify(config)};\n`);
  return { configPath, markerPath, envPath: path.join(projectFolder, ".env") };
}

/** Resolves with the shutdown manager of the next launch once it claims the process. */
async function waitForNextLaunch(
  previous: ShutdownManager | undefined,
): Promise<ShutdownManager> {
  const deadline = Date.now() + MARKER_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const current = getActiveShutdownManager();
    if (current && current !== previous) {
      return current;
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error("No restart claimed the process");
}

async function waitUntil(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + MARKER_TIMEOUT_MS;
  while (!condition()) {
    if (Date.now() >= deadline) {
      throw new Error("Condition not met in time");
    }
    await new Promise((resolve) => setTimeout(resolve, MARKER_POLL_MS));
  }
}

/**
 * Stops the project, then any project a restart launches once the one it
 * replaces has stopped: a restart under way when the test ends would otherwise
 * keep running into the next test.
 */
async function stopProjects(): Promise<void> {
  for (
    let running = getActiveShutdownManager();
    running;
    running = getActiveShutdownManager()
  ) {
    await running.shutdown();
  }
}

describe("project .env in watch mode", () => {
  let projectFolder: string;

  beforeEach(async () => {
    projectFolder = await fs.mkdtemp(path.join(os.tmpdir(), "ajs-env-"));
  });

  afterEach(async () => {
    await stopProjects();
    delete process.env[valueVariable(projectFolder)];
    await fs.rm(projectFolder, { recursive: true, force: true });
  });

  it("restarts the project with the variables of a created, then edited .env", async function () {
    this.timeout(30000);
    const { markerPath, envPath } = await writeEnvProject(projectFolder);

    await launch(projectFolder, "default", { watch: true });
    await waitForMarker(markerPath, "unset");

    await fs.writeFile(envPath, `${valueVariable(projectFolder)}=created\n`);
    await waitForMarker(markerPath, "created");

    await fs.writeFile(envPath, `${valueVariable(projectFolder)}=edited\n`);
    await waitForMarker(markerPath, "edited");

    expect(process.env[valueVariable(projectFolder)]).to.equal("edited");
  });

  it("keeps the project running through a configuration that does not load, and restarts on the edit that repairs it", async function () {
    this.timeout(30000);
    const { configPath, markerPath } = await writeEnvProject(projectFolder);
    const valid = await fs.readFile(configPath, "utf-8");
    await launch(projectFolder, "default", { watch: true });
    await waitForMarker(markerPath, "unset");
    const running = getActiveShutdownManager();
    const logged = sinon.stub(Logging.Channel.prototype, "Error");
    const exit = sinon.stub(process, "exit");
    try {
      await fs.writeFile(configPath, "export default { modules: {");
      await waitUntil(() => logged.called);
      expect(getActiveShutdownManager()).to.equal(running);

      await fs.writeFile(configPath, valid.replace("unset", "repaired"));
      await waitForMarker(markerPath, "repaired");
      expect(exit.called).to.equal(false);
    } finally {
      logged.restore();
      exit.restore();
    }
  });

  it("restarts for an edit saved while the previous one fails to load", async function () {
    this.timeout(30000);
    const { configPath, markerPath } = await writeEnvProject(projectFolder);
    const valid = await fs.readFile(configPath, "utf-8");
    await launch(projectFolder, "default", { watch: true });
    await waitForMarker(markerPath, "unset");
    const logged = sinon.stub(Logging.Channel.prototype, "Error");
    const exit = sinon.stub(process, "exit");
    try {
      await fs.writeFile(
        configPath,
        `import fs from "node:fs";
export default async () => {
  fs.writeFileSync(${JSON.stringify(configPath)}, ${JSON.stringify(valid.replace("unset", "repaired"))});
  await new Promise((resolve) => setTimeout(resolve, 500));
  throw new Error("typo");
};
`,
      );
      await waitForMarker(markerPath, "repaired");
      expect(exit.called).to.equal(false);
    } finally {
      logged.restore();
      exit.restore();
    }
  });

  it("ends a restart that a shutdown interrupts without exiting the process", async function () {
    this.timeout(30000);
    const { markerPath, envPath } = await writeEnvProject(projectFolder);
    await launch(projectFolder, "default", { watch: true });
    await waitForMarker(markerPath, "unset");
    const recordRejection = sinon.spy();
    const exit = sinon.stub(process, "exit");
    process.on("unhandledRejection", recordRejection);
    try {
      const running = getActiveShutdownManager();
      await fs.writeFile(
        envPath,
        `${valueVariable(projectFolder)}=interrupted\n`,
      );
      await (await waitForNextLaunch(running)).shutdown();
      await new Promise((resolve) => setTimeout(resolve, MARKER_POLL_MS));
    } finally {
      process.removeListener("unhandledRejection", recordRejection);
      exit.restore();
    }

    expect({
      exitCodes: exit.args.map(([code]) => code),
      rejections: recordRejection.args.map(([reason]) => String(reason)),
    }).to.deep.equal({
      exitCodes: [],
      rejections: [],
    });
  });

  it("launches no project for a change seen while the project shuts down", async function () {
    this.timeout(30000);
    const { markerPath, envPath } = await writeEnvProject(projectFolder);
    await launch(projectFolder, "default", { watch: true });
    await waitForMarker(markerPath, "unset");
    const running = getActiveShutdownManager();
    assert.ok(running);
    const lookups = sinon.spy(processClaim, "getActiveShutdownManager");
    running.register(async () => {
      await fs.writeFile(envPath, `${valueVariable(projectFolder)}=late\n`);
      await waitUntil(() => lookups.called);
    }, SHUTDOWN_PRIORITY_FIRST);
    try {
      await running.shutdown();
      await new Promise((resolve) => setTimeout(resolve, MARKER_POLL_MS));
    } finally {
      lookups.restore();
    }

    expect({
      restartRan: lookups.called,
      running: getActiveShutdownManager(),
    }).to.deep.equal({ restartRan: true, running: undefined });
  });
});

interface ProcessFailures {
  logged: sinon.SinonStub;
  restore: () => { exits: number; rejections: number };
}

/** Records what would end the dev process, until `restore` tells how often it happened. */
function recordProcessFailures(): ProcessFailures {
  const logged = sinon.stub(Logging.Channel.prototype, "Error");
  const exit = sinon.stub(process, "exit");
  const recordRejection = sinon.spy();
  process.on("unhandledRejection", recordRejection);
  return {
    logged,
    restore: () => {
      process.removeListener("unhandledRejection", recordRejection);
      logged.restore();
      exit.restore();
      return {
        exits: exit.callCount,
        rejections: recordRejection.callCount,
      };
    },
  };
}

/** The module of {@link writeEnvProject}, whose construct runs `onRefused`, then throws, for the value "refused". */
function refusingSource(onRefused = ""): string {
  return MODULE_SOURCE.replace(
    "cfg = c;",
    `cfg = c; if (c.value === "refused") { ${onRefused} throw new Error("refused"); }`,
  );
}

describe("a restart whose modules fail in watch mode", () => {
  let projectFolder: string;
  let project: EnvProject;
  let valid: string;
  let failures: ProcessFailures;

  beforeEach(async () => {
    projectFolder = await fs.mkdtemp(path.join(os.tmpdir(), "ajs-env-"));
    project = await writeEnvProject(projectFolder);
    valid = await fs.readFile(project.configPath, "utf-8");
    failures = recordProcessFailures();
  });

  afterEach(async () => {
    failures.restore();
    await stopProjects();
    await fs.rm(projectFolder, { recursive: true, force: true });
  });

  async function launchWithModule(source: string): Promise<void> {
    await fs.writeFile(path.join(projectFolder, "mod", "index.js"), source);
    await launch(projectFolder, "default", { watch: true });
    await waitForMarker(project.markerPath, "unset");
  }

  async function saveFailing(config: string): Promise<ShutdownManager> {
    await fs.writeFile(project.configPath, config);
    await waitUntil(() =>
      failures.logged.args.some(([message]) =>
        String(message).includes("waits for the next one"),
      ),
    );
    await waitUntil(() => getActiveShutdownManager() !== undefined);
    const waiting = getActiveShutdownManager();
    assert.ok(waiting);
    return waiting;
  }

  it("logs a module that does not construct, and starts on the edit that repairs the configuration", async function () {
    this.timeout(30000);
    await launchWithModule(refusingSource());

    await saveFailing(valid.replace("unset", "refused"));
    await fs.writeFile(project.configPath, valid.replace("unset", "repaired"));
    await waitForMarker(project.markerPath, "repaired");

    expect(failures.restore()).to.deep.equal({ exits: 0, rejections: 0 });
  });

  it("starts once the module folder that a configuration names is created", async function () {
    this.timeout(30000);
    await launchWithModule(MODULE_SOURCE);

    await saveFailing(
      valid.replace("./mod", "./later").replace("unset", "created"),
    );
    await fs.cp(
      path.join(projectFolder, "mod"),
      path.join(projectFolder, "later"),
      { recursive: true },
    );
    await waitForMarker(project.markerPath, "created");

    expect(failures.restore()).to.deep.equal({ exits: 0, rejections: 0 });
  });

  it("starts for a module edit saved while the launch it repairs was failing", async function () {
    this.timeout(30000);
    await launchWithModule(
      refusingSource(
        `fs.writeFileSync(__filename, ${JSON.stringify(MODULE_SOURCE)});`,
      ),
    );

    await fs.writeFile(project.configPath, valid.replace("unset", "refused"));
    await waitForMarker(project.markerPath, "refused");

    expect(failures.restore()).to.deep.equal({ exits: 0, rejections: 0 });
  });

  it("launches nothing more once the project is stopped while it waits", async function () {
    this.timeout(30000);
    await launchWithModule(refusingSource());

    const waiting = await saveFailing(valid.replace("unset", "refused"));
    await waiting.shutdown();
    await fs.writeFile(project.configPath, valid.replace("unset", "late"));
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));

    expect(getActiveShutdownManager()).to.equal(undefined);
    expect(await readMarker(project.markerPath)).to.equal("unset");
  });
});

describe("configuration saved during a restart in watch mode", () => {
  let projectFolder: string;

  beforeEach(async () => {
    projectFolder = await fs.mkdtemp(path.join(os.tmpdir(), "ajs-env-"));
  });

  afterEach(async () => {
    await stopProjects();
    await fs.rm(projectFolder, { recursive: true, force: true });
  });

  it("restarts with the configuration it checked when a broken one is saved while the project stops", async function () {
    this.timeout(30000);
    const { configPath, markerPath } = await writeEnvProject(projectFolder);
    const valid = await fs.readFile(configPath, "utf-8");
    await launch(projectFolder, "default", { watch: true });
    await waitForMarker(markerPath, "unset");
    const logged = sinon.stub(Logging.Channel.prototype, "Error");
    const recordRejection = sinon.spy();
    const exit = sinon.stub(process, "exit");
    process.on("unhandledRejection", recordRejection);
    try {
      getActiveShutdownManager()?.register(
        () => fs.writeFile(configPath, "export default { modules: {"),
        SHUTDOWN_PRIORITY_FIRST,
      );
      await fs.writeFile(configPath, valid.replace("unset", "checked"));
      await waitForMarker(markerPath, "checked");
      expect(logged.called).to.equal(true);

      await fs.writeFile(configPath, valid.replace("unset", "repaired"));
      await waitForMarker(markerPath, "repaired");
      expect(recordRejection.called).to.equal(false);
      expect(exit.called).to.equal(false);
    } finally {
      process.removeListener("unhandledRejection", recordRejection);
      logged.restore();
      exit.restore();
    }
  });
});
