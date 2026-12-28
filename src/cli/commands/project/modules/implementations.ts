import { requireCatalogMember } from "../../../catalog-manifest";
import {
  loadInterfacesFromGit,
  loadManifestFromGit,
  type ModuleInterfaceInfo,
} from "../../../git-operations";

export type Implementations = ReadonlyMap<string, ModuleInterfaceInfo[]>;

/**
 * Loads the modules that the catalog lists for each interface, by interface
 * name. An interface missing from the catalog is missing from the result.
 * Contacts the server of the catalog only when an interface is asked for.
 */
export async function loadImplementations(
  git: string,
  interfaceNames: string[],
): Promise<Implementations> {
  if (interfaceNames.length === 0) {
    return new Map();
  }
  const interfaces = requireCatalogMember(
    await loadManifestFromGit(git),
    "interfaces",
    git,
  );
  const folders = new Map(
    interfaceNames
      .filter((name) => Object.hasOwn(interfaces, name) && interfaces[name])
      .map((name) => [name, interfaces[name]]),
  );
  if (folders.size === 0) {
    return new Map();
  }
  const entries = await loadInterfacesFromGit(git, [
    ...new Set(folders.values()),
  ]);
  return new Map(
    [...folders]
      .filter(([, folder]) => Object.hasOwn(entries, folder))
      .map(([name, folder]) => [name, entries[folder].manifest.modules ?? []]),
  );
}
