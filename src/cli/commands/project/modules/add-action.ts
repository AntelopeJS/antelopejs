import type {
  AntelopeConfig,
  AntelopeModuleConfig,
  ModuleSource,
} from "@antelopejs/interface-core/config";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

import {
  ConfigLoader,
  TS_CONFIG_FILE,
  type LoadedConfig,
} from "../../../../core/config";
import type { DownloaderRegistry } from "../../../../core/downloaders";
import { NodeFileSystem } from "../../../../core/filesystem";
import {
  fetchLatestVersion,
  ModuleLockStore,
  reportRecordedLocks,
  toFloatingSpec,
  validateVersionSpec,
  type ModuleCache,
} from "../../../../core/modules";
import {
  CliError,
  FAILURE_EXIT_CODE,
  getProcessPalette,
  getProcessTasks,
  getProcessUi,
  pluralize,
  reportFailure,
  type NextStep,
  type TaskHandle,
} from "../../../../core/output";
import { writeConfig } from "../../../common";
import { scopedCommand } from "../../shared/next-steps";
import {
  type ProjectContext,
  resolveProjectContext,
} from "../../shared/project-command";
import { isObject, isString } from "../../../../utils";
import { createModuleRegistry, openModuleCache } from "./module-locks";

const LOCAL_MODULE_WATCH_DIRS = ["src"];
const LOCAL_MODULE_BUILD_COMMAND = ["npx tsc"];
const INSTALL_COMMAND = "ajs project modules install";
const INSTALL_DESCRIPTION = "resolve the interfaces they need";

interface AddOptions {
  mode: string;
  project: string;
  env?: string;
  ignoreCache?: boolean;
  /**
   * The source an interface repository declares for a module, by the argument
   * that names the module. Its fields win over those the argument gives.
   */
  declaredSources?: ReadonlyMap<string, ModuleSource>;
}

/** A module entry a source handler resolves, with the source it resolved. */
interface ResolvedModuleConfig extends AntelopeModuleConfig {
  source: NonNullable<AntelopeModuleConfig["source"]>;
}

type ModuleEntry = [string, ResolvedModuleConfig | string];

export const handlers = new Map<
  string,
  (module: string, options: AddOptions) => Promise<ModuleEntry>
>();

export interface AddCommandResult {
  added: string[];
  skipped: string[];
  failed: string[];
}

type AddStatus = keyof AddCommandResult;

type ModuleAddOutcome =
  | {
      status: "added";
      moduleName: string;
      moduleConfig: AntelopeModuleConfig | string;
    }
  | { status: Exclude<AddStatus, "added">; moduleName: string };

interface AddContext {
  options: AddOptions;
  registry: DownloaderRegistry;
  cache: ModuleCache;
  existingModules: LoadedConfig["modules"];
  /** The entries of the configuration file, the disabled ones included. */
  declaredModules: NonNullable<AntelopeConfig["modules"]>;
}

interface SourceReference {
  version?: string;
  remote?: string;
  path?: string;
}

function sourceReference(moduleConfig: ResolvedModuleConfig | string): string {
  if (isString(moduleConfig)) {
    return moduleConfig;
  }
  const source: SourceReference = moduleConfig.source;
  return source.version ?? source.remote ?? source.path ?? "";
}

async function createAddContext(
  options: AddOptions,
  { config, environment, environmentConfig }: ProjectContext,
  locks: ModuleLockStore,
): Promise<AddContext> {
  const loader = new ConfigLoader(new NodeFileSystem());
  const antelopeConfig = await loader.load(options.project, environment);
  return {
    options,
    registry: createModuleRegistry(locks, "record"),
    cache: await openModuleCache(options.project, antelopeConfig),
    existingModules: antelopeConfig.modules,
    declaredModules: { ...config.modules, ...environmentConfig.modules },
  };
}

async function resolveModule(
  module: string,
  options: AddOptions,
): Promise<ModuleEntry> {
  const handler = handlers.get(options.mode);
  if (!handler) {
    throw new CliError({ title: `Unknown module source '${options.mode}'` });
  }
  const [name, entry] = await handler(module, options);
  if (isString(entry)) {
    return [name, entry];
  }
  const declared = Object.fromEntries(
    Object.entries(options.declaredSources?.get(module) ?? {}).filter(
      ([, value]) => value !== undefined,
    ),
  );
  return [
    name,
    { ...entry, source: Object.assign({}, entry.source, declared) },
  ];
}

async function downloadModule(
  context: AddContext,
  moduleName: string,
  moduleConfig: ResolvedModuleConfig | string,
): Promise<void> {
  if (isString(moduleConfig)) {
    return;
  }
  const { source } = moduleConfig;
  if (!context.registry.getLoaderIdentifier(source)) {
    return;
  }
  const [manifest] = await context.registry.load(
    context.options.project,
    context.cache,
    { ...source, id: moduleName },
  );
  const defaultConfig = manifest?.manifest.antelopeJs?.defaultConfig;
  if (defaultConfig) {
    moduleConfig.config = defaultConfig;
  }
}

async function addResolvedModule(
  context: AddContext,
  [moduleName, moduleConfig]: ModuleEntry,
  task: TaskHandle,
): Promise<ModuleAddOutcome> {
  const palette = getProcessPalette();
  const name = palette.bold(moduleName);
  if (Object.hasOwn(context.existingModules, moduleName)) {
    task.skip(`Skipped ${name}: already in the project`);
    return { status: "skipped", moduleName };
  }
  if (Object.hasOwn(context.declaredModules, moduleName)) {
    task.skip(`Skipped ${name}: already in the project, but disabled`);
    return { status: "skipped", moduleName };
  }
  task.update(`Downloading ${name}`);
  await downloadModule(context, moduleName, moduleConfig);
  task.succeed(`Added ${name} ${palette.dim(sourceReference(moduleConfig))}`);
  return { status: "added", moduleName, moduleConfig };
}

/**
 * Adds one module as one task: resolve, skip when already present,
 * download. A failure is reported once, with what / why / fix.
 */
async function addModule(
  module: string,
  context: AddContext,
): Promise<ModuleAddOutcome> {
  const task = getProcessTasks().start(
    `Adding ${getProcessPalette().bold(module)}`,
  );
  let moduleName = module;
  try {
    const entry = await resolveModule(module, context.options);
    moduleName = entry[0];
    return await addResolvedModule(context, entry, task);
  } catch (err: unknown) {
    task.dismiss();
    reportFailure(err);
    return { status: "failed", moduleName };
  }
}

function groupOutcomes(outcomes: ModuleAddOutcome[]): AddCommandResult {
  const result: AddCommandResult = { added: [], skipped: [], failed: [] };
  outcomes.forEach((outcome) =>
    result[outcome.status].push(outcome.moduleName),
  );
  return result;
}

/**
 * Adds modules to the project configuration, one line per module, and
 * writes the configuration when at least one was added. Prints no summary,
 * so other commands can add modules as one of their steps. The module locks
 * it records stay in `locks` for the caller to report.
 */
export async function addModules(
  modules: string[],
  options: AddOptions,
  locks = new ModuleLockStore(path.resolve(options.project)),
): Promise<AddCommandResult> {
  const addOptions = { ...options, project: path.resolve(options.project) };
  const project = await resolveProjectContext(addOptions.project, options.env);
  const { config, environmentConfig } = project;
  const context = await createAddContext(addOptions, project, locks);
  const outcomes = await Promise.all(
    modules.map((module) => addModule(module, context)),
  );
  const envModules = (environmentConfig.modules ??= {});
  for (const outcome of outcomes) {
    if (outcome.status === "added") {
      envModules[outcome.moduleName] = outcome.moduleConfig;
    }
  }
  const result = groupOutcomes(outcomes);
  if (result.failed.length > 0) {
    process.exitCode = FAILURE_EXIT_CODE;
  }
  if (result.added.length > 0) {
    await writeConfig(addOptions.project, config);
  }
  return result;
}

function addHeadline(result: AddCommandResult): string {
  const { added, skipped, failed } = result;
  if (skipped.length === 0 && failed.length === 0) {
    return `${pluralize(added.length, "module")} added to ${TS_CONFIG_FILE}`;
  }
  const counts = Object.entries(result)
    .filter(([, names]) => names.length > 0)
    .map(([status, names]) => `${names.length} ${status}`)
    .join(", ");
  const change = added.length > 0 ? "updated" : "unchanged";
  return `${counts}${getProcessUi().symbols.separator}${TS_CONFIG_FILE} ${change}`;
}

function addNextSteps(
  result: AddCommandResult,
  options: AddOptions,
): NextStep[] {
  if (result.added.length === 0) {
    return [];
  }
  return [
    {
      command: scopedCommand(INSTALL_COMMAND, options),
      description: INSTALL_DESCRIPTION,
    },
  ];
}

export async function projectModulesAddCommand(
  modules: string[],
  options: AddOptions,
): Promise<AddCommandResult | undefined> {
  const startedAt = Date.now();
  const locks = new ModuleLockStore(path.resolve(options.project));
  const result = await addModules(modules, options, locks);
  reportRecordedLocks(locks);
  getProcessUi().summary({
    headline: addHeadline(result),
    durationMs: Date.now() - startedAt,
    nextSteps: addNextSteps(result, options),
  });
  return result;
}

function ensure(condition: unknown, title: string): asserts condition {
  if (!condition) {
    throw new CliError({ title });
  }
}

handlers.set("package", async (module) => {
  const m = module.match(/^(.+?)(?:@(.*))?$/);
  ensure(
    m,
    `Invalid npm module format: '${module}'. Use <name>@<version>, <name>version or <name>`,
  );
  const [, name, version] = m;
  if (version) {
    await validateVersionSpec(name, version);
  }
  const resolvedVersion = version
    ? version
    : toFloatingSpec(await fetchLatestVersion(name));
  return [
    name,
    {
      source: {
        type: "package",
        package: name,
        version: resolvedVersion,
      },
    },
  ];
});

handlers.set("git", async (module) => {
  ensure(
    module.includes("://") || module.includes("@"),
    `Invalid git URL format: '${module}'`,
  );
  return [
    path.basename(module, ".git"),
    {
      source: {
        type: "git",
        remote: module,
      },
    },
  ];
});

handlers.set("local", async (module, options) => {
  const resolvedModulePath = path.isAbsolute(module)
    ? path.resolve(module)
    : path.resolve(path.join(options.project, module));

  ensure(
    (await stat(resolvedModulePath)).isDirectory(),
    `Path '${module}' is not a directory`,
  );
  const packagePath = path.join(resolvedModulePath, "package.json");
  ensure(
    (await stat(packagePath)).isFile(),
    `No package.json found in '${module}'`,
  );

  const info: unknown = JSON.parse((await readFile(packagePath)).toString());
  const name = isObject(info) ? info.name : undefined;
  ensure(
    info !== null && (name === undefined || isString(name)),
    `No package name found in the package.json of '${module}'`,
  );

  return [
    name || path.basename(resolvedModulePath),
    {
      source: {
        type: "local",
        path: path.relative(options.project, resolvedModulePath) || ".",
        watchDir: LOCAL_MODULE_WATCH_DIRS,
        installCommand: LOCAL_MODULE_BUILD_COMMAND,
        reloadCommand: LOCAL_MODULE_BUILD_COMMAND,
      },
    },
  ];
});

handlers.set("dir", async (module, options) => {
  const resolvedFolderPath = path.isAbsolute(module)
    ? path.resolve(module)
    : path.resolve(path.join(options.project, module));
  ensure(
    (await stat(resolvedFolderPath)).isDirectory(),
    `Path '${module}' is not a directory`,
  );
  return [
    `:${resolvedFolderPath}`,
    {
      source: {
        type: "local-folder",
        path: path.relative(options.project, resolvedFolderPath) || ".",
        watchDir: LOCAL_MODULE_WATCH_DIRS,
        installCommand: LOCAL_MODULE_BUILD_COMMAND,
        reloadCommand: LOCAL_MODULE_BUILD_COMMAND,
      },
    },
  ];
});
