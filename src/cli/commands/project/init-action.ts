import type { AntelopeConfig } from "@antelopejs/interface-core/config";
import { lstatSync } from "node:fs";
import { mkdir, rm, stat } from "node:fs/promises";
import path from "node:path";

import { PROJECT_STATE_DIR, TS_CONFIG_FILE } from "../../../core/config";
import { MODULE_LOCK_FOLDER } from "../../../core/modules";
import {
  CliError,
  createPrompter,
  displayPath,
  getProcessPalette,
  getProcessUi,
  info,
  type NextStep,
  type PackageManagerName,
  type Prompter,
  Spinner,
  USAGE_EXIT_CODE,
} from "../../../core/output";
import { readConfig, writeConfig } from "../../common";
import { CORE_PACKAGE_NAME } from "../../core-version";
import type { Template } from "../../git-operations";
import {
  moduleInitCommand,
  type ModuleInitOptions,
  TEMPLATE_FLAG,
  YES_FLAG,
} from "../module/init-action";
import { addModules, handlers } from "./modules/add-action";

export interface ProjectInitOptions {
  name?: string;
  git?: string;
  template?: string;
  interfaces?: string[];
  pm?: PackageManagerName;
  gitInit?: boolean;
  yes?: boolean;
}

interface AppModuleImport {
  source: string;
  module: string;
}

const LOCAL_MODULE_SOURCE = "local";
const PROJECT_ROOT_MODULE = ".";
const DIRECTORY_SOURCE = "dir";
const PROJECT_INIT_COMMAND = "ajs project init";
const NAME_FLAG = "--name <name>";
const CURRENT_DIRECTORY = ".";
const RUN_CLI = `npx ${CORE_PACKAGE_NAME}`;
const INSTALL_COMMAND = `${RUN_CLI} project modules install`;
const ADD_ROOT_COMMAND = `${RUN_CLI} project modules add . --mode local`;
const INSTALL_DESCRIPTION =
  "add modules for the interfaces no module implements";
const DEV_COMMAND = `${RUN_CLI} project dev --watch`;
const DEV_DESCRIPTION = "run the project and reload it on changes";

async function ensureProjectPathAvailable(projectPath: string): Promise<void> {
  const spinner = new Spinner("Checking project path");
  await spinner.start();
  if (await readConfig(projectPath)) {
    await spinner.stop();
    throw new CliError({
      title: `Project already exists at ${projectPath}`,
      fixes: [
        `Pass another directory: ${PROJECT_INIT_COMMAND} <project>`,
        "Or delete the existing project",
      ],
    });
  }
  const shownPath = getProcessPalette().bold(projectPath);
  await spinner.succeed(`Project path ${shownPath} is available`);
}

function displayWelcome(prompter: Prompter): void {
  if (!prompter.isInteractive) {
    return;
  }
  getProcessUi().message(
    "info",
    "Welcome to the AntelopeJS project creation wizard!",
    {
      detail:
        "Please provide the following information to set up your project.",
    },
  );
}

async function askAppModuleImport(
  prompter: Prompter,
  options: ProjectInitOptions,
): Promise<AppModuleImport | undefined> {
  const hasAppModule = await prompter.confirm({
    message: "Do you have an existing app module you want to import?",
    flag: TEMPLATE_FLAG,
    answer: options.template === undefined ? undefined : false,
    defaultAnswer: false,
    isOptional: true,
  });
  if (!hasAppModule) {
    return undefined;
  }

  const source = await prompter.select({
    message: "Where is your app module located?",
    flag: TEMPLATE_FLAG,
    choices: [...handlers.keys()]
      .filter((key) => key !== DIRECTORY_SOURCE)
      .map((key) => ({ value: key, label: key })),
  });
  const { bullet } = getProcessUi().symbols;
  const module = await prompter.text({
    message: `Please specify the ${source} source location:
  ${bullet} package: npm package name (e.g., "my-package")
  ${bullet} git: Repository URL (e.g., "https://github.com/user/repo")
  ${bullet} local: Relative path to module (e.g., "../my-module")`,
    flag: TEMPLATE_FLAG,
  });
  return { source, module };
}

/** Writes the configuration, and returns whether it created the project directory. */
async function createProjectConfig(
  projectPath: string,
  name: string,
): Promise<boolean> {
  const configSpinner = new Spinner("Creating project configuration");
  await configSpinner.start();

  const isNewDirectory =
    (await mkdir(projectPath, { recursive: true })) !== undefined;
  if (isNewDirectory) {
    configSpinner.update(
      `Created project directory at ${getProcessPalette().bold(projectPath)}`,
    );
  }

  const projectConfig: Partial<AntelopeConfig> = { name, modules: {} };
  await writeConfig(projectPath, projectConfig);
  await configSpinner.succeed("Project configuration created successfully");
  return isNewDirectory;
}

/** The entries of the project directory that importing a module can create. */
const IMPORT_ENTRIES = [TS_CONFIG_FILE, PROJECT_STATE_DIR, MODULE_LOCK_FOLDER];

async function addFirstModule(
  projectPath: string,
  module: string,
  mode: string,
): Promise<boolean> {
  const { failed } = await addModules([module], { mode, project: projectPath });
  return failed.length === 0;
}

/**
 * Creates the project around an existing module. When the module cannot be
 * added, removes what the import created, so the command can run again: the
 * directory when it is new, otherwise only its entries that were not there.
 *
 * @returns whether the module was added.
 */
async function importAppModule(
  projectPath: string,
  name: string,
  appModule: AppModuleImport,
): Promise<boolean> {
  const createdEntries = IMPORT_ENTRIES.map((entry) =>
    path.join(projectPath, entry),
  ).filter(
    (entry) => lstatSync(entry, { throwIfNoEntry: false }) === undefined,
  );
  const isNewDirectory = await createProjectConfig(projectPath, name);
  let isAdded = false;
  try {
    isAdded = await addFirstModule(
      projectPath,
      appModule.module,
      appModule.source,
    );
  } finally {
    if (!isAdded) {
      const incomplete = isNewDirectory ? [projectPath] : createdEntries;
      for (const entry of incomplete) {
        await rm(entry, { recursive: true, force: true });
      }
      info(
        `Removed the incomplete ${isNewDirectory ? `directory ${displayPath(projectPath)}` : TS_CONFIG_FILE}`,
      );
    }
  }
  return isAdded;
}

function moduleOptions(options: ProjectInitOptions): ModuleInitOptions {
  return {
    git: options.git,
    template: options.template,
    interfaces: options.interfaces,
    pm: options.pm,
    gitInit: options.gitInit,
  };
}

interface CreatedProject {
  template?: Template;
  /** Whether the configuration of the project loads its first module. */
  isComplete: boolean;
}

async function createAppModule(
  projectPath: string,
  name: string,
  options: ProjectInitOptions,
  prompter: Prompter,
): Promise<CreatedProject> {
  const template = await moduleInitCommand(
    projectPath,
    moduleOptions(options),
    {
      isFromProject: true,
      prompter,
    },
  );
  if (await stat(path.join(projectPath, TS_CONFIG_FILE)).catch(() => false)) {
    getProcessUi().message(
      "info",
      "Kept the template's project configuration",
      {
        detail: `Its name, modules and environment settings are preserved in ${TS_CONFIG_FILE}.`,
      },
    );
    return { template, isComplete: true };
  }
  await createProjectConfig(projectPath, name);
  const isComplete = await addFirstModule(
    projectPath,
    PROJECT_ROOT_MODULE,
    LOCAL_MODULE_SOURCE,
  );
  if (!isComplete) {
    getProcessUi().message(
      "warn",
      `Kept the project at ${displayPath(projectPath)}, which does not load its module yet`,
      {
        detail: `Fix the problem above, then run '${ADD_ROOT_COMMAND}' in the project.`,
      },
    );
  }
  return { template, isComplete };
}

function projectNextSteps(
  project: string,
  projectPath: string,
  template?: Template,
): NextStep[] {
  const changeDirectory: NextStep[] =
    project === CURRENT_DIRECTORY
      ? []
      : [{ command: `cd ${displayPath(projectPath)}` }];
  return [
    ...changeDirectory,
    ...(template?.nextSteps ?? [
      { command: INSTALL_COMMAND, description: INSTALL_DESCRIPTION },
      { command: DEV_COMMAND, description: DEV_DESCRIPTION },
    ]),
  ];
}

function displayProjectCreated(
  project: string,
  projectPath: string,
  name: string,
  template?: Template,
): void {
  getProcessUi().summary({
    headline: `Created project ${getProcessPalette().bold(name)}`,
    artifact: displayPath(projectPath),
    nextSteps: projectNextSteps(project, projectPath, template),
  });
}

function projectPrompter(
  project: string,
  options: ProjectInitOptions,
): Prompter {
  return createPrompter({
    command: `${PROJECT_INIT_COMMAND} ${project}`,
    acceptsDefaults: options.yes,
    defaultsFlag: YES_FLAG,
  });
}

function assertProjectName(name: string | undefined): void {
  if (name === "") {
    throw new CliError({
      title: "--name needs a value",
      reason: "The value it was given is empty.",
      fixes: [
        `Pass ${NAME_FLAG}, or leave it out to use the name of the directory`,
      ],
      exitCode: USAGE_EXIT_CODE,
    });
  }
}

function askProjectName(
  prompter: Prompter,
  options: ProjectInitOptions,
  projectPath: string,
): Promise<string> {
  return prompter.text({
    message: "What would you like to name your project?",
    flag: NAME_FLAG,
    answer: options.name,
    defaultAnswer: path.basename(projectPath),
    isOptional: true,
  });
}

/**
 * Creates a project, either around a new module created from a template or
 * around an existing module. Questions come first and files last, so a
 * cancelled or unanswerable question writes nothing. The module flags
 * answer the questions of the new module, and the questions that have a
 * default (the name, importing an existing module) are not asked when
 * nobody can answer them, so the project path and the template repository
 * are checked before any missing flag is reported. A failure while creating
 * the module is left to the error boundary, which reports it once, and stops
 * the command before the project configuration is written.
 */
export async function projectInitCommand(
  project: string,
  options: ProjectInitOptions = {},
): Promise<void> {
  assertProjectName(options.name);
  const projectPath = path.resolve(project);
  const prompter = projectPrompter(project, options);
  await ensureProjectPathAvailable(projectPath);

  displayWelcome(prompter);
  const name = await askProjectName(prompter, options, projectPath);
  const appModule = await askAppModuleImport(prompter, options);
  const created: CreatedProject = appModule
    ? { isComplete: await importAppModule(projectPath, name, appModule) }
    : await createAppModule(projectPath, name, options, prompter);
  if (created.isComplete) {
    displayProjectCreated(project, projectPath, name, created.template);
  }
}
