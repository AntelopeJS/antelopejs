import type { ModuleSourceLocal } from "@antelopejs/interface-core/config";
import * as runtimeInterface from "@antelopejs/interface-core/runtime";
import { expect } from "chai";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sinon from "sinon";
import { loaderFixture } from "../../helpers/module-fixtures";
import nodeModule from "node:module";

import { NodeFileSystem } from "../../../src/core/filesystem";
import { ModuleManifest } from "../../../src/core/modules";
import { getProcessTasks } from "../../../src/core/output";
import {
  type ProjectPreparer,
  EMBEDDED_RUNTIME_POLICY,
  LaunchInterruptedError,
  type LaunchStep,
  ShutdownManager,
  processClaimModule as processClaim,
  runLaunchSequence,
  runLaunchSteps,
} from "../../../src/core/runtime";
import * as logging from "../../../src/logging";

const STARTED_FLAG = "__ajsLaunchSequenceStarted";
const CONSTRUCTED_HOOK = "__ajsLaunchSequenceConstructed";
const LAUNCH_STEP_COUNT = 3;
const DEV_PROJECT = { dev: true, readHashes: new Map() };

interface LaunchGlobals {
  [STARTED_FLAG]?: boolean;
  [CONSTRUCTED_HOOK]?: boolean | (() => void);
}

async function writeLocalModule(
  folder: string,
  name: string,
  source: string,
): Promise<ModuleManifest> {
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(
    path.join(folder, "package.json"),
    JSON.stringify({ name, version: "1.0.0", main: "index.js" }),
  );
  await fs.writeFile(path.join(folder, "index.js"), source);
  const moduleSource: ModuleSourceLocal = {
    type: "local",
    path: folder,
    main: "index.js",
  };
  return ModuleManifest.create(folder, moduleSource, name);
}

async function launchInterruptedBy(
  shutdownManager: ShutdownManager,
  prepare: ProjectPreparer,
): Promise<Error | undefined> {
  sinon.stub(processClaim, "createShutdownManager").returns(shutdownManager);
  try {
    await runLaunchSequence(
      prepare,
      os.tmpdir(),
      "test",
      {},
      EMBEDDED_RUNTIME_POLICY,
    );
  } catch (error) {
    assert.ok(error instanceof Error);
    return error;
  }
  return undefined;
}

describe("runtime launch-sequence", () => {
  afterEach(() => {
    sinon.restore();
  });

  function stoppedAfterLogging(): ProjectPreparer {
    return async () => ({
      fs: new NodeFileSystem(),
      ...DEV_PROJECT,
      loadContext: async () => loaderFixture({}),
      verify: () => Promise.reject(new Error("stop")),
      createEntries: async () => [],
    });
  }

  async function launchUntilVerify(
    policy?: typeof EMBEDDED_RUNTIME_POLICY,
  ): Promise<void> {
    await runLaunchSequence(
      stoppedAfterLogging(),
      os.tmpdir(),
      "test",
      {},
      policy,
    ).catch(() => undefined);
  }

  it("writes log lines for an application when it owns the logging", async () => {
    const audience = sinon.stub(logging, "setLogAudience");
    sinon.stub(logging, "setupAntelopeProjectLogging");

    await launchUntilVerify();

    expect(audience.calledOnceWithExactly("app")).to.equal(true);
  });

  it("leaves the log audience to an embedding host", async () => {
    const audience = sinon.stub(logging, "setLogAudience");

    await launchUntilVerify(EMBEDDED_RUNTIME_POLICY);

    expect(audience.called).to.equal(false);
  });

  it("releases module and registered runtime resources after startup fails", async () => {
    const projectFolder = await fs.mkdtemp(
      path.join(os.tmpdir(), "ajs-launch-failure-"),
    );
    const moduleFolder = path.join(projectFolder, "failing-module");
    const previousResolver = nodeModule._resolveFilename;
    const shutdown = sinon.spy(ShutdownManager.prototype, "shutdown");

    try {
      await fs.mkdir(moduleFolder, { recursive: true });
      await fs.writeFile(
        path.join(moduleFolder, "package.json"),
        JSON.stringify({
          name: "failing-module",
          version: "1.0.0",
          main: "index.js",
        }),
      );
      await fs.writeFile(
        path.join(moduleFolder, "index.js"),
        `
const runtime = require("@antelopejs/interface-core/runtime");
exports.construct = () => runtime.RegisterDevServer("api", [{ port: 3000 }]);
exports.start = () => Promise.reject(new Error("startup failed"));
`,
      );
      const source: ModuleSourceLocal = {
        type: "local",
        path: moduleFolder,
        main: "index.js",
      };
      const manifest = await ModuleManifest.create(
        moduleFolder,
        source,
        "failing-module",
      );
      const nodeFileSystem = new NodeFileSystem();
      const prepare: ProjectPreparer = async () => ({
        fs: nodeFileSystem,
        ...DEV_PROJECT,
        loadContext: async () => loaderFixture({}),
        verify: async () => undefined,
        createEntries: async () => [{ manifest, config: {} }],
      });

      let thrown: unknown;
      try {
        await runLaunchSequence(prepare, projectFolder, "test", {});
      } catch (error) {
        thrown = error;
      }

      const registryPath = path.join(
        projectFolder,
        runtimeInterface.DEV_REGISTRY_PATH,
      );
      expect(thrown).to.be.instanceOf(AggregateError);
      expect(shutdown.calledOnce).to.equal(true);
      expect(await nodeFileSystem.exists(registryPath)).to.equal(false);
      expect(nodeModule._resolveFilename).to.equal(previousResolver);
    } finally {
      nodeModule._resolveFilename = previousResolver;
      await fs.rm(projectFolder, { recursive: true, force: true });
    }
  });
});

describe("runtime launch-sequence reporting the start", () => {
  afterEach(() => {
    sinon.restore();
  });

  it("prints that the modules started once every start hook settled", async () => {
    const projectFolder = await fs.mkdtemp(
      path.join(os.tmpdir(), "ajs-launch-started-"),
    );
    const globals: typeof globalThis & LaunchGlobals = globalThis;
    const previousResolver = nodeModule._resolveFilename;
    const printed: string[] = [];
    let startedWhenPrinted: boolean | undefined;
    sinon
      .stub(getProcessTasks().ui, "message")
      .callsFake((level: string, text: string) => {
        if (level !== "success") return;
        printed.push(text.split(" ").slice(0, 2).join(" "));
        if (text.startsWith("Started modules")) {
          startedWhenPrinted = globals[STARTED_FLAG];
        }
      });
    let started: { shutdownManager: ShutdownManager } | undefined;

    try {
      const manifest = await writeLocalModule(
        path.join(projectFolder, "listener"),
        "listener",
        `exports.construct = () => undefined;
exports.start = () => new Promise((resolve) => setImmediate(() => {
  globalThis.${STARTED_FLAG} = true;
  resolve();
}));
`,
      );
      started = await runLaunchSequence(
        async () => ({
          fs: new NodeFileSystem(),
          ...DEV_PROJECT,
          loadContext: async () => loaderFixture({}),
          verify: async () => undefined,
          createEntries: async () => [{ manifest, config: {} }],
        }),
        projectFolder,
        "test",
        {},
        { ...EMBEDDED_RUNTIME_POLICY, terminal: true },
      );

      expect(printed).to.deep.equal(["Constructed modules", "Started modules"]);
      expect(startedWhenPrinted).to.equal(true);
    } finally {
      await started?.shutdownManager.shutdown();
      delete globals[STARTED_FLAG];
      nodeModule._resolveFilename = previousResolver;
      await fs.rm(projectFolder, { recursive: true, force: true });
    }
  });

  it("prints that the modules started only once the optional modules started", async () => {
    const projectFolder = await fs.mkdtemp(
      path.join(os.tmpdir(), "ajs-launch-optional-started-"),
    );
    const globals: typeof globalThis & LaunchGlobals = globalThis;
    let optionalStartedWhenPrinted: boolean | undefined;
    sinon
      .stub(getProcessTasks().ui, "message")
      .callsFake((level: string, text: string) => {
        if (level === "success" && text.startsWith("Started modules")) {
          optionalStartedWhenPrinted = globals[STARTED_FLAG];
        }
      });
    let started: { shutdownManager: ShutdownManager } | undefined;

    try {
      const required = await writeLocalModule(
        path.join(projectFolder, "required"),
        "required",
        "exports.construct = () => undefined;",
      );
      const optional = await writeLocalModule(
        path.join(projectFolder, "optional"),
        "optional",
        `exports.construct = () => undefined;
exports.start = () => new Promise((resolve) => setImmediate(() => {
  globalThis.${STARTED_FLAG} = true;
  resolve();
}));
`,
      );
      started = await runLaunchSequence(
        async () => ({
          fs: new NodeFileSystem(),
          ...DEV_PROJECT,
          loadContext: async () => loaderFixture({}),
          verify: async () => undefined,
          createEntries: async () => [
            { manifest: required, config: {} },
            { manifest: optional, config: { optional: true } },
          ],
        }),
        projectFolder,
        "test",
        {},
        { ...EMBEDDED_RUNTIME_POLICY, terminal: true },
      );

      expect(optionalStartedWhenPrinted).to.equal(true);
    } finally {
      await started?.shutdownManager.shutdown();
      delete globals[STARTED_FLAG];
      await fs.rm(projectFolder, { recursive: true, force: true });
    }
  });
});

describe("runtime launch-sequence interrupted by a shutdown", () => {
  afterEach(() => {
    sinon.restore();
  });

  it("stops before checking the project once it is prepared", async () => {
    const shutdownManager = new ShutdownManager();
    const verify = sinon.stub().resolves();

    const thrown = await launchInterruptedBy(shutdownManager, async () => {
      void shutdownManager.shutdown();
      return {
        fs: new NodeFileSystem(),
        ...DEV_PROJECT,
        loadContext: async () => loaderFixture({}),
        verify,
        createEntries: async () => [],
      };
    });

    expect(thrown).to.be.instanceOf(LaunchInterruptedError);
    expect(verify.called).to.equal(false);
  });

  it("cancels the check of the project and loads no module", async () => {
    const shutdownManager = new ShutdownManager();
    const createEntries = sinon.stub().resolves([]);
    let checkSignal: AbortSignal | undefined;

    const thrown = await launchInterruptedBy(shutdownManager, async () => ({
      fs: new NodeFileSystem(),
      ...DEV_PROJECT,
      loadContext: async () => loaderFixture({}),
      verify: async (stopping) => {
        checkSignal = stopping;
        void shutdownManager.shutdown();
      },
      createEntries,
    }));

    expect(thrown).to.be.instanceOf(LaunchInterruptedError);
    expect(checkSignal?.aborted).to.equal(true);
    expect(createEntries.called).to.equal(false);
  });

  it("constructs none of the modules whose entries it created", async () => {
    const projectFolder = await fs.mkdtemp(
      path.join(os.tmpdir(), "ajs-launch-interrupted-"),
    );
    const shutdownManager = new ShutdownManager();
    const globals: typeof globalThis & LaunchGlobals = globalThis;
    const previousResolver = nodeModule._resolveFilename;

    try {
      const manifest = await writeLocalModule(
        path.join(projectFolder, "listener"),
        "listener",
        `exports.construct = () => { globalThis.${CONSTRUCTED_HOOK} = true; };
`,
      );
      const thrown = await launchInterruptedBy(shutdownManager, async () => ({
        fs: new NodeFileSystem(),
        ...DEV_PROJECT,
        loadContext: async () => loaderFixture({}),
        verify: async () => undefined,
        createEntries: async () => {
          void shutdownManager.shutdown();
          return [{ manifest, config: {} }];
        },
      }));

      expect(thrown).to.be.instanceOf(LaunchInterruptedError);
      expect(globals[CONSTRUCTED_HOOK]).to.equal(undefined);
    } finally {
      delete globals[CONSTRUCTED_HOOK];
      nodeModule._resolveFilename = previousResolver;
      await fs.rm(projectFolder, { recursive: true, force: true });
    }
  });

  it("starts none of the modules it constructed", async () => {
    const projectFolder = await fs.mkdtemp(
      path.join(os.tmpdir(), "ajs-launch-interrupted-"),
    );
    const shutdownManager = new ShutdownManager();
    const globals: typeof globalThis & LaunchGlobals = globalThis;
    globals[CONSTRUCTED_HOOK] = () => void shutdownManager.shutdown();
    const previousResolver = nodeModule._resolveFilename;

    try {
      const manifest = await writeLocalModule(
        path.join(projectFolder, "listener"),
        "listener",
        `exports.construct = () => globalThis.${CONSTRUCTED_HOOK}();
exports.start = () => { globalThis.${STARTED_FLAG} = true; };
`,
      );
      const thrown = await launchInterruptedBy(shutdownManager, async () => ({
        fs: new NodeFileSystem(),
        ...DEV_PROJECT,
        loadContext: async () => loaderFixture({}),
        verify: async () => undefined,
        createEntries: async () => [{ manifest, config: {} }],
      }));

      expect(thrown).to.be.instanceOf(LaunchInterruptedError);
      expect(globals[STARTED_FLAG]).to.equal(undefined);
    } finally {
      delete globals[CONSTRUCTED_HOOK];
      delete globals[STARTED_FLAG];
      nodeModule._resolveFilename = previousResolver;
      await fs.rm(projectFolder, { recursive: true, force: true });
    }
  });
});

describe("runtime launch steps", () => {
  function recordingSteps(
    count: number,
    ran: number[],
  ): LaunchStep<AbortController>[] {
    return Array.from({ length: count }, (_, index) => () => {
      ran.push(index);
    });
  }

  function stoppingDuring(
    steps: LaunchStep<AbortController>[],
    index: number,
  ): LaunchStep<AbortController>[] {
    const stopped = [...steps];
    stopped[index] = async (controller) => {
      await steps[index](controller);
      controller.abort();
    };
    return stopped;
  }

  async function interruptedRun(
    steps: LaunchStep<AbortController>[],
  ): Promise<Error | undefined> {
    const controller = new AbortController();
    return runLaunchSteps(steps, controller, controller.signal).then(
      () => undefined,
      (error: unknown) => {
        assert.ok(error instanceof Error);
        return error;
      },
    );
  }

  it("runs every step in order", async () => {
    const ran: number[] = [];
    const controller = new AbortController();

    await runLaunchSteps(
      recordingSteps(LAUNCH_STEP_COUNT, ran),
      controller,
      controller.signal,
    );

    expect(ran).to.deep.equal([0, 1, 2]);
  });

  it("checks for a shutdown between every two steps, including an added one", async () => {
    const ran: number[] = [];
    const steps = recordingSteps(LAUNCH_STEP_COUNT, ran);
    const added: LaunchStep<AbortController> = () => {
      ran.push(steps.length);
    };
    const extended = [...steps.slice(0, 1), added, ...steps.slice(1)];

    for (const index of extended.slice(0, -1).keys()) {
      ran.length = 0;
      const thrown = await interruptedRun(stoppingDuring(extended, index));

      expect(thrown).to.be.instanceOf(LaunchInterruptedError);
      expect(ran).to.have.lengthOf(index + 1);
    }
  });

  it("sees a shutdown the event loop delivers after a step returned", async () => {
    const next = sinon.spy();
    const signalDelivered: LaunchStep<AbortController> = (controller) => {
      setImmediate(() => controller.abort());
    };

    const thrown = await interruptedRun([signalDelivered, next]);

    expect(thrown).to.be.instanceOf(LaunchInterruptedError);
    expect(next.called).to.equal(false);
  });

  it("starts nothing once the project is already shutting down", async () => {
    const first = sinon.spy();
    const controller = new AbortController();
    controller.abort();

    const thrown = await runLaunchSteps(
      [first],
      controller,
      controller.signal,
    ).catch((error: unknown) => {
      assert.ok(error instanceof Error);
      return error;
    });

    expect(thrown).to.be.instanceOf(LaunchInterruptedError);
    expect(first.called).to.equal(false);
  });
});

describe("runtime launch-sequence failing during a shutdown", () => {
  afterEach(() => {
    sinon.restore();
  });

  it("reports a preparation that fails once the shutdown started as interrupted", async () => {
    const shutdownManager = new ShutdownManager();

    const thrown = await launchInterruptedBy(shutdownManager, async () => {
      void shutdownManager.shutdown();
      throw new Error("project folder removed");
    });

    expect(thrown).to.be.instanceOf(LaunchInterruptedError);
  });

  it("reports a step that fails once the shutdown started as interrupted", async () => {
    const shutdownManager = new ShutdownManager();

    const thrown = await launchInterruptedBy(shutdownManager, async () => ({
      fs: new NodeFileSystem(),
      ...DEV_PROJECT,
      loadContext: async () => loaderFixture({}),
      verify: async () => {
        void shutdownManager.shutdown();
        throw new Error("project folder removed");
      },
      createEntries: async () => [],
    }));

    expect(thrown).to.be.instanceOf(LaunchInterruptedError);
  });

  it("keeps the failure of a preparation no shutdown interrupted", async () => {
    const thrown = await launchInterruptedBy(new ShutdownManager(), () =>
      Promise.reject(new Error("project folder removed")),
    );

    expect(thrown?.message).to.equal("project folder removed");
  });
});
