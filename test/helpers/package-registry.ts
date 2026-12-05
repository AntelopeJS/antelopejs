import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import path from "node:path";

import { isString, resolvePackage } from "../../src/utils";
import { writeTarball } from "./tarball";

/** A package published to a {@link PackageRegistry}. */
export interface PublishedPackage {
  name: string;
  versions: readonly string[];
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
    {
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
 * Starts a registry that publishes every version of `packages`, each a
 * package with no dependencies, so a real npm, pnpm or yarn resolves and
 * installs from it without the network. The last version of a package is its
 * `latest`. Tarballs are written under `root`.
 */
export async function startPackageRegistry(
  root: string,
  packages: readonly PublishedPackage[],
): Promise<PackageRegistry> {
  mkdirSync(path.join(root, "tarballs"), { recursive: true });
  for (const { name, versions } of packages) {
    for (const version of versions) {
      writeTarball(path.join(root, tarballPath(name, version)), {
        "package/package.json": JSON.stringify({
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

/** The version of `name` that `folder` resolves, as the interface check reads it. */
export function installedVersion(
  name: string,
  folder: string,
): string | undefined {
  return resolvePackage(name, folder)?.version;
}
