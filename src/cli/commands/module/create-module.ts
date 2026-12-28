import { once } from "node:events";
import {
  lstatSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import {
  CancelledError,
  CliError,
  displayPath,
  ExecuteCMD,
  getInstallCommand,
  getProcessPalette,
  loadChildProcess,
  info,
  packageJsonWith,
  type PackageManagerName,
  savePackageManagerToPackageJson,
  Spinner,
  success,
  warning,
  withDependency,
} from "../../../core/output";
import { isObject, isString } from "../../../utils";
import {
  copyTemplate,
  type InterfaceInfo,
  type Template,
} from "../../git-operations";

export interface ModuleInitAnswers {
  template: Template;
  interfaces: InterfaceInfo[];
  packageManager?: PackageManagerName;
  isGitInitialized: boolean;
}

const LATEST_VERSION = "latest";
const SYNC_SCRIPT = "sync";
const GUARDRAIL_SYNC = "antelopejs-sync";
const INTERRUPT_GRACE_MS = 5000;

function unusableManifest(pkgJsonPath: string, reason: string): CliError {
  return new CliError({
    title: `Cannot add the chosen interfaces to ${displayPath(pkgJsonPath)}`,
    reason,
    fixes: [
      "Make the template's package.json a JSON object whose dependencies, when it has any, are an object of package names and version ranges",
    ],
  });
}

function addInterfaceDependencies(
  modulePath: string,
  interfaces: InterfaceInfo[],
): void {
  const unpublished = interfaces.filter((entry) => !entry.manifest.package);
  if (unpublished.length > 0) {
    warning(
      `The interface repository names no npm package for ${unpublished.map(({ name }) => name).join(", ")}: not added to dependencies`,
    );
  }
  const packages = interfaces
    .map((entry) => entry.manifest.package)
    .filter((name): name is string => Boolean(name));
  if (packages.length === 0) {
    return;
  }
  const pkgJsonPath = path.resolve(modulePath, "package.json");
  const pkgJson: unknown = JSON.parse(readFileSync(pkgJsonPath, "utf8"));
  if (!isObject(pkgJson)) {
    throw unusableManifest(pkgJsonPath, "The file must hold a JSON object.");
  }
  const dependencies = pkgJson.dependencies ?? {};
  if (!isObject(dependencies)) {
    throw unusableManifest(
      pkgJsonPath,
      "Its dependencies field must be a JSON object.",
    );
  }
  writeFileSync(
    pkgJsonPath,
    packageJsonWith(
      pkgJson,
      "dependencies",
      packages.reduce(
        (listed, name) => withDependency(listed, name, LATEST_VERSION),
        dependencies,
      ),
    ),
  );
  success(`Added ${packages.length} interface(s) to dependencies`);
}

async function installDependencies(
  modulePath: string,
  packageManager: PackageManagerName | undefined,
  template: Template,
): Promise<void> {
  if (packageManager === undefined) {
    info(
      `Skipped the dependency install: ${template.name} installs its dependencies itself`,
    );
    return;
  }
  const moduleRoot = path.resolve(modulePath);
  savePackageManagerToPackageJson(packageManager, moduleRoot);
  const installSpinner = new Spinner("Installing dependencies");
  await installSpinner.start();
  try {
    const installCmd = await getInstallCommand(
      moduleRoot,
      false,
      undefined,
      "update",
    );
    await ExecuteCMD(installCmd, { cwd: moduleRoot });
    await installSpinner.succeed("Dependencies installed");
  } finally {
    await installSpinner.stop();
  }
}

async function initializeGitRepository(modulePath: string): Promise<void> {
  const gitInitSpinner = new Spinner("Initializing git repository");
  await gitInitSpinner.start();
  try {
    loadChildProcess().execSync("git init", {
      cwd: path.resolve(modulePath),
      stdio: "ignore",
    });
    await gitInitSpinner.succeed("Git repository initialized");
  } catch (gitErr) {
    await gitInitSpinner.fail("Failed to initialize git repository");
    warning(
      "Could not initialize git repository. You can do it manually later.",
    );
    if (gitErr instanceof Error) {
      warning(gitErr);
    }
  }
}

/** The `sync` script of the package.json in `modulePath`, when it runs `antelopejs-sync`. */
function guardrailSyncScript(modulePath: string): string | undefined {
  try {
    const pkgJson: unknown = JSON.parse(
      readFileSync(path.resolve(modulePath, "package.json"), "utf8"),
    );
    const scripts = isObject(pkgJson) ? pkgJson.scripts : undefined;
    const script = isObject(scripts) ? scripts[SYNC_SCRIPT] : undefined;
    return isString(script) && script.includes(GUARDRAIL_SYNC)
      ? script
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Runs the project's `sync` script once its dependencies are installed and
 * its git repository exists, when that script runs `antelopejs-sync`. The
 * template copy leaves out the template's agent layer, which holds the files
 * that tool manages, so the project's own sync writes them for this project.
 * A failed sync is reported as a warning, since the project itself is made.
 */
async function syncGuardrails(
  modulePath: string,
  packageManager: PackageManagerName,
): Promise<void> {
  if (guardrailSyncScript(modulePath) === undefined) {
    return;
  }
  const syncSpinner = new Spinner("Syncing the project guardrails");
  await syncSpinner.start();
  try {
    await ExecuteCMD(`${packageManager} run ${SYNC_SCRIPT}`, {
      cwd: path.resolve(modulePath),
    });
    await syncSpinner.succeed("Project guardrails synced");
  } catch (error) {
    await syncSpinner.fail("Could not sync the project guardrails");
    warning(
      `Run \`${packageManager} run ${SYNC_SCRIPT}\` in the project to write the files antelopejs-sync manages (${error instanceof Error ? error.message : String(error)})`,
    );
  }
}

async function populateModule(
  modulePath: string,
  answers: ModuleInitAnswers,
): Promise<void> {
  const copySpinner = new Spinner(`Creating module from template`);
  await copySpinner.start();
  try {
    await copyTemplate(answers.template, modulePath);
    await copySpinner.succeed(
      `Module created successfully at ${getProcessPalette().dim(path.resolve(modulePath))}`,
    );
  } finally {
    await copySpinner.stop();
  }
  addInterfaceDependencies(modulePath, answers.interfaces);
  await installDependencies(
    modulePath,
    answers.packageManager,
    answers.template,
  );
  if (answers.isGitInitialized) {
    await initializeGitRepository(modulePath);
    if (answers.packageManager !== undefined) {
      await syncGuardrails(modulePath, answers.packageManager);
    }
  }
}

/**
 * Runs `work`, and throws a {@link CancelledError} on Ctrl+C. The terminal
 * interrupts the command `work` runs too, so the error waits for that command
 * to stop writing files. A second Ctrl+C ends the process at once.
 */
async function untilInterrupted(work: () => Promise<void>): Promise<void> {
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  const interrupted = once(controller.signal, "abort");
  process.once("SIGINT", interrupt);
  try {
    const running = work();
    await Promise.race([running, interrupted]);
    if (controller.signal.aborted) {
      await Promise.race([
        Promise.allSettled([running]),
        delay(INTERRUPT_GRACE_MS, undefined, { ref: false }),
      ]);
      throw new CancelledError();
    }
  } finally {
    process.removeListener("SIGINT", interrupt);
  }
}

/**
 * Creates the module. A failure or a Ctrl+C leaves the directory as it was
 * found, so the command can run again: one created here is removed, and one
 * that was empty is emptied. A directory that already held files keeps
 * everything, because its other files are not ours to delete.
 */
export async function createModule(
  modulePath: string,
  answers: ModuleInitAnswers,
): Promise<void> {
  const target = path.resolve(modulePath);
  const isNewDirectory =
    lstatSync(target, { throwIfNoEntry: false }) === undefined;
  const isEmptyDirectory = !isNewDirectory && readdirSync(target).length === 0;
  try {
    await untilInterrupted(() => populateModule(modulePath, answers));
  } catch (error) {
    if (isNewDirectory) {
      rmSync(target, { recursive: true, force: true, maxRetries: 5 });
      info(`Removed the incomplete directory ${displayPath(target)}`);
    } else if (isEmptyDirectory) {
      for (const entry of readdirSync(target)) {
        rmSync(path.join(target, entry), {
          recursive: true,
          force: true,
          maxRetries: 5,
        });
      }
      info(`Removed the incomplete files of ${displayPath(target)}`);
    }
    throw error;
  }
}
