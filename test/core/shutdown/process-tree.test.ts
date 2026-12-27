import { expect } from "chai";
import { spawn } from "node:child_process";
import { runInNewContext } from "node:vm";

import {
  collectDescendants,
  killProcessTree,
  terminateProcessTree,
} from "../../../src/core/runtime";

interface FakeProcess {
  pid: number;
  parentPid: number;
  ignoresSigterm?: boolean;
  deniesProbe?: boolean;
  /** The liveness poll that finds the process gone, for one slow to exit on `SIGTERM`. */
  exitsOnPoll?: number;
}

interface FakeTable {
  options: {
    platform: NodeJS.Platform;
    listProcesses: () => number[];
    getParentPid: (pid: number) => number | undefined;
    kill: (pid: number, signal: string | number) => void;
    wait: () => Promise<void>;
  };
  signals: Array<{ pid: number; signal: string | number }>;
  alive: Set<number>;
}

function systemError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

function fakeTable(processes: FakeProcess[]): FakeTable {
  const alive = new Set(processes.map((entry) => entry.pid));
  const signals: Array<{ pid: number; signal: string | number }> = [];
  const byPid = new Map(processes.map((entry) => [entry.pid, entry]));
  const polls = new Map<number, number>();
  return {
    alive,
    signals,
    options: {
      platform: "linux",
      listProcesses: () => processes.map((entry) => entry.pid),
      getParentPid: (pid) => byPid.get(pid)?.parentPid,
      kill: (pid, signal) => {
        const entry = byPid.get(pid);
        if (signal === 0) {
          const poll = (polls.get(pid) ?? 0) + 1;
          polls.set(pid, poll);
          if (poll === entry?.exitsOnPoll) {
            alive.delete(pid);
          }
        } else {
          signals.push({ pid, signal });
        }
        if (!alive.has(pid)) {
          throw systemError("ESRCH");
        }
        if (signal === 0) {
          if (entry?.deniesProbe) {
            throw systemError("EPERM");
          }
          return;
        }
        const survivesSigterm = entry?.ignoresSigterm || entry?.exitsOnPoll;
        if (signal === "SIGKILL" || !survivesSigterm) {
          alive.delete(pid);
        }
      },
      wait: () => Promise.resolve(),
    },
  };
}

describe("Process tree", () => {
  describe("collectDescendants", () => {
    it("walks the tree transitively, parents first", () => {
      const table = fakeTable([
        { pid: 1, parentPid: 0 },
        { pid: 10, parentPid: 1 },
        { pid: 20, parentPid: 10 },
        { pid: 30, parentPid: 20 },
        { pid: 40, parentPid: 1 },
      ]);

      expect(collectDescendants(10, table.options)).to.deep.equal([20, 30]);
    });

    it("returns when parent pids loop back to the root", () => {
      const table = fakeTable([
        { pid: 10, parentPid: 30 },
        { pid: 20, parentPid: 10 },
        { pid: 30, parentPid: 20 },
      ]);

      const walk = () => collectDescendants(10, table.options);

      const boundedWalk = (): void => {
        runInNewContext("walk()", { walk }, { timeout: 1000 });
      };

      expect(boundedWalk).to.not.throw();
      expect(walk()).to.deep.equal([20, 30]);
    });

    it("is a no-op outside Linux", () => {
      const table = fakeTable([
        { pid: 10, parentPid: 1 },
        { pid: 20, parentPid: 10 },
      ]);

      expect(
        collectDescendants(10, { ...table.options, platform: "win32" }),
      ).to.deep.equal([]);
      expect(
        collectDescendants(10, { ...table.options, platform: "darwin" }),
      ).to.deep.equal([]);
    });
  });

  describe("killProcessTree", () => {
    it("kills every descendant at once, without a grace period", () => {
      const table = fakeTable([
        { pid: 10, parentPid: 1 },
        { pid: 20, parentPid: 10 },
        { pid: 30, parentPid: 20, ignoresSigterm: true },
      ]);

      const killed = killProcessTree(10, table.options);

      expect(killed).to.deep.equal([20, 30]);
      expect(table.signals).to.deep.equal([
        { pid: 20, signal: "SIGKILL" },
        { pid: 30, signal: "SIGKILL" },
      ]);
      expect(table.alive.has(10)).to.equal(true);
    });
  });

  describe("terminateProcessTree", () => {
    it("terminates descendants and escalates to SIGKILL", async () => {
      const table = fakeTable([
        { pid: 10, parentPid: 1 },
        { pid: 20, parentPid: 10 },
        { pid: 30, parentPid: 20, ignoresSigterm: true },
      ]);

      const terminated = await terminateProcessTree(10, {
        ...table.options,
        gracePeriodMs: 10,
      });

      expect(terminated).to.deep.equal([20, 30]);
      expect(table.signals).to.deep.equal([
        { pid: 20, signal: "SIGTERM" },
        { pid: 30, signal: "SIGTERM" },
        { pid: 30, signal: "SIGKILL" },
      ]);
      expect(table.alive.has(10)).to.equal(true);
      expect(table.alive.has(20)).to.equal(false);
      expect(table.alive.has(30)).to.equal(false);
    });

    it("signals nothing when the process has no descendant", async () => {
      const table = fakeTable([{ pid: 10, parentPid: 1 }]);

      expect(await terminateProcessTree(10, table.options)).to.deep.equal([]);
      expect(table.signals).to.deep.equal([]);
    });

    it("does not signal anything on Windows", async () => {
      const table = fakeTable([
        { pid: 10, parentPid: 1 },
        { pid: 20, parentPid: 10 },
      ]);

      expect(
        await terminateProcessTree(10, {
          ...table.options,
          platform: "win32",
        }),
      ).to.deep.equal([]);
      expect(table.signals).to.deep.equal([]);
    });

    it("kills a real grandchild process", async function () {
      if (process.platform !== "linux") {
        this.skip();
      }
      this.timeout(15000);

      const child = spawn("sh", ["-c", 'sleep 60 & echo "$!"; wait'], {
        stdio: ["ignore", "pipe", "ignore"],
      });
      const grandchildPid = await new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.stdout?.once("data", (chunk: Buffer) =>
          resolve(Number.parseInt(chunk.toString().trim(), 10)),
        );
      });
      expect(grandchildPid).to.be.greaterThan(0);

      const exited = new Promise<void>((resolve) =>
        child.once("exit", () => resolve()),
      );
      const terminated = await terminateProcessTree(child.pid);
      child.kill("SIGTERM");
      await exited;

      expect(terminated).to.include(grandchildPid);
      expect(() => process.kill(grandchildPid, 0)).to.throw();
    });
  });
});

describe("Process tree survivors", () => {
  it("still polls for exit when the grace period is zero", async () => {
    const table = fakeTable([
      { pid: 10, parentPid: 1 },
      { pid: 20, parentPid: 10 },
    ]);

    await terminateProcessTree(10, { ...table.options, gracePeriodMs: 0 });

    expect(table.signals).to.deep.equal([{ pid: 20, signal: "SIGTERM" }]);
  });

  it("sends no SIGKILL to a descendant that exits on the third poll", async () => {
    const table = fakeTable([
      { pid: 10, parentPid: 1 },
      { pid: 20, parentPid: 10, exitsOnPoll: 3 },
    ]);

    await terminateProcessTree(10, table.options);

    expect(table.signals).to.deep.equal([{ pid: 20, signal: "SIGTERM" }]);
  });

  it("escalates to SIGKILL when the probe is denied", async () => {
    const table = fakeTable([
      { pid: 10, parentPid: 1 },
      { pid: 20, parentPid: 10, ignoresSigterm: true, deniesProbe: true },
    ]);

    await terminateProcessTree(10, { ...table.options, gracePeriodMs: 10 });

    expect(table.signals).to.deep.equal([
      { pid: 20, signal: "SIGTERM" },
      { pid: 20, signal: "SIGKILL" },
    ]);
  });
});
