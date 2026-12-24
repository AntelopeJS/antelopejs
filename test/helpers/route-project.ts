import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as ts from "typescript";

const CORE_INTERFACE = "@antelopejs/interface-core";
const API_INTERFACE = "@antelopejs/interface-api";
const AUTH_INTERFACE = "@antelopejs/interface-auth";
const SOURCE_FILE = "routes.ts";
const ENTRY_TS_NODE_SKIPS = "dist/routes.compiled";

const AUTH_INTERFACE_STAND_IN = `
const { SetParameterProvider } = require("${API_INTERFACE}");
const marks = new Map();
const providers = new WeakSet();
exports.PublicRoute = (reason) => (target, key) => {
  marks.set(key ? target[key] : target, { reason });
};
exports.GetPublicRoute = ({ callback, controller }) =>
  marks.get(callback) ?? marks.get(controller);
exports.IsAuthProvider = (provider) => providers.has(provider);
exports.TokenAuth = (authenticate) => (target, key, index) => {
  const provider = () => authenticate();
  providers.add(provider);
  SetParameterProvider(target, key, index, provider);
};
`;

const BACKEND_SOURCE = "exports.construct = () => {};";

const ROUTE_IMPORTS = `import { Controller, Get, HTTPResult, Parameter, Post, SetParameterProvider } from "${API_INTERFACE}"; import { PublicRoute, TokenAuth } from "${AUTH_INTERFACE}";`;

export interface RouteModule {
  folderInProject: string;
  controllers: string;
}

async function linkPackage(folder: string, name: string, target: string) {
  const link = path.join(folder, "node_modules", name);
  await fs.mkdir(path.dirname(link), { recursive: true });
  await fs.symlink(target, link, "junction");
}

function installedPackage(name: string): string {
  return path.dirname(require.resolve(`${name}/package.json`));
}

interface FixtureManifest {
  name: string;
  version: string;
  main: string;
  dependencies?: Record<string, string>;
  antelopeJs?: { implements: string[] };
}

async function writePackage(
  folder: string,
  files: Record<string, string>,
  manifest: FixtureManifest,
) {
  const written = { "package.json": JSON.stringify(manifest), ...files };
  for (const [file, content] of Object.entries(written)) {
    await fs.mkdir(path.dirname(path.join(folder, file)), { recursive: true });
    await fs.writeFile(path.join(folder, file), content);
  }
  await linkPackage(folder, CORE_INTERFACE, installedPackage(CORE_INTERFACE));
  await linkPackage(folder, API_INTERFACE, installedPackage(API_INTERFACE));
}

function compile(source: string) {
  const { outputText, sourceMapText = "" } = ts.transpileModule(source, {
    fileName: SOURCE_FILE,
    compilerOptions: {
      experimentalDecorators: true,
      module: ts.ModuleKind.CommonJS,
      sourceMap: true,
      target: ts.ScriptTarget.ES2021,
    },
  });
  const map = sourceMapText.replace(`"${SOURCE_FILE}"`, `"../src/routes.ts"`);
  return {
    [`src/${SOURCE_FILE}`]: source,
    [ENTRY_TS_NODE_SKIPS]: outputText,
    "dist/routes.js.map": map,
  };
}

export async function createRouteProject(
  modules: Record<string, RouteModule>,
): Promise<string> {
  const project = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "ajs-routes-")),
  );
  const authFolder = path.join(project, "interface-auth");
  await writePackage(
    authFolder,
    { "index.js": AUTH_INTERFACE_STAND_IN },
    { name: AUTH_INTERFACE, version: "0.3.0", main: "index.js" },
  );
  const interfaces = { [API_INTERFACE]: "*", [AUTH_INTERFACE]: "*" };
  const backend = path.join(project, "backend");
  await writePackage(
    backend,
    { "index.js": BACKEND_SOURCE },
    {
      name: "backend",
      version: "1.0.0",
      main: "index.js",
      dependencies: interfaces,
      antelopeJs: { implements: Object.keys(interfaces) },
    },
  );
  await linkPackage(backend, AUTH_INTERFACE, authFolder);
  for (const [id, { folderInProject, controllers }] of Object.entries(
    modules,
  )) {
    const target = path.join(project, folderInProject);
    await writePackage(target, compile(`${ROUTE_IMPORTS}\n${controllers}`), {
      name: id,
      version: "1.0.0",
      main: ENTRY_TS_NODE_SKIPS,
      dependencies: interfaces,
    });
    await linkPackage(target, AUTH_INTERFACE, authFolder);
  }
  const sources = Object.fromEntries(
    [["backend", "backend"]]
      .concat(
        Object.entries(modules).map(([id, module]) => [
          id,
          module.folderInProject,
        ]),
      )
      .map(([id, folder]) => [
        id,
        { source: { type: "local", path: `./${folder}` } },
      ]),
  );
  await fs.writeFile(
    path.join(project, "antelope.config.ts"),
    `export default ${JSON.stringify({ name: "routes", modules: sources })};\n`,
  );
  return project;
}
