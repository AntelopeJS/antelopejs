import { expect } from "chai";
import path from "node:path";
import sinon from "sinon";

import { FileHasher, FileWatcher } from "../../../src/core/runtime";
import { InMemoryFileSystem } from "../../helpers/in-memory-filesystem";
import { readNow } from "../../helpers/read-hashes";

{
  let registerFileWatcher: (this: Mocha.Suite) => void;

  const checkShouldDetectFileChangesFor: (this: Mocha.Suite) => void =
    function () {
      it("should detect file changes for a module", async () => {
        const fs = new InMemoryFileSystem();
        await fs.writeFile("/mod/a.txt", "a");
        await fs.writeFile("/mod/node_modules/ignore.txt", "x");

        const watcher = new FileWatcher(fs);
        await watcher.scanModule("mod", "/mod");

        const changes: string[] = [];
        watcher.onModuleChanged((id) => changes.push(id));

        await fs.writeFile("/mod/a.txt", "b");
        await watcher.handleFileChange("/mod/a.txt");

        expect(changes).to.deep.equal(["mod"]);

        changes.length = 0;
        await watcher.handleFileChange("/mod/node_modules/ignore.txt");
        expect(changes).to.deep.equal([]);
      });

      it("should ignore unchanged files", async () => {
        const fs = new InMemoryFileSystem();
        await fs.writeFile("/mod/a.txt", "a");

        const watcher = new FileWatcher(fs);
        await watcher.scanModule("mod", "/mod");

        const changes: string[] = [];
        watcher.onModuleChanged((id) => changes.push(id));

        await watcher.handleFileChange("/mod/a.txt");
        expect(changes).to.deep.equal([]);
      });

      it("ignores missing files and directories in handleFileChange", async () => {
        const fs = new InMemoryFileSystem();
        await fs.mkdir("/mod/dir", { recursive: true });
        const watcher = new FileWatcher(fs);

        const changes: string[] = [];
        watcher.onModuleChanged((id) => changes.push(id));

        await watcher.handleFileChange("/missing.txt");
        await watcher.handleFileChange("/mod/dir");

        expect(changes).to.deep.equal([]);
      });

      it("adopts a new source file so later edits behave like it was always there", async () => {
        const fs = new InMemoryFileSystem();
        await fs.writeFile("/mod/index.js", "v1");

        const watcher = new FileWatcher(fs);
        await watcher.scanModule("mod", "/mod");

        const changes: string[] = [];
        watcher.onModuleChanged((id) => changes.push(id));

        await fs.writeFile("/mod/page.js", "class Page {}");
        await watcher.handleFileChange("/mod/page.js");
        expect(changes).to.deep.equal(["mod"]);

        changes.length = 0;
        await watcher.handleFileChange("/mod/page.js");
        expect(changes).to.deep.equal([]);

        await fs.writeFile("/mod/page.js", "class Page { render() {} }");
        await watcher.handleFileChange("/mod/page.js");
        expect(changes).to.deep.equal(["mod"]);
      });
    };

  const checkTracksModuleSignatureChangesFor: (this: Mocha.Suite) => void =
    function () {
      it("tracks module signature changes for added, edited, and removed files", async () => {
        const fs = new InMemoryFileSystem();
        await fs.writeFile("/mod/index.js", "v1");

        const watcher = new FileWatcher(fs);
        await watcher.scanModule("mod", "/mod");

        const initial = watcher.getModuleSignature("mod");

        await fs.writeFile("/mod/page.js", "class Page {}");
        await watcher.handleFileChange("/mod/page.js");
        const afterAdd = watcher.getModuleSignature("mod");
        expect(afterAdd).to.not.equal(initial);

        await fs.writeFile("/mod/page.js", "class Page { render() {} }");
        await watcher.handleFileChange("/mod/page.js");
        expect(watcher.getModuleSignature("mod")).to.not.equal(afterAdd);

        await fs.rm("/mod/page.js");
        await watcher.handleFileChange("/mod/page.js");
        expect(watcher.getModuleSignature("mod")).to.equal(initial);
      });

      it("returns to the pre-trigger signature after a transient temp file appears and is removed", async () => {
        const fs = new InMemoryFileSystem();
        await fs.writeFile("/mod/index.js", "v1");

        const watcher = new FileWatcher(fs);
        await watcher.scanModule("mod", "/mod");

        const baseline = watcher.getModuleSignature("mod");

        await fs.writeFile("/mod/index.js.tmp.5678", "intermediate garbage");
        await watcher.handleFileChange("/mod/index.js.tmp.5678");
        expect(watcher.getModuleSignature("mod")).to.not.equal(baseline);

        await fs.rm("/mod/index.js.tmp.5678");
        await watcher.handleFileChange("/mod/index.js.tmp.5678");
        expect(watcher.getModuleSignature("mod")).to.equal(baseline);
      });

      it("watches a directory created at runtime and reloads for it", async () => {
        const fs = new InMemoryFileSystem();
        await fs.writeFile("/mod/index.js", "v1");

        const watcher = new FileWatcher(fs);
        await watcher.scanModule("mod", "/mod");

        const changes: string[] = [];
        watcher.onModuleChanged((id) => changes.push(id));

        await fs.writeFile("/mod/page/page.js", "class Empty {}");
        await watcher.handleFileChange("/mod/page");
        expect(changes).to.deep.equal(["mod"]);

        changes.length = 0;
        await fs.writeFile("/mod/page/page.js", "class Full { render() {} }");
        await watcher.handleFileChange("/mod/page/page.js");
        expect(changes).to.deep.equal(["mod"]);
      });

      it("recurses into nested directories created at runtime", async () => {
        const fs = new InMemoryFileSystem();
        await fs.writeFile("/mod/index.js", "v1");

        const watcher = new FileWatcher(fs);
        await watcher.scanModule("mod", "/mod");

        const changes: string[] = [];
        watcher.onModuleChanged((id) => changes.push(id));

        await fs.writeFile("/mod/category/xy/page.js", "class Xy {}");
        await watcher.handleFileChange("/mod/category");
        expect(changes).to.deep.equal(["mod"]);

        changes.length = 0;
        await fs.writeFile(
          "/mod/category/xy/page.js",
          "class Xy { render() {} }",
        );
        await watcher.handleFileChange("/mod/category/xy/page.js");
        expect(changes).to.deep.equal(["mod"]);
      });

      it("re-adopts a directory that was removed and recreated", async () => {
        const fs = new InMemoryFileSystem();
        await fs.writeFile("/mod/index.js", "v1");

        const watcher = new FileWatcher(fs);
        await watcher.scanModule("mod", "/mod");

        const changes: string[] = [];
        watcher.onModuleChanged((id) => changes.push(id));

        await fs.writeFile("/mod/page/page.js", "class A {}");
        await watcher.handleFileChange("/mod/page");
        expect(changes).to.deep.equal(["mod"]);

        changes.length = 0;
        await fs.rm("/mod/page/page.js");
        await fs.rm("/mod/page");
        await watcher.handleFileChange("/mod/page");
        expect(changes).to.deep.equal(["mod"]);

        changes.length = 0;
        await fs.writeFile("/mod/page/page.js", "class B {}");
        await watcher.handleFileChange("/mod/page");
        expect(changes).to.deep.equal(["mod"]);

        changes.length = 0;
        await fs.writeFile("/mod/page/page.js", "class B { render() {} }");
        await watcher.handleFileChange("/mod/page/page.js");
        expect(changes).to.deep.equal(["mod"]);
      });

      it("clears the module signature contribution of a removed directory", async () => {
        const fs = new InMemoryFileSystem();
        await fs.writeFile("/mod/index.js", "v1");

        const watcher = new FileWatcher(fs);
        await watcher.scanModule("mod", "/mod");

        const baseline = watcher.getModuleSignature("mod");

        await fs.writeFile("/mod/page/page.js", "class A {}");
        await watcher.handleFileChange("/mod/page");
        expect(watcher.getModuleSignature("mod")).to.not.equal(baseline);

        await fs.rm("/mod/page/page.js");
        await fs.rm("/mod/page");
        await watcher.handleFileChange("/mod/page");
        expect(watcher.getModuleSignature("mod")).to.equal(baseline);
      });
    };

  const checkIgnoresANewDirectoryThat: (this: Mocha.Suite) => void =
    function () {
      it("ignores a new directory that has no owning module", async () => {
        const fs = new InMemoryFileSystem();
        await fs.writeFile("/project/antelope.config.ts", "x");

        const watcher = new FileWatcher(fs);
        watcher.watchFile("/project/antelope.config.ts", () => {}, {
          readHashes: await readNow(fs, "/project/antelope.config.ts"),
        });

        const changes: string[] = [];
        watcher.onModuleChanged((id) => changes.push(id));

        await fs.mkdir("/project/newdir", { recursive: true });
        await watcher.handleFileChange("/project/newdir");

        expect(changes).to.deep.equal([]);
      });

      it("ignores a node_modules directory created at runtime", async () => {
        const fs = new InMemoryFileSystem();
        await fs.writeFile("/mod/index.js", "v1");

        const watcher = new FileWatcher(fs);
        await watcher.scanModule("mod", "/mod");

        const changes: string[] = [];
        watcher.onModuleChanged((id) => changes.push(id));

        await fs.writeFile("/mod/node_modules/dep/index.js", "x");
        await watcher.handleFileChange("/mod/node_modules");

        expect(changes).to.deep.equal([]);
      });

      it("does not notify module changes after stopWatching", async () => {
        const fs = new InMemoryFileSystem();
        await fs.writeFile("/mod/a.txt", "a");

        const watcher = new FileWatcher(fs);
        await watcher.scanModule("mod", "/mod");

        const changes: string[] = [];
        watcher.onModuleChanged((id) => changes.push(id));

        watcher.stopWatching();

        await fs.writeFile("/mod/a.txt", "b");
        await watcher.handleFileChange("/mod/a.txt");

        expect(changes).to.deep.equal([]);
      });

      it("does not adopt or re-arm watchers for a new directory after stopWatching", async () => {
        const fs = new InMemoryFileSystem();
        await fs.writeFile("/mod/index.js", "v1");

        const watcher = new FileWatcher(fs);
        await watcher.scanModule("mod", "/mod");
        watcher.startWatching();

        const changes: string[] = [];
        watcher.onModuleChanged((id) => changes.push(id));

        watcher.stopWatching();

        await fs.writeFile("/mod/page/page.js", "class Empty {}");
        await watcher.handleFileChange("/mod/page");
        watcher.startWatching();

        expect(changes).to.deep.equal([]);
        expect(watcher["watchers"].size).to.equal(0);
      });

      it("does not notify watched-file listeners after stopWatching", async () => {
        const fs = new InMemoryFileSystem();
        await fs.writeFile("/project/antelope.config.ts", "original");

        const watcher = new FileWatcher(fs);
        const changes: string[] = [];
        watcher.watchFile(
          "/project/antelope.config.ts",
          (p) => changes.push(p),
          { readHashes: await readNow(fs, "/project/antelope.config.ts") },
        );

        watcher.stopWatching();

        await fs.writeFile("/project/antelope.config.ts", "modified");
        await watcher.handleFileChange("/project/antelope.config.ts");

        expect(changes).to.deep.equal([]);
      });

      it("skips excluded directories when scanning", async () => {
        const fs = new InMemoryFileSystem();
        await fs.writeFile("/mod/.git/ignored.txt", "x");
        await fs.writeFile("/mod/node_modules/ignored.txt", "y");
        await fs.writeFile("/mod/src/ok.txt", "z");

        const hasher = sinon.createStubInstance(FileHasher);
        hasher.hashFile.resolves("hash");
        const watcher = new FileWatcher(fs, hasher);

        await watcher.scanModule("mod", "/mod");

        const hashedFiles = hasher.hashFile
          .getCalls()
          .map((call) => call.args[0]);
        expect(hashedFiles).to.include(path.resolve("/mod/src/ok.txt"));
        expect(hashedFiles).to.not.include(
          path.resolve("/mod/.git/ignored.txt"),
        );
        expect(hashedFiles).to.not.include(
          path.resolve("/mod/node_modules/ignored.txt"),
        );
      });

      it("skips excluded paths when scanning and on change events", async () => {
        const fs = new InMemoryFileSystem();
        await fs.writeFile("/project/index.js", "v1");
        await fs.writeFile("/project/.antelope/dev.json", "{}");
        await fs.writeFile("/project/.antelope/cache/manifest.json", "{}");

        const hasher = sinon.createStubInstance(FileHasher);
        hasher.hashFile.resolves("hash");
        const watcher = new FileWatcher(fs, hasher);
        watcher.excludePath("/project/.antelope");
        await watcher.scanModule("mod", "/project");

        const hashedFiles = hasher.hashFile
          .getCalls()
          .map((call) => call.args[0]);
        expect(hashedFiles).to.deep.equal([path.resolve("/project/index.js")]);

        const changes: string[] = [];
        watcher.onModuleChanged((id) => changes.push(id));
        await fs.writeFile("/project/.antelope/dev.json.tmp", "{}");
        await watcher.handleFileChange("/project/.antelope/dev.json.tmp");
        await watcher.handleFileChange("/project/.antelope");

        expect(changes).to.deep.equal([]);
      });
    };

  const checkTreatsAFileThatVanishes: (this: Mocha.Suite) => void =
    function () {
      it("treats a file that vanishes while handling its change as removed", async () => {
        const fs = new InMemoryFileSystem();
        await fs.writeFile("/mod/a.txt", "a");

        const watcher = new FileWatcher(fs);
        await watcher.scanModule("mod", "/mod");
        const baseline = watcher.getModuleSignature("mod");
        await fs.writeFile("/mod/b.txt", "b");
        await watcher.handleFileChange("/mod/b.txt");

        const changes: string[] = [];
        watcher.onModuleChanged((id) => changes.push(id));
        const vanished = Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        sinon.stub(fs, "stat").rejects(vanished);

        await watcher.handleFileChange("/mod/b.txt");

        expect(changes).to.deep.equal(["mod"]);
        expect(watcher.getModuleSignature("mod")).to.equal(baseline);
      });

      it("still reports errors other than a vanished path", async () => {
        const fs = new InMemoryFileSystem();
        await fs.writeFile("/mod/a.txt", "a");

        const watcher = new FileWatcher(fs);
        await watcher.scanModule("mod", "/mod");
        const denied = Object.assign(new Error("EACCES"), { code: "EACCES" });
        sinon.stub(fs, "stat").rejects(denied);

        await watcher.handleFileChange("/mod/a.txt").then(
          () => expect.fail("expected the change to fail"),
          (error: unknown) => expect(error).to.equal(denied),
        );
      });
    };

  registerFileWatcher = () => {
    describe("should detect file changes for a module", function () {
      checkShouldDetectFileChangesFor.call(this);
    });

    describe("tracks module signature changes for added, edited, and removed files", function () {
      checkTracksModuleSignatureChangesFor.call(this);
    });

    describe("ignores a new directory that has no owning module", function () {
      checkIgnoresANewDirectoryThat.call(this);
    });

    describe("treats a file that vanishes while handling its change as removed", function () {
      checkTreatsAFileThatVanishes.call(this);
    });
  };

  describe("FileWatcher", function () {
    registerFileWatcher.call(this);
  });
}

describe("FileWatcher scan while watching", () => {
  async function expectScanToSee(
    change: (fs: InMemoryFileSystem) => Promise<string>,
  ): Promise<void> {
    const fs = new InMemoryFileSystem();
    await fs.writeFile("/mod/dir/a.txt", "old");
    const watcher = new FileWatcher(fs);
    const readFile = fs.readFile.bind(fs);
    const read = sinon.stub(fs, "readFile").callsFake(readFile);
    read.onFirstCall().callsFake(async (filePath) => {
      const old = await readFile(filePath);
      await watcher.handleFileChange(await change(fs));
      return old;
    });

    await watcher.scanModule("mod", "/mod");

    const reference = new FileWatcher(fs);
    await reference.scanModule("mod", "/mod");
    expect(watcher.getModuleSignature("mod")).to.equal(
      reference.getModuleSignature("mod"),
    );
  }

  it("keeps an edit handled while the scan reads the file (fails on a scan that stores the content it read before)", async () => {
    await expectScanToSee(async (fs) => {
      await fs.writeFile("/mod/dir/a.txt", "new");
      return "/mod/dir/a.txt";
    });
  });

  it("forgets a file deleted while the scan reads it (fails on a scan that stores a file whose deletion was handled)", async () => {
    await expectScanToSee(async (fs) => {
      await fs.rm("/mod/dir/a.txt");
      return "/mod/dir/a.txt";
    });
  });

  it("forgets a file whose folder is moved away while the scan reads it (fails on a scan that only checks for a change of the file)", async () => {
    await expectScanToSee(async (fs) => {
      await fs.rename("/mod/dir", "/away");
      return "/mod/dir";
    });
  });
});

describe("FileWatcher path spelling", () => {
  it("matches a change reported under another spelling of a scanned path", async () => {
    const fs = new InMemoryFileSystem();
    await fs.writeFile("/mod/a.txt", "a");

    const watcher = new FileWatcher(fs);
    await watcher.scanModule("mod", "/mod/");

    const changes: string[] = [];
    watcher.onModuleChanged((id) => changes.push(id));

    await fs.writeFile("/mod/a.txt", "b");
    await watcher.handleFileChange("/mod/./a.txt");

    expect(changes).to.deep.equal(["mod"]);
  });
});
