import { isPathWithin } from "../../utils";
import { ModuleManager } from "../modules";
import { registerCoreRuntimeInterface } from "./dev-server-registry";
import {
  constructModules,
  createModuleEntriesForManager,
  ensureGraphIsValid,
} from "./module-loading";
import { partitionModuleEntries } from "./module-interfaces";
import {
  type CheckedRoute,
  checkRouteGuards,
  isInstalledPath,
} from "./route-guards";
import { loadProjectConfig, withRaisedMaxListeners } from "./runtime-bootstrap";
import { DeclarationLocator, type SourcePosition } from "./source-location";

export type DoctorCheck = "unguarded-route" | "empty-public-reason";

export interface DoctorFinding {
  check: DoctorCheck;
  route: string;
  source: SourcePosition | null;
}

export type OpenRoute =
  | { route: string; access: "public"; reason: string }
  | { route: string; access: "optional-auth" };

export interface DoctorReport {
  checkedRoutes: number;
  findings: DoctorFinding[];
  openRoutes: OpenRoute[];
}

function findingOf({ access }: CheckedRoute): DoctorCheck | undefined {
  if (access.kind === "unguarded") {
    return "unguarded-route";
  }
  return access.kind === "public" && access.reason === ""
    ? "empty-public-reason"
    : undefined;
}

function projectDeclarationOf(
  locator: DeclarationLocator,
  { handler, moduleFolder }: CheckedRoute,
): SourcePosition | null {
  const positions = [handler.callback, handler.controller]
    .map((declaration) => locator.locate(declaration))
    .filter((position) => position !== undefined);
  const own = positions.find(
    ({ file }) =>
      moduleFolder !== undefined &&
      isPathWithin(file, moduleFolder) &&
      !isInstalledPath(file),
  );
  return own ?? positions.at(0) ?? null;
}

function reportOn(routes: CheckedRoute[]): DoctorReport {
  const locator = new DeclarationLocator();
  try {
    return {
      checkedRoutes: routes.length,
      findings: routes.flatMap((route) => {
        const check = findingOf(route);
        return check
          ? [
              {
                check,
                route: route.endpoint,
                source: projectDeclarationOf(locator, route),
              },
            ]
          : [];
      }),
      openRoutes: routes.flatMap(({ endpoint, access }): OpenRoute[] => {
        if (access.kind === "optional-auth") {
          return [{ route: endpoint, access: access.kind }];
        }
        return access.kind === "public" && access.reason !== ""
          ? [{ route: endpoint, access: access.kind, reason: access.reason }]
          : [];
      }),
    };
  } finally {
    locator.close();
  }
}

/**
 * Constructs the modules of the project without starting them, checks the
 * routes they registered, and destroys them again. As in a launch, a module
 * that fails to load or construct fails the check. `optional: true` modules
 * are left out.
 */
export async function diagnoseProject(
  projectFolder: string,
  env: string,
): Promise<DoctorReport> {
  const { fs, normalizedConfig } = await loadProjectConfig(projectFolder, env);
  return withRaisedMaxListeners(async () => {
    const manager = new ModuleManager();
    try {
      const entries = await createModuleEntriesForManager(
        manager,
        normalizedConfig,
        true,
      );
      manager.addModules(partitionModuleEntries(entries).required);
      ensureGraphIsValid(manager);
      await registerCoreRuntimeInterface({
        dev: true,
        recordsServers: false,
        projectPath: projectFolder,
        env,
        fs,
      });
      await constructModules(manager);
      return reportOn(await checkRouteGuards(manager));
    } finally {
      await manager.destroyAll();
    }
  });
}
