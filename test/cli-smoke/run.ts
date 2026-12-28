import {
  type ChildProcess,
  execFile,
  spawn,
  spawnSync,
} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { buildProcessInvocation } from "../../src/core/output";
import { listDirectory, readText } from "../helpers/temp";

const root = path.resolve(__dirname, "../..");
const isWindows = process.platform === "win32";
const npm = isWindows ? "npm.cmd" : "npm";
const pnpm = isWindows ? "pnpm.cmd" : "pnpm";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ajs-cli-smoke-"));
const prefix = path.join(temp, "prefix");
const ajs = isWindows
  ? path.join(prefix, "ajs.cmd")
  : path.join(prefix, "bin", "ajs");
const env: NodeJS.ProcessEnv = {
  ...process.env,
  AJS_NO_UPDATE_CHECK: "1",
  CI: "1",
};
const WATCH_MARKER = "cliSmokeReload";
const EDIT_INTERVAL_MS = 2_000;
const WATCH_DEADLINE_MS = 120_000;
const POLL_MS = 500;
const OUTPUT_LIMIT_BYTES = 64 * 1024 * 1024;
const STEP_TIMEOUT_MS = 10 * 60 * 1000;

function spawnInvocation(command: string, args: string[], home = temp) {
  const invocation = buildProcessInvocation(command, args);
  return {
    executable: invocation.executable,
    args: invocation.args,
    options: {
      env: { ...env, HOME: home, USERPROFILE: home },
      windowsVerbatimArguments: invocation.windowsVerbatimArguments,
    },
  };
}

function run(
  command: string,
  args: string[],
  cwd: string,
  home?: string,
): Promise<void> {
  const {
    executable,
    args: spawnArgs,
    options,
  } = spawnInvocation(command, args, home);
  return new Promise((resolve, reject) => {
    const child = execFile(
      executable,
      spawnArgs,
      {
        ...options,
        cwd,
        encoding: "utf8",
        maxBuffer: OUTPUT_LIMIT_BYTES,
        timeout: STEP_TIMEOUT_MS,
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(
            new Error(
              `${path.basename(command)} ${args.join(" ")} failed with ${error.code ?? error.signal}\n${stdout}${stderr}`,
            ),
          );
          return;
        }
        resolve();
      },
    );
    child.stdin?.end();
  });
}

async function installPackedCli(): Promise<void> {
  const packFolder = path.join(temp, "pack");
  fs.mkdirSync(packFolder, { recursive: true });
  await run(
    pnpm,
    ["pack", "--config.ignore-scripts=true", "--pack-destination", packFolder],
    root,
  );
  const tarball = listDirectory(packFolder).find((file) =>
    file.endsWith(".tgz"),
  );
  if (!tarball) {
    throw new Error("pnpm pack did not produce a tarball.");
  }
  await run(
    npm,
    [
      "install",
      "--global",
      "--prefix",
      prefix,
      "--ignore-scripts",
      path.join(packFolder, tarball),
    ],
    temp,
  );
  await run(ajs, ["--version"], temp);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(
  check: () => boolean,
  child: ChildProcess,
  what: string,
): Promise<void> {
  const deadline = Date.now() + WATCH_DEADLINE_MS;
  while (!check()) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`ajs project dev --watch exited before ${what}`);
    }
    if (Date.now() > deadline) {
      throw new Error(`ajs project dev --watch timed out before ${what}`);
    }
    await delay(POLL_MS);
  }
}

function stopTree(child: ChildProcess): void {
  if (child.pid === undefined) {
    return;
  }
  if (isWindows) {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
    });
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch (error) {
    if (!(
      error instanceof Error &&
      "code" in error &&
      error.code === "ESRCH"
    )) {
      throw error;
    }
  }
}

/**
 * Starts `ajs project dev --watch` and edits the module until a rebuild holds
 * one of the edits. The watcher prints nothing once it watches the sources, and
 * an edit made before that is lost, so the edit repeats.
 */
async function verifyWatchReload(app: string): Promise<void> {
  const entry = path.join(app, "src", "index.ts");
  const builtEntry = path.join(app, "dist", "index.js");
  fs.rmSync(path.join(app, "dist"), { recursive: true, force: true });
  const { executable, args, options } = spawnInvocation(ajs, [
    "project",
    "dev",
    "--watch",
  ]);
  const child = spawn(executable, args, {
    ...options,
    cwd: app,
    stdio: ["ignore", "pipe", "pipe"],
    detached: !isWindows,
  });
  const output: string[] = [];
  child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
  child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
  try {
    await waitFor(() => fs.existsSync(builtEntry), child, "its first build");
    let edits = 0;
    let nextEditAt = 0;
    await waitFor(
      () => {
        if (
          fs.existsSync(builtEntry) &&
          readText(builtEntry).includes(WATCH_MARKER)
        ) {
          return true;
        }
        if (Date.now() >= nextEditAt) {
          edits += 1;
          nextEditAt = Date.now() + EDIT_INTERVAL_MS;
          fs.appendFileSync(
            entry,
            `\nexport const ${WATCH_MARKER}${edits} = true;\n`,
          );
        }
        return false;
      },
      child,
      "it rebuilt dist/index.js after src/index.ts changed",
    );
  } catch (error) {
    throw new Error(`${String(error)}\n${output.join("")}`);
  } finally {
    stopTree(child);
  }
}

async function verifyProjectCommands(): Promise<void> {
  const app = path.join(temp, "app");
  await run(
    ajs,
    ["project", "init", "app", "--yes", "--pm", "pnpm", "--no-git-init"],
    temp,
  );
  await run(ajs, ["project", "dev"], app);
  await run(ajs, ["project", "build"], app);
  await run(ajs, ["project", "start"], app);
  await verifyWatchReload(app);
  await run(ajs, ["project", "modules", "list"], app);
  await run(ajs, ["config", "show"], temp);
  await run(
    ajs,
    ["config", "set", "git", "https://github.com/AntelopeJS/interfaces.git"],
    temp,
  );
  await run(ajs, ["config", "get", "git"], temp);
  await run(ajs, ["config", "reset", "--yes"], temp);
}

/** Runs in a home of its own: the project commands rewrite the user config of theirs. */
async function verifyModuleCommands(): Promise<void> {
  const home = path.join(temp, "module-home");
  fs.mkdirSync(home);
  await run(
    ajs,
    ["module", "init", "mod", "--yes", "--pm", "npm", "--no-git-init"],
    home,
    home,
  );
  await run(ajs, ["module", "test"], path.join(home, "mod"), home);
}

async function main(): Promise<void> {
  if (!fs.existsSync(path.join(root, "dist", "index.js"))) {
    throw new Error("Missing dist; run pnpm build first.");
  }
  await installPackedCli();
  const outcomes = await Promise.allSettled([
    verifyProjectCommands(),
    verifyModuleCommands(),
  ]);
  const failures = outcomes.filter((outcome) => outcome.status === "rejected");
  if (failures.length > 0) {
    throw new Error(failures.map(({ reason }) => String(reason)).join("\n"));
  }
}

main()
  .then(() => {
    fs.rmSync(temp, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 500,
    });
  })
  .catch((error: unknown) => {
    console.error(error);
    console.error(`Smoke workspace kept at ${temp}`);
    process.exit(1);
  });
