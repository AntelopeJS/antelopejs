import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import path from "node:path";

import { isString, resolvePackage } from "../../src/utils";
import { writeTarball } from "./tarball";

interface PublishedManifest {
  dependencies?: Record<string, string>;
  antelopeJs?: { implements?: string[] };
}

/** A package published to a {@link PackageRegistry}. */
export interface PublishedPackage {
  name: string;
  versions: readonly string[];
  /** The `package.json` fields a version adds to its name and entry point, by version. */
  manifests?: Readonly<Record<string, PublishedManifest>>;
}

/** A registry on localhost serving real packuments and tarballs. */
export interface PackageRegistry {
  /** The registry URL, with a trailing slash, as an `.npmrc` `registry` line takes it. */
  url: string;
  close(): Promise<void>;
}

const PUBLISHED_AT = "2020-01-01T00:00:00.000Z";

function tarballPath(name: string, version: string): string {
  return `/tarballs/${name.replace(/[@/]/g, "_")}-${version}.tgz`;
}

interface Packument {
  name: string;
  "dist-tags": { latest: string | undefined };
  time: Record<string, string>;
  versions: Record<
    string,
    PublishedManifest & {
      name: string;
      version: string;
      dist: { tarball: string; shasum: string; integrity: string };
    }
  >;
}

function packument(
  packages: readonly PublishedPackage[],
  root: string,
  origin: string,
  name: string,
): Packument | undefined {
  const published = packages.find((candidate) => candidate.name === name);
  if (!published) {
    return undefined;
  }
  const versions = Object.fromEntries(
    published.versions.map((version) => {
      const tarball = readFileSync(path.join(root, tarballPath(name, version)));
      return [
        version,
        {
          ...published.manifests?.[version],
          name,
          version,
          dist: {
            tarball: `${origin}${tarballPath(name, version)}`,
            shasum: createHash("sha1").update(tarball).digest("hex"),
            integrity: `sha512-${createHash("sha512").update(tarball).digest("base64")}`,
          },
        },
      ];
    }),
  );
  return {
    name,
    "dist-tags": { latest: published.versions.at(-1) },
    time: Object.fromEntries(
      published.versions.map((version) => [version, PUBLISHED_AT]),
    ),
    versions,
  };
}

/**
 * Starts a registry that publishes every version of `packages`, so a real
 * npm, pnpm or yarn resolves and installs from it without the network. The last version of a package is its
 * `latest`. Tarballs are written under `root`.
 */
export async function startPackageRegistry(
  root: string,
  packages: readonly PublishedPackage[],
): Promise<PackageRegistry> {
  mkdirSync(path.join(root, "tarballs"), { recursive: true });
  for (const { name, versions, manifests } of packages) {
    for (const version of versions) {
      writeTarball(path.join(root, tarballPath(name, version)), {
        "package/package.json": JSON.stringify({
          ...manifests?.[version],
          name,
          version,
          main: "index.js",
        }),
        "package/index.js": "module.exports = {};\n",
      });
    }
  }
  const server: Server = createServer((request, response) => {
    const origin = `http://${request.headers.host}`;
    const route = decodeURIComponent(request.url ?? "/");
    if (route.startsWith("/tarballs/")) {
      response.setHeader("content-type", "application/octet-stream");
      response.end(readFileSync(path.join(root, route)));
      return;
    }
    const found = packument(packages, root, origin, route.slice(1));
    response.statusCode = found ? 200 : 404;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(found ?? { error: "not found" }));
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const address = server.address();
  if (address === null || isString(address)) {
    throw new Error("The registry has no TCP port");
  }
  return {
    url: `http://127.0.0.1:${address.port}/`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

const REGISTRY_ENVIRONMENT = {
  COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
  COREPACK_NPM_REGISTRY: "https://registry.npmjs.org",
  npm_config_offline: "false",
  npm_config_prefer_offline: "false",
  npm_config_audit: "false",
  npm_config_fund: "false",
  npm_config_update_notifier: "false",
  npm_config_userconfig: "",
  npm_config_globalconfig: "",
};

/**
 * Points the npm and pnpm this process starts at `registry`, with their
 * caches under `sandbox`, and returns the function that restores the
 * environment.
 */
export function redirectPackageManagers(
  registry: PackageRegistry,
  sandbox: string,
): () => void {
  const saved = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries({
    ...REGISTRY_ENVIRONMENT,
    npm_config_registry: registry.url,
    npm_config_cache: path.join(sandbox, "npm-cache"),
    npm_config_store_dir: path.join(sandbox, "pnpm-store"),
  })) {
    saved.set(key, process.env[key]);
    process.env[key] = value;
  }
  return () => {
    saved.forEach((value, key) => {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    });
  };
}

/** The version of `name` that `folder` resolves, as the interface check reads it. */
export function installedVersion(
  name: string,
  folder: string,
): string | undefined {
  return resolvePackage(name, folder)?.version;
}
