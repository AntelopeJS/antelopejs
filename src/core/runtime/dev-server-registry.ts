import * as coreInterfaceBeta from "@antelopejs/interface-core";
import { runAsCapturedCaller } from "@antelopejs/interface-core/internal";
import type {
  DevServerEndpoint,
  DevServerEntry,
  DevServerRegistry,
  RuntimeInfo,
} from "@antelopejs/interface-core/runtime";
import * as runtimeInterfaceBeta from "@antelopejs/interface-core/runtime";
import path from "node:path";

import type { IFileSystem } from "../../types";
import type { ModuleManager } from "../modules";
import { RunningRuntimes } from "./running-runtimes";
import type { ShutdownManager } from "./shutdown/index";
import { isNumber, isObject, isProcessAlive } from "../../utils";

const TEMP_FILE_SUFFIX = ".tmp";
const JSON_INDENT = 2;
const SHUTDOWN_PRIORITY_DEV_REGISTRY = 10;

export interface DevRegistryStoreOptions {
  projectPath: string;
  fs: IFileSystem;
  pid: number;
  startedAt: Date;
}

export class DevRegistryStore {
  private servers: Record<string, DevServerEntry> = {};
  private hasRegisteredServers = false;
  private pendingWrite: Promise<void> = Promise.resolve();

  constructor(private options: DevRegistryStoreOptions) {}

  get registryFilePath(): string {
    return path.join(
      this.options.projectPath,
      runtimeInterfaceBeta.DEV_REGISTRY_PATH,
    );
  }

  async removeOrphanRegistry(): Promise<void> {
    if (!(await this.options.fs.exists(this.registryFilePath))) {
      return;
    }

    const ownerPid = await this.readOwnerPid();
    if (ownerPid !== undefined && isProcessAlive(ownerPid)) {
      return;
    }

    await this.options.fs.rm(this.registryFilePath, { force: true });
  }

  async register(name: string, endpoints: DevServerEndpoint[]): Promise<void> {
    this.servers[name] = { endpoints };
    this.hasRegisteredServers = true;
    await this.writeRegistry();
  }

  async cleanup(): Promise<void> {
    if (!this.hasRegisteredServers) {
      return;
    }

    await this.pendingWrite;
    await this.options.fs.rm(this.registryFilePath, { force: true });
  }

  private async readOwnerPid(): Promise<number | undefined> {
    try {
      const content = await this.options.fs.readFileString(
        this.registryFilePath,
      );
      const registry: unknown = JSON.parse(content);
      return isObject(registry) && isNumber(registry.pid)
        ? registry.pid
        : undefined;
    } catch {
      return undefined;
    }
  }

  private buildRegistry(): DevServerRegistry {
    return {
      pid: this.options.pid,
      startedAt: this.options.startedAt.toISOString(),
      servers: this.servers,
    };
  }

  private writeRegistry(): Promise<void> {
    const write = this.pendingWrite.then(() => this.performWrite());
    this.pendingWrite = write.catch(() => undefined);
    return write;
  }

  private async performWrite(): Promise<void> {
    const filePath = this.registryFilePath;
    const tempPath = `${filePath}${TEMP_FILE_SUFFIX}`;
    await this.options.fs.mkdir(path.dirname(filePath), { recursive: true });
    await this.options.fs.writeFile(
      tempPath,
      `${JSON.stringify(this.buildRegistry(), null, JSON_INDENT)}\n`,
    );
    await this.options.fs.rename(tempPath, filePath);
  }
}

interface ReportedRuntime {
  manager: ModuleManager;
  info: RuntimeInfo;
  store?: DevRegistryStore;
}

const runtimes = new RunningRuntimes<ReportedRuntime>();

export interface RuntimeInterfaceOptions {
  manager: ModuleManager;
  dev: boolean;
  projectPath: string;
  env: string;
  fs: IFileSystem;
  shutdownManager?: ShutdownManager;
}

async function setupDevRegistryStore(
  options: RuntimeInterfaceOptions,
  projectPath: string,
): Promise<DevRegistryStore | undefined> {
  if (!options.dev) {
    return undefined;
  }

  const store = new DevRegistryStore({
    projectPath,
    fs: options.fs,
    pid: process.pid,
    startedAt: new Date(),
  });
  await store.removeOrphanRegistry();
  options.shutdownManager?.register(
    () => store.cleanup(),
    SHUTDOWN_PRIORITY_DEV_REGISTRY,
  );
  return store;
}

export async function registerCoreRuntimeInterface(
  options: RuntimeInterfaceOptions,
): Promise<void> {
  const projectPath = path.resolve(options.projectPath);
  const info: RuntimeInfo = {
    dev: options.dev,
    projectPath,
    env: options.env,
  };
  const store = await setupDevRegistryStore(options, projectPath);

  runtimes.add({ manager: options.manager, info, store });
  runAsCapturedCaller(undefined, () =>
    coreInterfaceBeta.ImplementInterface(runtimeInterfaceBeta, {
      GetRuntimeInfo: runtimes.answer(async ({ info }) => info),
      RegisterDevServer: runtimes.answer(
        async ({ store }, name: string, endpoints: DevServerEndpoint[]) => {
          await store?.register(name, endpoints);
        },
      ),
    }),
  );
}
