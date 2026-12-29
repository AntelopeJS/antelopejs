import { expect } from "chai";
import assert from "node:assert/strict";
import sinon from "sinon";
import { Module } from "../../../src/core/modules";
import { reloadWatchedModule } from "../../../src/core/runtime";
import { ModuleState } from "../../../src/types";
import { manifestFixture } from "../../helpers/module-fixtures";
import { rejectionOf } from "../cli/fixtures";
import { createReloadHarness } from "./module-loading.fixtures";

function reloadFailure(
  harness: ReturnType<typeof createReloadHarness>,
): Promise<Error> {
  return rejectionOf(
    reloadWatchedModule(harness.manager, "alpha", harness.loaderContext),
  );
}

describe("runtime module-loading", () => {
  afterEach(() => {
    sinon.restore();
  });

  it("preserves the live module when reload returns no manifest", async () => {
    const harness = createReloadHarness();
    harness.loaderContext.registry.load.resolves([]);

    const thrown = await reloadFailure(harness);

    expect(thrown).to.have.property(
      "message",
      "Failed to reload module alpha: no manifest returned",
    );
    expect(harness.oldModule.destroy.called).to.equal(false);
    expect(harness.manager.replaceLoadedModule.called).to.equal(false);
    expect(harness.entry.module).to.equal(harness.oldModule);
  });

  it("preserves the live module when the replacement id is invalid", async () => {
    const harness = createReloadHarness();
    harness.loaderContext.registry.load.resolves([
      manifestFixture({
        name: "different",
        version: "2.0.0",
        main: __filename,
        folder: "/mods/alpha",
        source: { type: "local", path: "/mods/alpha" },
      }),
    ]);

    const thrown = await reloadFailure(harness);

    expect(thrown).to.have.property(
      "message",
      "Reloaded module id mismatch: expected alpha, got different",
    );
    expect(harness.oldModule.destroy.called).to.equal(false);
    expect(harness.manager.replaceLoadedModule.called).to.equal(false);
    expect(harness.entry.module).to.equal(harness.oldModule);
  });

  it("recovers on retry after a failed reload", async () => {
    const harness = createReloadHarness();
    const manifest = manifestFixture({
      name: "alpha",
      version: "1.0.0",
      main: __filename,
      folder: "/mods/alpha",
      imports: [],
      source: { type: "local", path: "/mods/alpha" },
      reload: sinon.stub().resolves(),
    });
    harness.loaderContext.registry.load
      .onFirstCall()
      .rejects(new Error("tsc compilation failed"));
    harness.loaderContext.registry.load.onSecondCall().resolves([manifest]);

    const thrown = await reloadFailure(harness);
    expect(thrown).to.be.instanceOf(Error);
    expect(harness.manager.replaceLoadedModule.called).to.equal(false);

    await reloadWatchedModule(harness.manager, "alpha", harness.loaderContext);

    expect(harness.manager.replaceLoadedModule.calledOnce).to.equal(true);
    expect(harness.manager.refreshAssociations.calledOnce).to.equal(true);
    expect(harness.oldModule.destroy.calledOnce).to.equal(true);
  });
});

describe("runtime module-loading", () => {
  afterEach(() => {
    sinon.restore();
  });

  it("resolves and validates a replacement before destroying the live module", async () => {
    const calls: string[] = [];
    const harness = createReloadHarness();
    harness.loaderContext.registry.load.callsFake(async () => {
      calls.push("load");
      return [
        manifestFixture({
          name: "alpha",
          version: "2.0.0",
          main: __filename,
          folder: "/mods/alpha",
          imports: [],
          source: { type: "local", path: "/mods/alpha" },
        }),
      ];
    });
    harness.oldModule.destroy.callsFake(async () => {
      calls.push("destroy-old");
    });
    harness.manager.replaceLoadedModule.callsFake(
      (_id: string, replacement: Module) => {
        calls.push("replace");
        harness.entry.module = replacement;
        return harness.entry;
      },
    );
    harness.manager.refreshAssociations.callsFake(() => {
      calls.push("associate");
    });
    const construct = sinon
      .stub(Module.prototype, "construct")
      .callsFake(async function (this: Module) {
        calls.push("construct");
      });
    const start = sinon.stub(Module.prototype, "start").callsFake(async () => {
      calls.push("start");
    });

    await reloadWatchedModule(harness.manager, "alpha", harness.loaderContext);

    expect(calls).to.deep.equal([
      "load",
      "destroy-old",
      "replace",
      "associate",
      "construct",
      "start",
    ]);
    expect(construct.calledOnce).to.equal(true);
    expect(start.calledOnce).to.equal(true);
  });

  it("keeps the old module installed when its destroy fails", async () => {
    const harness = createReloadHarness();
    harness.oldModule.start.callsFake(async () => {
      harness.oldModule.state = ModuleState.Active;
    });
    harness.oldModule.destroy.callsFake(async () => {
      harness.oldModule.state = ModuleState.Constructed;
      throw new Error("destroy-old");
    });

    const thrown = await reloadFailure(harness);

    expect(thrown).to.be.instanceOf(AggregateError);
    expect(harness.entry.module).to.equal(harness.oldModule);
    expect(harness.manager.replaceLoadedModule.called).to.equal(false);
    expect(harness.manager.unrequireModuleFiles.called).to.equal(false);
    expect(harness.oldModule.start.calledOnce).to.equal(true);
    expect(harness.oldModule.state).to.equal("active");
  });

  it("leaves a stopped safe state when replacement installation fails", async () => {
    const harness = createReloadHarness();
    harness.manager.replaceLoadedModule.returns(undefined);

    const thrown = await reloadFailure(harness);

    expect(thrown).to.be.instanceOf(AggregateError);
    expect(harness.oldModule.destroy.calledOnce).to.equal(true);
    expect(harness.entry.module).to.equal(harness.oldModule);
    expect(harness.oldModule.state).to.equal("loaded");
  });

  it("cleans the replacement when association fails", async () => {
    const harness = createReloadHarness();
    harness.manager.refreshAssociations.throws(new Error("associate"));
    const destroy = sinon.stub(Module.prototype, "destroy").resolves();

    const thrown = await reloadFailure(harness);

    expect(thrown).to.be.instanceOf(AggregateError);
    expect(harness.entry.module).to.not.equal(harness.oldModule);
    expect(destroy.calledOnce).to.equal(true);
  });

  it("cleans the replacement when construct fails", async () => {
    const harness = createReloadHarness();
    sinon.stub(Module.prototype, "construct").rejects(new Error("construct"));
    const destroy = sinon.stub(Module.prototype, "destroy").resolves();

    const thrown = await reloadFailure(harness);

    expect(thrown).to.be.instanceOf(AggregateError);
    expect(destroy.calledOnce).to.equal(true);
  });

  it("cleans the replacement when start fails", async () => {
    const harness = createReloadHarness();
    sinon.stub(Module.prototype, "construct").resolves();
    sinon.stub(Module.prototype, "start").rejects(new Error("start"));
    const destroy = sinon.stub(Module.prototype, "destroy").resolves();

    const thrown = await reloadFailure(harness);

    expect(thrown).to.be.instanceOf(AggregateError);
    expect(destroy.calledOnce).to.equal(true);
  });

  it("aggregates activation and replacement cleanup failures", async () => {
    const harness = createReloadHarness();
    sinon.stub(Module.prototype, "construct").rejects(new Error("construct"));
    sinon.stub(Module.prototype, "destroy").rejects(new Error("cleanup"));

    const thrown = await reloadFailure(harness);

    assert.ok(thrown instanceof AggregateError);
    expect(thrown.errors).to.have.length(2);
    expect(harness.entry.module).to.not.equal(harness.oldModule);
  });
});
