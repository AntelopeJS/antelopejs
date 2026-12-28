import { internal } from "@antelopejs/interface-core/internal";
import { expect } from "chai";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import path from "node:path";
import { Writable } from "node:stream";

import { type AntelopeRuntime, createRuntime } from "../../src";
import { HOST_MODULE_ID } from "../../src/core/embedded";
import { terminalDisplay } from "../../src/core/output";
import {
  createEmbeddedFixture,
  type EmbeddedFixture,
  HOST_INTERFACE_PACKAGE,
  INTERFACE_PACKAGE,
  INTERFACE_SUBPATH,
  PROVIDER_MODULE,
  removeEmbeddedFixture,
} from "../helpers/embedded-fixture";

const HANG_TIMEOUT_MS = 1000;

interface GreeterInterface {
  Greeter: { greet(name: string): Promise<string> };
}

interface ClockInterface {
  HostClock: { now(): Promise<string> };
}

declare module "../../src/core/embedded/types" {
  interface EmbeddedInterfaces {
    "iface-pkg": GreeterInterface;
    "iface-pkg/greeting": GreeterInterface;
    "host-pkg": ClockInterface;
    "missing-pkg": GreeterInterface;
    "missing-pkg/sub": GreeterInterface;
  }
}

function startEmbedded(
  fixture: EmbeddedFixture,
  overrides: Partial<Parameters<typeof createRuntime>[0]> = {},
): AntelopeRuntime {
  return createRuntime({
    projectFolder: fixture.projectFolder,
    modules: {
      [PROVIDER_MODULE]: {
        path: `./${PROVIDER_MODULE}`,
        config: { prefix: "Hello" },
      },
    },
    uses: [INTERFACE_PACKAGE],
    ...overrides,
  });
}

function withHangGuard<T>(promise: Promise<T>): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error("HANG")), HANG_TIMEOUT_MS),
    ),
  ]);
}

{
  let registerEmbeddedRuntime: (this: Mocha.Suite) => void;

  let fixture: EmbeddedFixture;

  let runtime: AntelopeRuntime | undefined;

  const checkRoutesAHostInterfaceCall: (this: Mocha.Suite) => void =
    function () {
      it("routes a host interface call to a module implementation", async () => {
        runtime = startEmbedded(fixture);
        await runtime.start();

        const greeter = runtime.use(INTERFACE_PACKAGE);

        expect(await withHangGuard(greeter.Greeter.greet("world"))).to.equal(
          "Hello world",
        );
      });

      it("routes a host call made through an interface package subpath", async () => {
        runtime = startEmbedded(fixture);
        await runtime.start();

        const greeter = runtime.use(
          `${INTERFACE_PACKAGE}/${INTERFACE_SUBPATH}`,
        );

        expect(await withHangGuard(greeter.Greeter.greet("world"))).to.equal(
          "Hello world",
        );
      });

      it("rejects a subpath of an interface no loaded module provides", async () => {
        runtime = startEmbedded(fixture);
        await runtime.start();

        expect(() => runtime?.use("missing-pkg/sub")).to.throw(/not provided/);
      });

      it("rejects an interface no loaded module provides", async () => {
        runtime = startEmbedded(fixture);
        await runtime.start();

        expect(() => runtime?.use("missing-pkg")).to.throw(/not provided/);
      });

      it("refuses to hand out interfaces before start", () => {
        runtime = startEmbedded(fixture);
        expect(() => runtime?.use(INTERFACE_PACKAGE)).to.throw(
          /not been started/,
        );
      });

      it("gives the host a module identity that survives an association rebuild", async () => {
        runtime = startEmbedded(fixture);
        await runtime.start();

        runtime.manager.refreshAssociations();

        const tracked = internal.moduleByFolder.filter(
          (entry) => entry.id === HOST_MODULE_ID,
        );
        expect(tracked).to.have.lengthOf(1);
        expect(internal.interfaceConnections[HOST_MODULE_ID]).to.have.property(
          INTERFACE_PACKAGE,
        );
      });

      it("keeps host calls working after an association rebuild", async () => {
        runtime = startEmbedded(fixture);
        await runtime.start();

        runtime.manager.refreshAssociations();
        const greeter = runtime.use(INTERFACE_PACKAGE);

        expect(await withHangGuard(greeter.Greeter.greet("again"))).to.equal(
          "Hello again",
        );
      });

      it("leaves process signal handlers to the host", async () => {
        const before = {
          sigint: process.listenerCount("SIGINT"),
          sigterm: process.listenerCount("SIGTERM"),
          uncaught: process.listenerCount("uncaughtException"),
        };

        runtime = startEmbedded(fixture);
        await runtime.start();

        expect(process.listenerCount("SIGINT")).to.equal(before.sigint);
        expect(process.listenerCount("SIGTERM")).to.equal(before.sigterm);
        expect(process.listenerCount("uncaughtException")).to.equal(
          before.uncaught,
        );
      });

      it("never creates a module cache directory", async () => {
        runtime = startEmbedded(fixture);
        await runtime.start();

        const cacheFolder = path.join(
          fixture.projectFolder,
          ".antelope",
          "embedded-cache",
        );
        expect(
          await fs
            .stat(cacheFolder)
            .then(() => true)
            .catch(() => false),
        ).to.equal(false);
      });

      it("advises the createRuntime modules map when no module implements an interface", async () => {
        runtime = startEmbedded(fixture, { modules: {} });

        const error = await runtime.start().then(
          () => undefined,
          (reason: unknown) => reason,
        );

        expect(error).to.have.property(
          "message",
          `Unresolved interface dependencies:\n  - ${HOST_MODULE_ID} requires ${INTERFACE_PACKAGE}\n\nAdd a module that provides the interface to the 'modules' map of createRuntime().`,
        );
      });

      it("fails to start when a declared interface resolves to nothing", async () => {
        runtime = startEmbedded(fixture, {
          uses: [INTERFACE_PACKAGE, "not-installed-pkg"],
        });

        const error = await runtime.start().then(
          () => undefined,
          (reason: unknown) => reason,
        );
        expect(error)
          .to.be.instanceOf(Error)
          .with.property("message")
          .that.matches(/not-installed-pkg/);
      });
    };

  const checkDoesNotItselfRejectA: (this: Mocha.Suite) => void = function () {
    it("does not itself reject a prerelease interface package", async () => {
      await removeEmbeddedFixture(fixture);
      fixture = await createEmbeddedFixture({
        interfaceVersion: "1.0.0-beta.1",
        providerRange: "latest",
      });

      runtime = startEmbedded(fixture);
      await runtime.start();

      const greeter = runtime.use(INTERFACE_PACKAGE);
      expect(await withHangGuard(greeter.Greeter.greet("beta"))).to.equal(
        "Hello beta",
      );
    });

    it("advises the host dependencies when a module's package is not installed", async () => {
      const manifest = path.join(fixture.providerFolder, "package.json");
      const declared = '{ "optionalDependencies": { "absent": "1" },';
      await fs.writeFile(
        manifest,
        (await fs.readFile(manifest, "utf8")).replace("{", declared),
      );
      const main = path.join(fixture.providerFolder, "index.js");
      await fs.writeFile(main, 'require("absent");');
      runtime = startEmbedded(fixture);

      const error = await runtime.start().catch((reason: unknown) => reason);

      expect(error).to.have.nested.property(
        "errors[0].message",
        `${PROVIDER_MODULE} requires absent, which is not installed. Add it to the dependencies of the host application and install them, or install the dependencies of the module if it is a local one.`,
      );
    });

    it("leaves the listener limit of the host's streams alone", () => {
      expect(new Writable().getMaxListeners()).to.equal(
        EventEmitter.defaultMaxListeners,
      );
    });

    it("shares one launch between concurrent start calls", async () => {
      runtime = startEmbedded(fixture);

      await Promise.all([runtime.start(), runtime.start()]);

      expect(runtime.manager.listModules()).to.have.lengthOf(3);
    });

    it("waits for an in-flight start before shutting down", async () => {
      runtime = startEmbedded(fixture);

      const starting = runtime.start();
      await runtime.stop();
      await starting;

      expect(runtime.isRunning).to.equal(false);
    });

    it("restores spinner output after a failed launch", async () => {
      runtime = startEmbedded(fixture, { uses: ["not-installed-pkg"] });
      await runtime.start().catch(() => undefined);

      expect(terminalDisplay.isSilent()).to.equal(false);
    });

    it("refuses to provide an interface the host did not declare", async () => {
      runtime = startEmbedded(fixture);
      await runtime.start();

      expect(() =>
        runtime?.provide(INTERFACE_PACKAGE, { Greeter: { greet: () => "x" } }),
      ).to.throw(/not declared in 'provides'/);
    });

    it("attaches a host implementation and releases it on detach", async () => {
      runtime = startEmbedded(fixture, {
        uses: [INTERFACE_PACKAGE, HOST_INTERFACE_PACKAGE],
        provides: [HOST_INTERFACE_PACKAGE],
      });
      await runtime.start();

      const handle = runtime.provide(HOST_INTERFACE_PACKAGE, {
        HostClock: { now: () => "host-time" },
      });

      const clock = runtime.use(HOST_INTERFACE_PACKAGE);
      expect(await withHangGuard(clock.HostClock.now())).to.equal("host-time");

      handle.detach();

      const afterDetach = await withHangGuard(clock.HostClock.now()).then(
        () => "resolved",
        (error: unknown) => error,
      );
      expect(afterDetach)
        .to.be.instanceOf(Error)
        .with.property("message", "HANG");
    });
  };

  registerEmbeddedRuntime = () => {
    beforeEach(async () => {
      fixture = await createEmbeddedFixture();
    });

    afterEach(async () => {
      await runtime?.stop();
      runtime = undefined;
      await removeEmbeddedFixture(fixture);
    });

    describe("routes a host interface call to a module implementation", function () {
      checkRoutesAHostInterfaceCall.call(this);
    });

    describe("does not itself reject a prerelease interface package", function () {
      checkDoesNotItselfRejectA.call(this);
    });
  };

  describe("Embedded runtime", function () {
    registerEmbeddedRuntime.call(this);
  });
}
