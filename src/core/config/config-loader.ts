import type {
  AntelopeConfig,
  AntelopeModuleConfig,
} from "@antelopejs/interface-core/config";

import type { IFileSystem } from "../../types";
import {
  isFunction,
  isObject,
  isObjectOrNull,
  isParsedJson,
  isString,
  mergeDeep,
  type ParsedJson,
} from "../../utils";
import {
  assertLoadedConfig,
  decodeOverride,
  type LoadedConfig,
} from "./config-fields";
import {
  ConfigParser,
  type DraftModuleConfig,
  type OverrideReader,
  readProcessEnv,
} from "./config-parser";
import type { ModuleEntryConfig } from "./module-entry";
import {
  DEFAULT_CACHE_DIR,
  findConfigPath,
  getModuleConfigPath,
} from "./config-paths";
import * as tsConfigFile from "./ts-config-file";

const BYTE_ORDER_MARK = /^\uFEFF/;

export type { LoadedConfig } from "./config-fields";

/**
 * `entry` as an object that merging `change` into keeps the right version of:
 * its own when it is a version string, and the version of `change` when that
 * gives one for the package source it inherits.
 */
function toMergeableModule(
  entry: string | AntelopeModuleConfig,
  change: string | AntelopeModuleConfig | undefined,
): string | AntelopeModuleConfig {
  if (!change || isString(change)) {
    return entry;
  }
  if (isString(entry)) {
    return { version: entry };
  }
  const { version, source } = change;
  return version && !source && entry.source?.type === "package"
    ? { ...entry, source: { ...entry.source, version } }
    : entry;
}

/** `config` with its modules ready to merge those of `environment` into. */
function withMergeableModules(
  config: AntelopeConfig,
  environment: Partial<AntelopeConfig>,
): AntelopeConfig {
  const { modules } = config;
  const changes = new Map(Object.entries(environment.modules ?? {}));
  if (!modules) {
    return config;
  }
  return {
    ...config,
    modules: Object.fromEntries(
      Object.entries(modules).map(([name, entry]) => [
        name,
        toMergeableModule(entry, changes.get(name)),
      ]),
    ),
  };
}

function findEnvironment(
  { environments }: AntelopeConfig,
  name: string | undefined,
): Partial<AntelopeConfig> | undefined {
  return name && environments && Object.hasOwn(environments, name)
    ? environments[name]
    : undefined;
}

/**
 * A warning for each version `environment` gives a module that loads from
 * another source than a package: such a source has no version to replace.
 */
function ignoredVersionWarnings(
  name: string,
  environment: Partial<AntelopeConfig>,
  { modules = {} }: AntelopeConfig,
): string[] {
  return Object.entries(environment.modules ?? {}).flatMap(([id, change]) => {
    const entry: string | ModuleEntryConfig = modules[id];
    if (isString(change) || !change.version || isString(entry)) {
      return [];
    }
    const type = entry.source?.type ?? "package";
    return type === "package" || entry.disabled
      ? []
      : `Environment '${name}' sets version '${change.version}' of module '${id}', which is ignored: the module has a '${type}' source, and only a 'package' source has a version. Remove the version, or give the module a 'package' source in that environment.`;
  });
}

/** The texts of a variable mapped to `disabled` that leave a module enabled. */
const KEPT_ENABLED = new Set<string | undefined>([undefined, "false"]);

interface OverrideScope {
  /** The modules of the selected environment, the disabled ones included. */
  modules: Record<string, string | ModuleEntryConfig>;
  /** Those of them that load. */
  loaded: Record<string, DraftModuleConfig>;
  /** The modules any environment declares. */
  declaredNames: ReadonlySet<string>;
  variables: OverrideReader;
}

/**
 * The configuration path that variable `name` sets when it is mapped to
 * `path`: none for a module that the selected environment does not load.
 */
function reachedPaths(
  name: string,
  path: string,
  { modules, loaded, declaredNames, variables }: OverrideScope,
): string[] {
  const [root, id, field] = path.split(".");
  if (root === "modules" && Object.hasOwn(loaded, id)) {
    if (field === "disabled" && !KEPT_ENABLED.has(variables(name, path))) {
      throw new Error(
        `Environment variable '${name}' overrides '${path}', but the environment cannot disable a module. Set 'disabled: true' in the configuration file.`,
      );
    }
    const isPackageVersion =
      path === `modules.${id}.version` && loaded[id].source?.type === "package";
    return [isPackageVersion ? `modules.${id}.source.version` : path];
  }
  if (root !== "modules" || !declaredNames.has(id)) {
    return [path];
  }
  if (
    field === "disabled" &&
    Object.hasOwn(modules, id) &&
    variables(name, path) !== undefined
  ) {
    throw new Error(
      `Environment variable '${name}' overrides '${path}', but the environment cannot enable a disabled module. Remove 'disabled: true' from the configuration file.`,
    );
  }
  return [];
}

function parseJsonFile(filePath: string, content: string): ParsedJson {
  try {
    const parsed: unknown = JSON.parse(content.replace(BYTE_ORDER_MARK, ""));
    return isParsedJson(parsed) ? parsed : {};
  } catch (cause) {
    throw new Error(
      `${filePath} is not valid JSON: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
  }
}

export class ConfigLoader {
  private parser = new ConfigParser();

  constructor(private fs: IFileSystem) {}

  /**
   * Resolves the project configuration for `environment`, with the
   * `envOverrides` it declares read through `variables`. Calls `warn` for
   * each module version of the environment that is ignored.
   */
  async load(
    projectFolder: string,
    environment?: string,
    configPath?: string,
    variables: OverrideReader = readProcessEnv,
    warn: (warning: string) => void = () => {},
  ): Promise<LoadedConfig> {
    const rawConfig = await this.loadConfigSource(
      projectFolder,
      environment,
      configPath,
    );

    let config = { ...rawConfig };
    const environmentConfig = findEnvironment(rawConfig, environment);
    if (environment && environmentConfig) {
      config = mergeDeep(
        withMergeableModules(config, environmentConfig),
        environmentConfig,
      );
      ignoredVersionWarnings(environment, environmentConfig, config).forEach(
        (warning) => warn(warning),
      );
    }

    config.cacheFolder = config.cacheFolder ?? DEFAULT_CACHE_DIR;

    const modules = config.modules ?? {};
    const expandedModules = this.parser.expandModuleShorthand(modules);

    for (const moduleName of Object.keys(expandedModules)) {
      const moduleConfigPath = getModuleConfigPath(projectFolder, moduleName);
      if (await this.fs.exists(moduleConfigPath)) {
        const moduleConfig = await this.loadJsonFile(moduleConfigPath);
        const declared = expandedModules[moduleName].config;
        const target =
          isObjectOrNull(declared) || isFunction(declared)
            ? (declared ?? {})
            : Object.fromEntries(
                isString(declared) ? declared.split("").entries() : [],
              );
        expandedModules[moduleName].config = mergeDeep(target, moduleConfig);
      }
    }

    const envOverrides = config.envOverrides ?? {};
    const scope: OverrideScope = {
      modules,
      loaded: expandedModules,
      declaredNames: new Set(
        [rawConfig, ...Object.values(rawConfig.environments ?? {})].flatMap(
          (declaring) => Object.keys(declaring.modules ?? {}),
        ),
      ),
      variables,
    };
    const appliedOverrides = Object.fromEntries(
      Object.entries(envOverrides).map(([name, paths]) => [
        name,
        [paths].flat().flatMap((path) => reachedPaths(name, path, scope)),
      ]),
    );
    const loaded = { ...config, modules: expandedModules };
    const intoTemplates = new Set(
      Object.values(appliedOverrides)
        .flat()
        .filter((path) => this.parser.goesIntoTemplate(loaded, path)),
    );
    const overridden = this.parser.applyEnvOverrides(
      loaded,
      appliedOverrides,
      decodeOverride,
      (name, path) =>
        intoTemplates.has(path) ? undefined : variables(name, path),
    );
    const fields = isObject(overridden) ? overridden : {};

    const processed = this.parser.processTemplates({
      name: fields.name,
      cacheFolder: fields.cacheFolder,
      modules: fields.modules,
      logging: fields.logging,
      envOverrides: envOverrides,
    });
    const resolved: unknown = isObject(processed)
      ? { ...processed, test: fields.test }
      : processed;
    assertLoadedConfig(resolved, {
      name: config.name,
      cacheFolder: config.cacheFolder,
      modules: expandedModules,
      logging: config.logging,
      envOverrides,
      test: config.test,
    });
    if (intoTemplates.size === 0) {
      return resolved;
    }

    const completed = this.parser.applyEnvOverrides(
      resolved,
      appliedOverrides,
      decodeOverride,
      (name, path) =>
        intoTemplates.has(path) ? variables(name, path) : undefined,
    );
    assertLoadedConfig(completed, resolved);

    return completed;
  }

  private async loadConfigSource(
    projectFolder: string,
    environment?: string,
    configPath?: string,
  ): Promise<AntelopeConfig> {
    const resolvedPath =
      configPath ?? (await findConfigPath(projectFolder, this.fs));
    return tsConfigFile.loadTsConfigFile(resolvedPath, environment, true);
  }

  /**
   * Reads a module's `antelope.<module>.json` file as the entries to merge
   * into its configuration. An object contributes its own keys, a string or an
   * array its index keys, and `null`, a number or a boolean nothing, as the
   * historic merge of the parsed value did.
   */
  private async loadJsonFile(
    filePath: string,
  ): Promise<Record<string, ParsedJson>> {
    const content = await this.fs.readFileString(filePath);
    const parsed = parseJsonFile(filePath, content);
    return Object.fromEntries(Object.entries(parsed ?? {}));
  }
}
