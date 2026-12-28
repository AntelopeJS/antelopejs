import type { ModuleSourceGit } from "@antelopejs/interface-core/config";
import { Logging } from "@antelopejs/interface-core/logging";
import { createHash } from "node:crypto";
import * as path from "node:path";

import type { IFileSystem } from "../../types";
import { NodeFileSystem } from "../filesystem";
import {
  DownloadLockTakenOverError,
  type ModuleCache,
  ModuleManifest,
} from "../modules";
import type { TaskHandle } from "../output";
import { ExecError, ExecuteCMD, remoteFolderName, runTask } from "../output";
import type { DownloaderRegistry } from "./registry";
import type { CommandResult, CommandRunner } from "./types";
import {
  hasInstalledDependencies,
  normalizeCommands,
  readDeclaredDependencies,
  runInstallCommands,
  underDownloadLock,
} from "./utils";

const Logger = new Logging.Channel("loader.git");

const GIT_DIR = ".git";
const NODE_MODULES = "node_modules";
const SAFE_GIT_ARGUMENT = /^[A-Za-z0-9._:/@~+-]+$/;
const HASH_LENGTH = 12;

export interface GitDownloaderDeps {
  fs?: IFileSystem;
  exec?: CommandRunner;
}

function assertSafeGitArgument(value: string, label: string): string {
  if (!SAFE_GIT_ARGUMENT.test(value)) {
    throw new Error(
      `Unsafe characters in git ${label} '${value}'; only letters, digits and ._:/@~+- are allowed`,
    );
  }
  return value;
}

function validateSource(source: ModuleSourceGit): void {
  assertSafeGitArgument(source.remote, "remote");
  if (source.branch) {
    assertSafeGitArgument(source.branch, "branch");
  }
  if (source.commit) {
    assertSafeGitArgument(source.commit, "commit");
  }
}

function execToResult(
  exec: CommandRunner,
  command: string,
  cwd: string,
): Promise<CommandResult> {
  return exec(command, { cwd }).catch((err: unknown): CommandResult => {
    if (err instanceof DownloadLockTakenOverError) {
      throw err;
    }
    return err instanceof ExecError
      ? { stdout: err.stdout, stderr: err.stderr, code: err.exitCode }
      : { stdout: "", stderr: String(err), code: 1 };
  });
}

async function runGitCommand(
  command: string,
  cwd: string,
  exec: CommandRunner,
): Promise<CommandResult> {
  const result = await execToResult(exec, command, cwd);
  if (result.code !== 0) {
    throw new ExecError({ ...result, command });
  }
  return result;
}

async function commitAt(
  branch: string,
  cwd: string,
  exec: CommandRunner,
): Promise<string> {
  let res: { stdout: string; stderr: string; code: number };
  try {
    res = await exec(`git rev-parse ${branch}`, { cwd });
  } catch (err) {
    if (err instanceof DownloadLockTakenOverError) {
      throw err;
    }
    throw new Error(`Failed to get commit hash for ${branch}: ${String(err)}`);
  }
  if (res.code !== 0) {
    throw new Error(`Failed to get commit hash for ${branch}: ${res.stderr}`);
  }
  return res.stdout.trim();
}

async function mainBranch(cwd: string, exec: CommandRunner): Promise<string> {
  const res = await runGitCommand(
    "git symbolic-ref refs/remotes/origin/HEAD",
    cwd,
    exec,
  );
  const branch = res.stdout.trim().split("/").slice(3).join("/");
  return assertSafeGitArgument(branch, "branch");
}

/**
 * The ref and the commit a clone has checked out, and the hash of the install
 * commands that ran in it, if any. The manifest lists a clone as
 * `git:<ref>:<commit>`, with `:<hash>` added when install commands ran.
 */
interface RepoVersion {
  ref: string;
  commit: string;
  installHash?: string;
}

function parseRepoVersion(
  version: string | undefined,
): RepoVersion | undefined {
  if (version === undefined || !version.startsWith("git:")) {
    return undefined;
  }
  const [, ref, commit, installHash] = version.split(":");
  return { ref, commit, installHash };
}

function formatRepoVersion(version: RepoVersion): string {
  const { ref, commit, installHash } = version;
  return ["git", ref, commit, installHash]
    .filter((part) => part !== undefined)
    .join(":");
}

function shortHash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, HASH_LENGTH);
}

function hashInstallCommands(source: ModuleSourceGit): string | undefined {
  const commands = normalizeCommands(source.installCommand);
  return commands.length === 0
    ? undefined
    : shortHash(JSON.stringify(commands));
}

/**
 * The cache entry of the clone of `source`. A configured module has its own
 * clone, so that two modules of one remote can ask for different refs. Its ID
 * goes in the hash of the name and not after it, since git for Windows fails
 * on a path of 260 characters.
 */
function cloneName(source: ModuleSourceGit): string {
  const { id, remote } = source;
  return remoteFolderName(
    remote,
    id === undefined ? remote : JSON.stringify([remote, id]),
  );
}

async function cloneRepo(
  cache: ModuleCache,
  source: ModuleSourceGit,
  exec: CommandRunner,
  name: string,
  folder: string,
): Promise<RepoVersion> {
  const ref = source.commit || source.branch;
  await runTask(
    `Cloning ${source.remote}`,
    async () => {
      await cache.getFolder(name, false, true);
      await runGitCommand(
        `git clone ${source.remote} ${name}`,
        cache.path,
        exec,
      );
      if (ref) {
        await runGitCommand(`git checkout ${ref} --`, folder, exec);
      }
    },
    { done: `Cloned ${source.remote}` },
  );
  const commit = await commitAt("HEAD", folder, exec);
  return { ref: ref || (await mainBranch(folder, exec)), commit };
}

interface GitLoad {
  cache: ModuleCache;
  source: ModuleSourceGit;
  exec: CommandRunner;
  fs: IFileSystem;
  name: string;
}

/**
 * Fetches the clone of `load` in `folder`, and the default branch of its
 * remote when the source names no ref. When the fetch fails, the clone serves
 * the ref it has checked out, or one it fetched before.
 *
 * @throws the failure of the fetch when the clone does not know the ref.
 */
async function fetchRepo(
  load: GitLoad,
  folder: string,
  listed: RepoVersion,
  task: TaskHandle,
): Promise<void> {
  const { source, exec } = load;
  const command = source.commit ? "git fetch --tags --force" : "git fetch";
  const fetched = await execToResult(exec, command, folder);
  if (fetched.code === 0) {
    if (!source.commit && !source.branch) {
      await execToResult(exec, "git remote set-head origin --auto", folder);
    }
    return;
  }
  const ref = source.commit || source.branch;
  const target = source.commit || `origin/${source.branch}`;
  if (
    ref &&
    ref !== listed.ref &&
    (await resolveCommit(target, folder, exec)) === undefined
  ) {
    throw new ExecError({ ...fetched, command });
  }
  task.warn(`Could not fetch ${source.remote}, using cached copy`);
}

/**
 * Brings the listed clone of `load` to the commit its source asks for. The
 * clone leaves the manifest before a git command changes its files, so that a
 * switch or an install that stops halfway is never taken for the version the
 * manifest listed.
 */
async function syncRepo(
  load: GitLoad,
  folder: string,
  listed: RepoVersion,
  task: TaskHandle,
): Promise<RepoVersion> {
  const { cache, source, exec, name } = load;
  await fetchRepo(load, folder, listed, task);
  const ref =
    source.commit || source.branch || (await mainBranch(folder, exec));
  const wanted = source.commit
    ? await resolveCommit(source.commit, folder, exec)
    : await commitAt(`origin/${ref}`, folder, exec);
  const head = await commitAt("HEAD", folder, exec);
  if (wanted === listed.commit && head === listed.commit) {
    return listed;
  }
  await cache.clearVersion(name);
  await runGitCommand(`git checkout --force ${ref} --`, folder, exec);
  if (!source.commit) {
    await runGitCommand(`git reset --hard origin/${ref}`, folder, exec);
  }
  return { ref, commit: await commitAt("HEAD", folder, exec) };
}

function updateRepo(
  load: GitLoad,
  folder: string,
  listed: RepoVersion,
): Promise<RepoVersion> {
  return runTask(
    `Updating ${load.source.remote}`,
    (task) => syncRepo(load, folder, listed, task),
    { done: `Updated ${load.source.remote}` },
  );
}

/**
 * The commit `ref` names in the clone in `cwd`, such as a tag, a commit or
 * `origin/<branch>`; `undefined` when the clone does not know it.
 */
async function resolveCommit(
  ref: string,
  cwd: string,
  exec: CommandRunner,
): Promise<string | undefined> {
  const result = await execToResult(exec, `git rev-list -n 1 ${ref}`, cwd);
  const commit = result.stdout.trim();
  return result.code === 0 && commit !== "" ? commit : undefined;
}

/** The commit of the remote's default branch in the clone in `cwd`, if it resolves. */
async function resolveDefaultCommit(
  cwd: string,
  exec: CommandRunner,
): Promise<string | undefined> {
  const branch = await mainBranch(cwd, exec).catch(() => undefined);
  return branch === undefined
    ? undefined
    : resolveCommit(`origin/${branch}`, cwd, exec);
}

/**
 * Throws unless the clone in `folder`, which the live run of another process
 * uses, has the commit `load` asks for checked out: the one its `commit`
 * names, else the remote tip of its branch, else of the default branch. That
 * run reads the clone, so it cannot be switched to another ref.
 */
async function assertOnRequestedRef(
  load: GitLoad,
  folder: string,
  holder: NonNullable<Awaited<ReturnType<ModuleCache["findOtherLease"]>>>,
): Promise<void> {
  const { source, exec, name } = load;
  const requested =
    source.commit ||
    source.branch ||
    (await mainBranch(folder, exec).catch(() => "the default branch"));
  const wanted =
    source.commit || source.branch
      ? await resolveCommit(
          source.commit || `origin/${requested}`,
          folder,
          exec,
        )
      : await resolveDefaultCommit(folder, exec);
  const head = await commitAt("HEAD", folder, exec);
  if (wanted === head) {
    return;
  }
  throw new Error(
    `${name} is checked out at ${head}, not ${requested}, and the run with pid ${holder.pid} on ${holder.host} uses it (lease ${holder.file}), so it cannot be switched. Stop that run, then try again. If that run is gone, delete ${holder.file}.`,
  );
}

/**
 * Whether the clone in `folder` holds, in its `node_modules`, a
 * `package.json` for each dependency its `package.json` declares, as the
 * package downloader requires of a cached folder. A clone with no
 * `package.json`, or one that is not a manifest, declares none. A clone with
 * no `node_modules` is not checked, since its install command puts its
 * dependencies elsewhere, as a Yarn Plug'n'Play install or a project that
 * installs them above the cache does.
 */
async function hasDeclaredDependencies(
  folder: string,
  fs: IFileSystem,
): Promise<boolean> {
  if (!(await fs.exists(path.join(folder, NODE_MODULES)))) {
    return true;
  }
  const dependencies = await readDeclaredDependencies(folder, fs);
  return (
    dependencies === undefined ||
    hasInstalledDependencies(folder, dependencies, fs)
  );
}

/**
 * Brings the repository of `load` into the cache while this run holds its
 * download lock. It reads the manifest again. A listed clone that the live
 * run of another process uses is kept as it is, neither fetched nor
 * switched, when it has the requested commit checked out; otherwise the load
 * fails. A clone the manifest does not list is never adopted, since its
 * clone or install may have stopped halfway. Else it fetches the clone the
 * manifest lists, or clones the repository. It returns the version the clone
 * is at, or `undefined` when another run uses it.
 */
async function cloneOrFetchRepo(
  load: GitLoad,
  folder: string,
): Promise<RepoVersion | undefined> {
  const { cache, source, exec, fs, name } = load;
  await cache.load();
  const listed = parseRepoVersion(cache.getVersion(name));
  const repoPresent = await fs.exists(path.join(folder, GIT_DIR));
  const holder =
    repoPresent && listed !== undefined
      ? await cache.findOtherLease(name)
      : undefined;
  if (holder === undefined) {
    if (!source.ignoreCache && listed !== undefined && repoPresent) {
      return updateRepo(load, folder, listed);
    }
    return cloneRepo(cache, source, exec, name, folder);
  }
  await assertOnRequestedRef(load, folder, holder);
  Logger.Info(
    `${name} is in use by the run with pid ${holder.pid} on ${holder.host} (lease ${holder.file}); keeping its clone as it is instead of fetching or cloning it`,
  );
  cache.markKeptInUse(name);
  return undefined;
}

/**
 * Loads the repository of `load`, installs it, and lists its version, under
 * its download lock. A clone that another live run does not use has its
 * install commands run again, though its commit did not change, when they are
 * not the ones that ran in it, or when it lacks a dependency its
 * `package.json` declares, as {@link hasDeclaredDependencies} checks.
 */
async function loadRepo(load: GitLoad): Promise<string> {
  const { cache, source, exec, fs, name } = load;
  const folder = await cache.getFolder(name, true, true);
  const version = await cloneOrFetchRepo(load, folder);
  if (version === undefined) {
    return folder;
  }
  const installHash = hashInstallCommands(source);
  const isInstalled =
    cache.getVersion(name) !== undefined &&
    (installHash === undefined || installHash === version.installHash) &&
    (await hasDeclaredDependencies(folder, fs));
  if (!isInstalled) {
    Logger.Debug(`Running install commands for ${name}`);
    await cache.clearVersion(name);
    await runInstallCommands(exec, Logger, name, folder, source.installCommand);
    await cache.commitVersion(
      name,
      formatRepoVersion({ ...version, installHash }),
    );
  }
  Logger.Trace(`Git module load completed for ${name}`);
  return folder;
}

export function registerGitDownloader(
  registry: DownloaderRegistry,
  deps: GitDownloaderDeps = {},
): void {
  const fs = deps.fs ?? new NodeFileSystem();
  const exec = deps.exec ?? ExecuteCMD;

  registry.register(
    "git",
    "remote",
    async (cache: ModuleCache, source: ModuleSourceGit) => {
      Logger.Debug(`Git loader called for ${source.remote}`);
      validateSource(source);
      const name = cloneName(source);
      Logger.Trace(`Starting Git module load for ${name}`);
      const folder = await cache.withDownloadLock(name, () =>
        loadRepo({
          cache,
          source,
          exec: underDownloadLock(cache, name, exec),
          fs,
          name,
        }),
      );
      const moduleName = source.id ?? name;
      const manifest = await ModuleManifest.create(
        folder,
        source,
        moduleName,
        fs,
      );
      return [manifest];
    },
  );
}
