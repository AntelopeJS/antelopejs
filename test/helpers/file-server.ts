import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";

import { isString } from "../../src/utils";

/** A server on localhost that answers with the files of a directory. */
export interface FileServer {
  /** The server URL, without a trailing slash. */
  url: string;
  close(): Promise<void>;
}

/** Serves `directory` as plain files, which git reads over its dumb HTTP protocol. */
export async function serveFiles(directory: string): Promise<FileServer> {
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://localhost");
    const file = path.join(directory, pathname);
    if (!existsSync(file)) {
      response.writeHead(404).end();
      return;
    }
    response.end(readFileSync(file));
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const address = server.address();
  if (address === null || isString(address)) {
    throw new Error("The file server has no TCP port");
  }
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
