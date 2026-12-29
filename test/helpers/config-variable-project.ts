import {
  CORE_INTERFACE_NAME,
  createProject,
  type FixturePackage,
} from "./interface-project";

export interface ConfigVariableGraphOptions {
  /** Body of `api`'s `exports.provide = () => { ... }`. */
  provideBody: string;
  /** Optional `record(event)` expression used by `dms` during construct and interface calls. */
  recordEvent?: string;
  extraPackages?: FixturePackage[];
}

/**
 * Builds the four-module config-variable graph: `api` publishes
 * `API_PUBLIC_BASE_URL`, `dms` reads it via `${@api.API_PUBLIC_BASE_URL}` and
 * implements `iface-frontend`, and `dms-api` awaits `iface-frontend` during
 * construct without reading any config variable itself.
 */
export function createConfigVariableGraphProject(
  options: ConfigVariableGraphOptions,
): Promise<string> {
  const record = options.recordEvent ?? "() => undefined";
  const extraPackages = options.extraPackages ?? [];
  const packages: FixturePackage[] = [
    {
      name: "iface-frontend",
      files: {
        "index.js": `const core = require(${JSON.stringify(CORE_INTERFACE_NAME)});
exports.Frontend = { AddFrontendModule: core.InterfaceFunction() };
`,
      },
    },
    {
      name: "api",
      antelopeJs: { configVars: ["API_PUBLIC_BASE_URL"] },
      files: {
        "index.js": `exports.provide = () => {\n${options.provideBody}\n};\n`,
      },
    },
    {
      name: "dms",
      dependencies: ["iface-frontend"],
      implementedInterfaces: ["iface-frontend"],
      files: {
        "index.js": `const core = require(${JSON.stringify(CORE_INTERFACE_NAME)});
const iface = require("iface-frontend");
const record = ${record};
exports.construct = (config) => {
  record("dms:" + config.apiBaseUrl);
  core.ImplementInterface(iface.Frontend, {
    AddFrontendModule: async (name) => {
      record("added:" + name);
    },
  });
};
`,
      },
    },
    {
      name: "dms-api",
      dependencies: ["iface-frontend"],
      files: {
        "index.js": `const iface = require("iface-frontend");
exports.construct = async () => {
  await iface.Frontend.AddFrontendModule("dms-api");
};
`,
      },
    },
    ...extraPackages,
  ];

  const extraModules = Object.fromEntries(
    extraPackages.map(({ name }) => [name, {}]),
  );

  return createProject(packages, {
    api: {},
    dms: { config: { apiBaseUrl: "${@api.API_PUBLIC_BASE_URL}" } },
    "dms-api": {},
    ...extraModules,
  });
}
