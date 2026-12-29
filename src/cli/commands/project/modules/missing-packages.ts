import { isPackageInstalled } from "../../../../core/modules";
import { CliError } from "../../../../core/output";
import type {
  InterfaceConsumer,
  InterfaceProvider,
} from "../../../../core/resolution";

const INSTALL_COMMAND = "ajs project modules install";

export interface MissingPackage {
  moduleId: string;
  packageName: string;
}

/**
 * Lists the required dependencies no provider implements, no module of the
 * project is, and no folder Node searches from the consumer's folder holds.
 * The interface analysis cannot tell whether such a package is an interface.
 */
export function findMissingPackages(
  providers: InterfaceProvider[],
  consumers: InterfaceConsumer[],
): MissingPackage[] {
  const supplied = new Set(
    providers.flatMap((provider) => [
      ...(provider.name ? [provider.name] : []),
      ...provider.implements,
    ]),
  );
  return consumers.flatMap((consumer) =>
    Object.keys(consumer.dependencies)
      .filter(
        (packageName) =>
          !supplied.has(packageName) &&
          !isPackageInstalled(packageName, consumer.folder),
      )
      .map((packageName) => ({ moduleId: consumer.id, packageName })),
  );
}

export function missingPackagesError(
  env: string,
  missing: MissingPackage[],
): CliError {
  const modules = [...new Set(missing.map((entry) => entry.moduleId))];
  return new CliError({
    title: `Could not analyze environment ${env}`,
    reason: missing
      .map(
        ({ moduleId, packageName }) =>
          `${moduleId} requires ${packageName}, which is not installed`,
      )
      .join("; "),
    fixes: [
      `Install the dependencies of ${modules.join(", ")}, then run '${INSTALL_COMMAND}' again.`,
    ],
  });
}
