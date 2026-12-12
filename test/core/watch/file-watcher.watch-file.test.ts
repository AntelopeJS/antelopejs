import { expect } from "chai";
import path from "node:path";
import sinon from "sinon";

import { FileWatcher } from "../../../src/core/runtime";
import { InMemoryFileSystem } from "../../helpers/in-memory-filesystem";
import { readNow } from "../../helpers/read-hashes";

describe("FileWatcher watched files", () => {
  afterEach(() => {
    sinon.restore();
  });

  it("should detect changes to individually watched files", async () => {
    const fs = new InMemoryFileSystem();
    await fs.writeFile("/project/antelope.config.ts", "original");

    const watcher = new FileWatcher(fs);
    const changes: string[] = [];
    watcher.watchFile(
      "/project/antelope.config.ts",
      (path) => changes.push(path),
      { readHashes: await readNow(fs, "/project/antelope.config.ts") },
    );

    await fs.writeFile("/project/antelope.config.ts", "modified");
    await watcher.handleFileChange("/project/antelope.config.ts");

    expect(changes).to.deep.equal([
      path.resolve("/project/antelope.config.ts"),
    ]);
  });

  it("reports an edit made after the project read the file and before it is watched", async () => {
    const fs = new InMemoryFileSystem();
    await fs.writeFile("/project/antelope.config.ts", "read");
    const readHashes = await readNow(fs, "/project/antelope.config.ts");
    await fs.writeFile("/project/antelope.config.ts", "edited");

    const watcher = new FileWatcher(fs);
    const changes: string[] = [];
    watcher.watchFile(
      "/project/antelope.config.ts",
      (path) => changes.push(path),
      { readHashes },
    );
    await watcher.handleFileChange("/project/antelope.config.ts");

    expect(changes).to.deep.equal([
      path.resolve("/project/antelope.config.ts"),
    ]);
  });

  it("refuses to watch a file the project has no read hash for", async () => {
    const fs = new InMemoryFileSystem();
    await fs.writeFile("/project/antelope.config.ts", "edited");

    const watcher = new FileWatcher(fs);

    expect(() =>
      watcher.watchFile("/project/antelope.config.ts", () => {}, {
        readHashes: new Map(),
      }),
    ).to.throw(path.resolve("/project/antelope.config.ts"));
  });

  it("should ignore unchanged watched files", async () => {
    const fs = new InMemoryFileSystem();
    await fs.writeFile("/project/antelope.config.ts", "content");

    const watcher = new FileWatcher(fs);
    const changes: string[] = [];
    watcher.watchFile(
      "/project/antelope.config.ts",
      (path) => changes.push(path),
      { readHashes: await readNow(fs, "/project/antelope.config.ts") },
    );

    await watcher.handleFileChange("/project/antelope.config.ts");

    expect(changes).to.deep.equal([]);
  });

  it("should support multiple listeners on the same watched file", async () => {
    const fs = new InMemoryFileSystem();
    await fs.writeFile("/project/config.ts", "v1");

    const watcher = new FileWatcher(fs);
    const listener1: string[] = [];
    const listener2: string[] = [];
    const readHashes = await readNow(fs, "/project/config.ts");
    watcher.watchFile("/project/config.ts", (p) => listener1.push(p), {
      readHashes,
    });
    watcher.watchFile("/project/config.ts", (p) => listener2.push(p), {
      readHashes,
    });

    await fs.writeFile("/project/config.ts", "v2");
    await watcher.handleFileChange("/project/config.ts");

    expect(listener1).to.have.lengthOf(1);
    expect(listener2).to.have.lengthOf(1);
  });

  it("notifies the creation and the deletion of an optional watched file", async () => {
    const fs = new InMemoryFileSystem();
    const watcher = new FileWatcher(fs);
    const changes: string[] = [];
    watcher.watchFile("/project/.env", (p) => changes.push(p), {
      optional: true,
      readHashes: await readNow(fs, "/project/.env"),
    });

    await fs.writeFile("/project/.env", "A=1");
    await watcher.handleFileChange("/project/.env");
    await fs.rm("/project/.env");
    await watcher.handleFileChange("/project/.env");
    await watcher.handleFileChange("/project/.env");

    const envPath = path.resolve("/project/.env");
    expect(changes).to.deep.equal([envPath, envPath]);
  });

  it("ignores the deletion of a watched file that is not optional", async () => {
    const fs = new InMemoryFileSystem();
    await fs.writeFile("/project/antelope.config.ts", "content");
    const watcher = new FileWatcher(fs);
    const changes: string[] = [];
    watcher.watchFile("/project/antelope.config.ts", (p) => changes.push(p), {
      readHashes: await readNow(fs, "/project/antelope.config.ts"),
    });
    sinon.stub(console, "warn");

    await fs.rm("/project/antelope.config.ts");
    await watcher.handleFileChange("/project/antelope.config.ts");

    expect(changes).to.deep.equal([]);
  });
});
