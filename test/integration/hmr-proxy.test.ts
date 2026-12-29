import fs from "node:fs/promises";
import path from "node:path";

import launch, { type ModuleManager } from "../../src";
import { getActiveShutdownManager } from "../../src/core/runtime";
import { isObject } from "../../src/utils";
import { createProject } from "../helpers/interface-project";
import { readMarker, waitFor } from "../helpers/watch-project";

async function expectRegistryAdd(
  markerPath: string,
  expected: boolean,
): Promise<void> {
  await waitFor(async () => {
    const data = await readMarker(markerPath);
    if (!data) return false;
    try {
      const parsed: unknown = JSON.parse(data);
      return (
        isObject(parsed) &&
        isObject(parsed.skins) &&
        parsed.skins.add === expected
      );
    } catch {
      return false;
    }
  });
}

const interfaceSource = `
const { RegisteringProxy } = require("@antelopejs/interface-core");
exports.Registry = {
  register: new RegisteringProxy(),
};
`;

const providerSource = `
const fs = require("node:fs");
const path = require("node:path");
const { ImplementInterface } = require("@antelopejs/interface-core");
const Iface = require("test-iface");

const markerPath = path.join(__dirname, "..", "marker.json");
const items = new Map();
const write = () => fs.writeFileSync(
  markerPath,
  JSON.stringify(Object.fromEntries(items)),
);

exports.construct = async () => {
  await ImplementInterface(Iface, {
    Registry: {
      register: {
        register: (id, item) => { items.set(id, item); write(); },
        unregister: (id) => { items.delete(id); write(); },
      },
    },
  });
  write();
};
exports.start = () => {};
exports.stop = () => {};
exports.destroy = () => {};
`;

const consumerSource = (add: boolean) => `
const { Registry } = require("test-iface");
Registry.register.register("skins", { add: ${JSON.stringify(add)} });
exports.construct = () => {};
exports.start = () => {};
exports.stop = () => {};
exports.destroy = () => {};
`;

describe("HMR propagates RegisteringProxy changes across module reloads", () => {
  it("unregisters old args and re-registers with new args when the consumer reloads", async function () {
    this.timeout(20000);

    const projectFolder = await createProject(
      [
        { name: "test-iface", files: { "index.js": interfaceSource } },
        {
          name: "provider",
          dependencies: ["test-iface"],
          implementedInterfaces: ["test-iface"],
          files: { "index.js": providerSource },
        },
        {
          name: "consumer",
          dependencies: ["test-iface"],
          files: { "index.js": consumerSource(true) },
        },
      ],
      { provider: {}, consumer: {} },
    );
    const markerPath = path.join(projectFolder, "marker.json");
    const consumerIndex = path.join(projectFolder, "consumer", "index.js");

    let manager: ModuleManager | undefined;
    try {
      manager = await launch(projectFolder, "default", { watch: true });

      await expectRegistryAdd(markerPath, true);

      await fs.writeFile(consumerIndex, consumerSource(false));
      await expectRegistryAdd(markerPath, false);

      await fs.writeFile(consumerIndex, consumerSource(true));
      await expectRegistryAdd(markerPath, true);
    } finally {
      if (manager) {
        await manager.stopAll();
        await manager.destroyAll();
      }
      await getActiveShutdownManager()?.shutdown();
      await fs.rm(projectFolder, { recursive: true, force: true });
    }
  });
});
