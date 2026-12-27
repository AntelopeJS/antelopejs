import { isDeepStrictEqual } from "node:util";

import { isObject, isString } from "../../utils";

/** The scripts of the installed folder itself that npm, pnpm or yarn run during an install. */
const INSTALL_LIFECYCLE_SCRIPTS: readonly string[] = [
  "pnpm:devPreinstall",
  "preinstall",
  "install",
  "postinstall",
  "prepublish",
  "preprepare",
  "prepare",
  "postprepare",
  "predependencies",
  "dependencies",
  "postdependencies",
];

/**
 * The text of a packed package.json without what serves only the development
 * of the module, or `undefined` when it holds none of it:
 *
 * - the scripts its own install would run, such as installing git hooks,
 *   which may be POSIX shell that cmd.exe cannot run;
 * - its `devDependencies`, which a production install skips but still
 *   resolves and writes in the lockfile. They stay when `lockedWithThem`
 *   says the lockfile to replay needs them, when an override takes its
 *   version from one of them, as `"$name"` does, and when pnpm would install
 *   one of them in production, as it does a peer dependency listed only there.
 */
export function manifestToInstall(
  packageJsonText: string,
  lockedWithThem: boolean,
): string | undefined {
  const parsed: unknown = JSON.parse(packageJsonText);
  if (!isObject(parsed)) {
    return undefined;
  }
  const installed = { ...parsed };
  if (isObject(parsed.scripts)) {
    installed.scripts = Object.fromEntries(
      Object.entries(parsed.scripts).filter(
        ([name]) => !INSTALL_LIFECYCLE_SCRIPTS.includes(name),
      ),
    );
  }
  const { devDependencies, packageManager, peerDependencies } = parsed;
  const pnpmPeers =
    isString(packageManager) &&
    /^pnpm(@|$)/.test(packageManager) &&
    isObject(peerDependencies)
      ? peerDependencies
      : {};
  const isNeeded =
    isObject(devDependencies) &&
    Object.keys(devDependencies).some(
      (name) =>
        packageJsonText.includes(`"$${name}"`) ||
        Object.hasOwn(pnpmPeers, name),
    );
  if (!lockedWithThem && !isNeeded) {
    delete installed.devDependencies;
  }
  return isDeepStrictEqual(installed, parsed)
    ? undefined
    : `${JSON.stringify(installed, null, 2)}\n`;
}
