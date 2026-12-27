import { expect } from "chai";
import { chmod, link, lstat, symlink } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { NodeFileSystem } from "../../src/core/filesystem";
import { InMemoryFileSystem } from "../helpers/in-memory-filesystem";

{
  let registerFileSystem: (this: Mocha.Suite) => void;

  let registerInMemoryFileSystem: (this: Mocha.Suite) => void;
  {
    let fs: InMemoryFileSystem;

    registerInMemoryFileSystem = () => {
      beforeEach(() => {
        fs = new InMemoryFileSystem();
      });

      it("writes, reads and checks existence", async () => {
        expect(await fs.exists("/a.txt")).to.equal(false);
        await fs.writeFile("/a.txt", "hello");
        expect(await fs.readFileString("/a.txt")).to.equal("hello");
        expect(await fs.exists("/a.txt")).to.equal(true);
      });

      it("creates directories and lists entries", async () => {
        await fs.mkdir("/dir/sub", { recursive: true });
        await fs.writeFile("/dir/sub/a.txt", "a");
        await fs.writeFile("/dir/sub/b.txt", "b");
        const entries = await fs.readdir("/dir/sub");
        expect(entries).to.have.members(["a.txt", "b.txt"]);
      });

      it("throws for missing paths and invalid operations", async () => {
        let readError: unknown;
        try {
          await fs.readFile("/missing.txt");
        } catch (err) {
          readError = err;
        }
        expect(readError).to.be.instanceOf(Error);

        let statError: unknown;
        try {
          await fs.stat("/missing");
        } catch (err) {
          statError = err;
        }
        expect(statError).to.be.instanceOf(Error);

        let accessError: unknown;
        try {
          await fs.access("/missing");
        } catch (err) {
          accessError = err;
        }
        expect(accessError).to.be.instanceOf(Error);
      });

      it("handles remove semantics", async () => {
        await fs.writeFile("/file.txt", "data");
        await fs.rm("/file.txt");
        expect(await fs.exists("/file.txt")).to.equal(false);

        await fs.rm("/not-there", { force: true });

        let removeError: unknown;
        try {
          await fs.rm("/not-there");
        } catch (err) {
          removeError = err;
        }
        expect(removeError).to.be.instanceOf(Error);
      });

      it("copies and renames files", async () => {
        await fs.writeFile("/a.txt", "a");
        await fs.copyFile("/a.txt", "/b.txt");
        expect(await fs.readFileString("/b.txt")).to.equal("a");

        await fs.rename("/b.txt", "/c.txt");
        expect(await fs.exists("/b.txt")).to.equal(false);
        expect(await fs.readFileString("/c.txt")).to.equal("a");
      });

      it("supports helper addFile", async () => {
        fs.addFile("/added.txt", "data");
        expect(await fs.readFileString("/added.txt")).to.equal("data");
      });
    };
  }

  let registerNodeFileSystem: (this: Mocha.Suite) => void;
  {
    let fs: NodeFileSystem;

    let tempDir: string;

    registerNodeFileSystem = () => {
      beforeEach(() => {
        fs = new NodeFileSystem();
        tempDir = path.join(os.tmpdir(), `test-${Date.now()}`);
      });

      afterEach(async () => {
        try {
          await fs.rm(tempDir, { recursive: true, force: true });
        } catch {
          return;
        }
      });

      it("writes and reads strings and buffers", async () => {
        await fs.mkdir(tempDir, { recursive: true });
        const filePath = path.join(tempDir, "test.txt");
        await fs.writeFile(filePath, "hello world");
        expect(await fs.readFileString(filePath)).to.equal("hello world");
        expect((await fs.readFile(filePath)).toString("utf-8")).to.equal(
          "hello world",
        );
      });

      it("lists directory contents and stats entries", async () => {
        await fs.mkdir(tempDir, { recursive: true });
        const filePath = path.join(tempDir, "file.txt");
        await fs.writeFile(filePath, "data");
        const entries = await fs.readdir(tempDir);
        expect(entries).to.include("file.txt");
        const stats = await fs.stat(filePath);
        expect(stats.isFile()).to.equal(true);
        expect(stats.isDirectory()).to.equal(false);
      });

      it("checks existence and access", async () => {
        const filePath = path.join(tempDir, "exists.txt");
        expect(await fs.exists(filePath)).to.equal(false);
        await fs.mkdir(tempDir, { recursive: true });
        await fs.writeFile(filePath, "ok");
        expect(await fs.exists(filePath)).to.equal(true);
        await fs.access(filePath);
      });

      it("replaces a file without ever changing the previous one", async () => {
        await fs.mkdir(tempDir, { recursive: true });
        const filePath = path.join(tempDir, "config.ts");
        const previous = path.join(tempDir, "previous.ts");
        await fs.writeFile(filePath, "old");
        await link(filePath, previous);

        await fs.writeFile(filePath, "new");

        expect(await fs.readFileString(previous)).to.equal("old");
        expect(await fs.readFileString(filePath)).to.equal("new");
        expect(await fs.readdir(tempDir)).to.have.members([
          "config.ts",
          "previous.ts",
        ]);
      });

      it("writes through a symbolic link and keeps the file mode", async () => {
        await fs.mkdir(path.join(tempDir, "shared"), { recursive: true });
        const target = path.join(tempDir, "shared", "config.ts");
        const linkPath = path.join(tempDir, "config.ts");
        await fs.writeFile(target, "old");
        await chmod(target, 0o664);
        const { mode } = await fs.stat(target);
        await symlink(target, linkPath, "file");

        await fs.writeFile(linkPath, "new");

        expect((await lstat(linkPath)).isSymbolicLink()).to.equal(true);
        expect(await fs.readFileString(target)).to.equal("new");
        expect((await fs.stat(target)).mode).to.equal(mode);
      });

      it("writes a file whose folder takes no new file", async () => {
        const folder = path.join(tempDir, "read-only");
        const filePath = path.join(folder, "config.ts");
        await fs.mkdir(folder, { recursive: true });
        await fs.writeFile(filePath, "old");
        await chmod(folder, 0o555);

        try {
          await fs.writeFile(filePath, "new");

          expect(await fs.readFileString(filePath)).to.equal("new");
          expect(await fs.readdir(folder)).to.deep.equal(["config.ts"]);
        } finally {
          await chmod(folder, 0o755);
        }
      });

      it("removes its temporary file when the rename fails", async () => {
        const folder = path.join(tempDir, "folder");
        await fs.mkdir(folder, { recursive: true });

        const failure = await fs.writeFile(folder, "new").then(
          () => undefined,
          (error: unknown) => error,
        );

        expect(failure).to.be.instanceOf(Error);
        expect(await fs.readdir(tempDir)).to.deep.equal(["folder"]);
      });

      it("copies and renames files", async () => {
        await fs.mkdir(tempDir, { recursive: true });
        const srcPath = path.join(tempDir, "src.txt");
        const destPath = path.join(tempDir, "dest.txt");
        const renamedPath = path.join(tempDir, "renamed.txt");

        await fs.writeFile(srcPath, "content");
        await fs.copyFile(srcPath, destPath);
        expect(await fs.readFileString(destPath)).to.equal("content");

        await fs.rename(destPath, renamedPath);
        expect(await fs.exists(destPath)).to.equal(false);
        expect(await fs.readFileString(renamedPath)).to.equal("content");
      });
    };
  }

  registerFileSystem = () => {
    describe("InMemoryFileSystem", function () {
      registerInMemoryFileSystem.call(this);
    });
    describe("NodeFileSystem", function () {
      registerNodeFileSystem.call(this);
    });
  };

  describe("FileSystem", function () {
    registerFileSystem.call(this);
  });
}
