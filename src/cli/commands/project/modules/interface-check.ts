import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { eq, valid } from "semver";

import {
  interfaceRangesModule,
  type ProjectInterfaceCheck,
} from "../../../../core/build";
import { ConfigLoader, type LoadedConfig } from "../../../../core/config";
import { NodeFileSystem } from "../../../../core/filesystem";
import {
  type DependencyBump,
  type InterfaceBump,
  type RangeBump,
  type RelockBump,
} from "../../../../core/modules";
import {
  CliError,
  type CliProblem,
  displayPath,
  ExecuteCMD,
  getProcessUi,
  getUpdatePackagesPlan,
  type InterfaceRangeConflict,
  InterfaceResolutionError,
  runTask,
  type UnresolvedInterfaceDependency,
  UnresolvedInterfacesError,
} from "../../../../core/output";
import { resolvePackage } from "../../../../utils";
import { scopedCommand } from "../../shared/next-steps";
import { moduleCachePath, refreshModuleLocks } from "./module-locks";

/** How a modules command checks the interface packages of the project. */
export interface InterfaceCheckOptions {
  project: string;
  env?: string;
  environments: string[];
  /** The command that runs the check, suggested again with `--fix`. */
  command: string;
  /** Applies the bumps, then checks again. */
  fix?: boolean;
  /**
   * Whether the first check runs the install commands of local modules;
   * `true` by default. A caller that just ran them for the only environment it
   * checks turns it off: an environment can override them, so a check of
   * several environments runs each one's again. The check after `fix` always
   * runs them, since the bumps changed the modules.
   */
  installCommands?: boolean;
  /**
   * Fails on a required interface that no loaded module implements, as a
   * launch does.
   */
  requireProviders?: boolean;
}

const FIX_FLAG = "--fix";
const UPDATE_COMMAND = "ajs project modules update";
const BUMP_TITLE = "Interface packages need a newer copy";
const UNREACHED_TITLE = "The fix did not install the newer interface copy";
const UNREACHED_REASON =
  "The dependencies were resolved again, and these modules still hold an older copy than the one every module accepts:";
const BUMP_REASON =
  "Every module accepts a newer installed copy than the one a launch would share, and the launch fails until each module below gets it:";

/** A bump with the first checked environment that needs it. */
type EnvironmentBump = InterfaceBump & { environment: string };

function bumpKey(bump: InterfaceBump): string {
  return JSON.stringify([
    bump.kind,
    bump.moduleId,
    bump.packageName,
    bump.kind === "relock" ? bump.source : bump.folder,
  ]);
}

function conflictKey(conflict: InterfaceRangeConflict): string {
  return JSON.stringify([
    conflict.moduleId,
    conflict.packageName,
    conflict.range,
    conflict.canonical.root,
  ]);
}

interface EnvironmentsCheck extends ProjectInterfaceCheck {
  bumps: EnvironmentBump[];
}

async function checkEnvironments({
  project,
  environments,
  installCommands,
}: InterfaceCheckOptions): Promise<EnvironmentsCheck> {
  const unresolved: UnresolvedInterfaceDependency[] = [];
  const conflicts = new Map<string, InterfaceRangeConflict>();
  const bumps = new Map<string, EnvironmentBump>();
  for (const env of environments) {
    const found = await runTask(
      `Checking interface versions in ${env}`,
      () =>
        interfaceRangesModule.checkProjectInterfaces(project, env, {
          installCommands,
        }),
      { done: `Checked interface versions in ${env}` },
    );
    unresolved.push(...found.unresolved);
    found.conflicts.forEach((conflict) =>
      conflicts.set(conflictKey(conflict), conflict),
    );
    for (const bump of found.bumps) {
      const key = bumpKey(bump);
      const environment = bumps.get(key)?.environment ?? env;
      bumps.set(key, { ...bump, environment });
    }
  }
  return {
    unresolved,
    conflicts: [...conflicts.values()],
    bumps: [...bumps.values()],
  };
}

function requiredByText(bump: InterfaceBump): string {
  return bump.requiredBy.length > 0
    ? `required by ${bump.requiredBy.join(", ")}`
    : `to match the shared copy ${bump.target}`;
}

function manifestPath(folder: string): string {
  return displayPath(path.join(folder, "package.json"));
}

/** One line naming a bump: the module, the package and the exact change. */
function describeBump(bump: InterfaceBump): string {
  if (bump.kind === "range") {
    return `${bump.packageName}: ${bump.from} in ${manifestPath(bump.folder)} admits ${bump.target}, updating it there gives it, ${requiredByText(bump)}`;
  }
  if (bump.kind === "dependency") {
    return `${bump.moduleId} installs ${bump.packageName} ${bump.current} from the ${bump.dependency} dependency; ${bump.target} is ${requiredByText(bump)}`;
  }
  return `${bump.moduleId} installs ${bump.packageName} ${bump.current}; resolving its dependencies again gives ${bump.target}, ${requiredByText(bump)}`;
}

function fixHint(options: InterfaceCheckOptions): string {
  return `Run ${scopedCommand(`${options.command} ${FIX_FLAG}`, options)} to apply the changes`;
}

/**
 * The bumps `--fix` applies: never a package.json under `node_modules`, and
 * never a range edit for a bump no launch needs, whose declared floor stays as
 * its author chose it.
 */
function isFixable(
  bump: EnvironmentBump,
): bump is Exclude<EnvironmentBump, DependencyBump> {
  return bump.kind === "relock" || (bump.kind === "range" && bump.required);
}

function dependencyFix(bump: DependencyBump): string {
  const manifest = manifestPath(bump.project);
  return `Raise ${bump.dependency} in ${manifest} to a release that depends on ${bump.packageName} ${bump.target}, then install the dependencies of ${path.dirname(manifest)} again`;
}

function bumpFixes(
  bumps: EnvironmentBump[],
  options: InterfaceCheckOptions,
): string[] {
  const updates = bumps
    .filter((bump) => bump.kind === "relock")
    .map(({ moduleId, environment }) =>
      scopedCommand(`${UPDATE_COMMAND} ${moduleId}`, {
        ...options,
        env: environment,
      }),
    );
  const dependencies = bumps.filter(
    (bump): bump is EnvironmentBump & DependencyBump =>
      bump.kind === "dependency",
  );
  return [
    ...(bumps.some(isFixable) ? [fixHint(options)] : []),
    ...new Set(updates.map((command) => `Or run ${command}`)),
    ...new Set(dependencies.map(dependencyFix)),
  ];
}

/**
 * Moves each bumped package of the module in `folder` to exactly its target
 * with one targeted update, since a plain install keeps a copy its lockfile
 * already satisfies and an update to the newest copy of the range can pass the
 * target. package.json is left byte for byte as it was.
 */
async function applyRangeBumps(folder: string, bumps: RangeBump[]) {
  const plan = await getUpdatePackagesPlan(
    folder,
    bumps.map(({ packageName, target }) => ({
      name: packageName,
      version: target,
    })),
  );
  const manifest = path.join(folder, "package.json");
  const original = await readFile(manifest);
  try {
    await runTask(
      `Updating ${bumps.map(({ packageName }) => packageName).join(", ")} in ${displayPath(folder)}`,
      () => ExecuteCMD(plan.update, { cwd: folder }),
      { done: `Updated the interface packages in ${displayPath(folder)}` },
    );
  } finally {
    if (!(await readFile(manifest)).equals(original)) {
      await writeFile(manifest, original);
    }
  }
  const { relock } = plan;
  if (relock) {
    await runTask(
      `Updating the lockfile of ${displayPath(folder)}`,
      () => ExecuteCMD(relock, { cwd: folder }),
      { done: `Updated the lockfile of ${displayPath(folder)}` },
    );
  }
  bumps.forEach(ensureTargetInstalled);
}

/**
 * Checks that the update after a range bump left the module on exactly the
 * target copy: a package manager skips an optional dependency it cannot fetch,
 * a check of a module without a copy finds nothing, and a copy above the
 * target is not the one the other modules were checked against.
 *
 * @throws CliError naming the module, the package and the copy it got.
 */
function ensureTargetInstalled(bump: RangeBump): void {
  const installed = valid(
    resolvePackage(bump.packageName, bump.folder)?.version,
  );
  if (installed && eq(installed, bump.target)) {
    return;
  }
  throw new CliError({
    title: `Could not install ${bump.packageName} ${bump.target} for ${bump.moduleId}`,
    reason: `${manifestPath(bump.folder)} still declares ${bump.from}, which admits ${bump.target}, but the update did not land on it: its dependencies hold ${installed ?? "no copy"} of ${bump.packageName}.`,
    fixes: [
      `Look in ${displayPath(bump.folder)} for what keeps ${bump.packageName} on ${installed ?? "no copy"}: an override or resolution, a lockfile another package manager owns, a registry that does not serve ${bump.target}, or a failed install in the output above`,
    ],
  });
}

/** One loaded configuration for each module cache the environments use. */
async function configsByCache({
  project,
  environments,
}: InterfaceCheckOptions): Promise<LoadedConfig[]> {
  const loader = new ConfigLoader(new NodeFileSystem());
  const configs = new Map<string, LoadedConfig>();
  for (const env of environments) {
    const config = await loader.load(project, env);
    configs.set(moduleCachePath(project, config), config);
  }
  return [...configs.values()];
}

async function applyBumps(
  bumps: Exclude<InterfaceBump, DependencyBump>[],
  options: InterfaceCheckOptions,
): Promise<void> {
  const ranges = new Map<string, RangeBump[]>();
  const relocks = new Map<string, RelockBump>();
  for (const bump of bumps) {
    if (bump.kind === "range") {
      ranges.set(bump.folder, [...(ranges.get(bump.folder) ?? []), bump]);
    } else {
      relocks.set(JSON.stringify([bump.moduleId, bump.source]), bump);
    }
  }
  for (const [folder, folderBumps] of ranges) {
    await applyRangeBumps(folder, folderBumps);
  }
  const relocked = [...relocks.values()].map(({ moduleId, source }) => ({
    id: moduleId,
    source,
  }));
  for (const config of await configsByCache(options)) {
    await refreshModuleLocks(options.project, config, relocked);
  }
}

function warnDrift(bumps: EnvironmentBump[], options: InterfaceCheckOptions) {
  if (bumps.length === 0) {
    return;
  }
  getProcessUi().message(
    "warn",
    "Modules compile against an older interface copy than the shared one:",
    {
      details: [...bumps.map(describeBump), ...bumpFixes(bumps, options)],
    },
  );
}

function unreachedFixes(
  bump: EnvironmentBump,
  options: InterfaceCheckOptions,
): string[] {
  if (bump.kind === "dependency") {
    return [dependencyFix(bump)];
  }
  const registry = `Check that the registry serves ${bump.packageName} ${bump.target} to ${bump.moduleId}`;
  if (bump.kind === "range") {
    return [
      registry,
      `Or find what keeps ${bump.packageName} off ${bump.target} in ${displayPath(bump.folder)}, such as an override, a resolution or a dependency that pins another copy, then run ${scopedCommand(`${UPDATE_COMMAND} ${FIX_FLAG}`, { ...options, env: bump.environment })} again`,
    ];
  }
  return [
    registry,
    `Or update ${bump.moduleId} to a release that depends on ${bump.packageName} ${bump.target}`,
  ];
}

/**
 * What a check after `--fix` reports for the bumps still pending: resolving
 * again did not reach the target, so running `--fix` again would not either.
 */
function unreachedProblem(
  bumps: EnvironmentBump[],
  options: InterfaceCheckOptions,
): CliProblem {
  return {
    title: UNREACHED_TITLE,
    reason: UNREACHED_REASON,
    details: bumps.map(
      (bump) =>
        `${bump.moduleId} still installs ${bump.packageName} ${bump.current}, and ${bump.target} is ${requiredByText(bump)}`,
    ),
    fixes: bumps.flatMap((bump) => unreachedFixes(bump, options)),
  };
}

/**
 * Checks, for every environment in `options`, that each interface package
 * has one installed copy every module accepts, and that the project's own
 * modules and the shared copy use it. With `fix`, applies the bumps first and
 * checks again; a module under `node_modules` is never edited, its failure
 * names the project dependency to raise. A bump that only aligns a local
 * module's copy is a warning.
 *
 * @returns the failure to throw once the command has reported its summary:
 * with `requireProviders` the required interfaces no loaded module implements,
 * which a launch checks first, then the bumps a launch needs, or the range
 * conflicts no installed copy solves.
 */
export async function checkInterfaceVersions(
  options: InterfaceCheckOptions,
): Promise<Error | undefined> {
  let result = await checkEnvironments(options);
  const fixable = result.bumps.filter(isFixable);
  if (options.fix && fixable.length > 0) {
    await applyBumps(fixable, options);
    result = await checkEnvironments({ ...options, installCommands: true });
  }
  warnDrift(
    result.bumps.filter((bump) => !bump.required),
    options,
  );
  if (options.requireProviders && result.unresolved.length > 0) {
    return new UnresolvedInterfacesError(result.unresolved);
  }
  const required = result.bumps.filter((bump) => bump.required);
  if (options.fix && required.some(isFixable)) {
    return new CliError(unreachedProblem(required, options));
  }
  if (required.length > 0) {
    return new CliError({
      title: BUMP_TITLE,
      reason: BUMP_REASON,
      details: required.map(describeBump),
      fixes: bumpFixes(required, options),
    });
  }
  if (result.conflicts.length > 0) {
    return new InterfaceResolutionError({
      rangeConflicts: result.conflicts,
      preloadedCopies: [],
    });
  }
  return undefined;
}
