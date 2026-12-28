import { requireCatalogMember } from "../../../catalog-manifest";
import {
  loadInterfacesFromGit,
  type GitManifest,
  type ModuleInterfaceInfo,
} from "../../../git-operations";

export type Implementations = ReadonlyMap<string, ModuleInterfaceInfo[]>;

/**
 * Loads the modules that the catalog lists for each interface, by interface
 * name. An interface missing from the catalog is missing from the result.
 * Contacts the server of the catalog once, or not at all when the catalog
 * lists none of the interfaces.
 */
export async function loadImplementations(
  git: string,
  gitManifest: GitManifest,
  interfaceNames: string[],
): Promise<Implementations> {
  if (interfaceNames.length === 0) {
    return new Map();
  }
  const interfaces = requireCatalogMember(gitManifest, "interfaces", git);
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
