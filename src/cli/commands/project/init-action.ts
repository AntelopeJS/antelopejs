import type { AntelopeConfig } from "@antelopejs/interface-core/config";
import { mkdir, stat } from "node:fs/promises";
import path from "node:path";

import { TS_CONFIG_FILE } from "../../../core/config";
import {
  CliError,
  createPrompter,
  displayPath,
  getProcessPalette,
  getProcessUi,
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

async function createProjectConfig(
  projectPath: string,
  name: string,
): Promise<void> {
  const configSpinner = new Spinner("Creating project configuration");
  await configSpinner.start();

  const projectDirExists = await stat(projectPath).catch(() => false);
  if (!projectDirExists) {
    await mkdir(projectPath, { recursive: true });
    configSpinner.update(
      `Created project directory at ${getProcessPalette().bold(projectPath)}`,
    );
  }

  const projectConfig: Partial<AntelopeConfig> = { name, modules: {} };
  await writeConfig(projectPath, projectConfig);
  await configSpinner.succeed("Project configuration created successfully");
}

async function importAppModule(
  projectPath: string,
  name: string,
  appModule: AppModuleImport,
): Promise<void> {
  await createProjectConfig(projectPath, name);
  await addModules([appModule.module], {
    mode: appModule.source,
    project: projectPath,
  });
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

async function createAppModule(
  projectPath: string,
  name: string,
  options: ProjectInitOptions,
  prompter: Prompter,
): Promise<Template> {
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
    return template;
  }
  await createProjectConfig(projectPath, name);
  await addModules([PROJECT_ROOT_MODULE], {
    mode: LOCAL_MODULE_SOURCE,
    project: projectPath,
  });
  return template;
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
  let template: Template | undefined;
  if (appModule) {
    await importAppModule(projectPath, name, appModule);
  } else {
    template = await createAppModule(projectPath, name, options, prompter);
  }
  displayProjectCreated(project, projectPath, name, template);
}
