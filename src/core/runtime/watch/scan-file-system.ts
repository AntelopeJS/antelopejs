import {
  readdirSync,
  readFileSync,
  realpathSync,
  type Stats,
  statSync,
} from "node:fs";

import { NodeFileSystem } from "../../filesystem";

/** How long calls may follow one another before the event loop gets a turn. */
const MAX_BUSY_MS = 5;
/** The largest file read in one call. A larger one is read in the background. */
const MAX_DIRECT_READ_BYTES = 256 * 1024;

/**
 * The file system for scanning a tree of many small files. A cached file is
 * read in a fraction of the time that handing the call to the thread pool
 * takes, so it reads on the calling thread and gives the event loop a turn
 * every {@link MAX_BUSY_MS}.
 */
export class ScanFileSystem extends NodeFileSystem {
  private busySince = 0;

  async readFile(filePath: string): Promise<Buffer> {
    const stat = await this.stat(filePath);
    return stat.isFile() && stat.size <= MAX_DIRECT_READ_BYTES
      ? readFileSync(filePath)
      : super.readFile(filePath);
  }

  async readdir(dirPath: string): Promise<string[]> {
    await this.shareEventLoop();
    return readdirSync(dirPath);
  }

  async stat(filePath: string): Promise<Stats> {
    await this.shareEventLoop();
    return statSync(filePath);
  }

  async realpath(filePath: string): Promise<string> {
    await this.shareEventLoop();
    return realpathSync.native(filePath);
  }

  private async shareEventLoop(): Promise<void> {
    if (performance.now() - this.busySince < MAX_BUSY_MS) {
      return;
    }
    await new Promise((resolve) => setImmediate(resolve));
    this.busySince = performance.now();
  }
}
