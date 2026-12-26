import fs from "node:fs";
import path from "node:path";

import { parse } from "yaml";

import { isObject, isString } from "../../src/utils";

/**
 * The packages a repository exempts from pnpm's release-age hold: the
 * `minimumReleaseAgeExclude` list of its pnpm-workspace.yaml.
 *
 * @param root Folder of the repository's pnpm-workspace.yaml
 */
export function repositoryReleaseAgeExclusions(root: string): string[] {
  const settings: unknown = parse(
    fs.readFileSync(path.join(root, "pnpm-workspace.yaml"), "utf8"),
  );
  const excluded = isObject(settings)
    ? settings.minimumReleaseAgeExclude
    : undefined;
  return Array.isArray(excluded) ? excluded.filter(isString) : [];
}
