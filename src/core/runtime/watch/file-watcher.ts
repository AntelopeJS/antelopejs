import { createHash } from "node:crypto";
import { type FSWatcher, watch } from "node:fs";
import * as path from "node:path";

import type { IFileSystem } from "../../../types";
import { WRITE_TEMP_SUFFIX } from "../../filesystem";
import {
  FileHasher,
  isUnreadablePathError,
  isVanishedPathError,
} from "./file-hasher";
import { MissingFolders } from "./missing-folders";

export type ModuleChangeListener = (moduleId: string) => void;
/**
 * A watched file's change, as SHA-256 hex digests of its content,
 * `undefined` while the file is absent.
 */
export interface FileChange {
  /** The content the watcher last saw, or the one the project read. */
  previousHash: string | undefined;
  hash: string | undefined;
}

export type FileChangeListener = (filePath: string, change: FileChange) => void;

export interface WatchFileOptions {
  /** The file may be absent: its creation and its deletion are changes. */
  optional?: boolean;
  /**
   * The hash of each file as the project read it, `undefined` for a file that
   * was absent. It lists the watched file: once watching starts, a content
   * that differs from its entry is a change.
   */
  readHashes: ReadonlyMap<string, string | undefined>;
}

interface WatchedFile {
  hash: string | undefined;
  optional: boolean;
  listeners: FileChangeListener[];
}

const EXCLUDED_WATCH_DIRS = [".git", "node_modules"];
/** The hash of a file the scan is reading. No content has it. */
const UNREAD_HASH = "";

function isInsideDir(filePath: string, dirPath: string): boolean {
  const relative = path.relative(dirPath, filePath);
  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  );
}

export class FileWatcher {
  private filesHash = new Map<string, { moduleId: string; hash: string }>();
  private moduleFiles = new Map<string, Set<string>>();
  private listeners: ModuleChangeListener[] = [];
  private excludedDirs = new Set(EXCLUDED_WATCH_DIRS);
  private excludedPaths = new Set<string>();
  private watchers = new Map<string, FSWatcher>();
  private watchedDirs = new Set<string>();
  private dirModules = new Map<string, string>();
  private watchedFiles = new Map<string, WatchedFile>();
  private changeChains = new Map<string, Promise<void>>();
  private scanRoots = new Map<string, string>();
  private watchedFileDirs = new Set<string>();
  private missingFolders: MissingFolders;
  private watching = false;
  private stopped = false;

  constructor(
    private fs: IFileSystem,
    private hasher: FileHasher = new FileHasher(fs),
  ) {
    this.missingFolders = new MissingFolders(fs, (root) =>
      this.awaitRoot(root),
    );
  }

  onModuleChanged(listener: ModuleChangeListener): void {
    this.listeners.push(listener);
  }

  excludePath(excludedPath: string): void {
    this.excludedPaths.add(path.resolve(excludedPath));
  }

  async scanModule(
    moduleId: string,
    rootDir: string,
    watchDirs: string[] = [""],
  ): Promise<void> {
    for (const dir of watchDirs) {
      const dirPath = path.join(path.resolve(rootDir), dir);
      this.scanRoots.set(dirPath, moduleId);
      await this.forgetIfVanished(dirPath, () =>
        this.exploreDir(moduleId, dirPath),
      );
    }
  }

  /**
   * Watches `filePath` from the content the project read.
   *
   * @throws Error when `readHashes` does not list `filePath`.
   */
  watchFile(
    filePath: string,
    listener: FileChangeListener,
    { optional = false, readHashes }: WatchFileOptions,
  ): void {
    const resolved = path.resolve(filePath);
    const dir = path.dirname(resolved);

    const existing = this.watchedFiles.get(resolved);
    if (existing) {
      existing.listeners.push(listener);
      return;
    }

    if (!readHashes.has(resolved)) {
      throw new Error(`No hash of ${resolved} as the project read it`);
    }
    this.watchedFiles.set(resolved, {
      hash: readHashes.get(resolved),
      optional,
      listeners: [listener],
    });
    this.watchedFileDirs.add(dir);
    this.watchedDirs.add(dir);
    if (this.watchers.has(dir)) {
      this.enqueueChange(dir, resolved);
    }
  }

  /**
   * Starts the fs watchers. A watched file whose directory starts being
   * watched is checked once against its hash, so an edit made before the
   * watcher ran reaches its listeners. The missing folder of a watched file is
   * watched again once it exists. A scanned folder that is missing is
   * scanned and watched again once it exists.
   *
   * A scan made after this call watches each folder before it reads it, so it
   * misses no edit made meanwhile. Call this again once the scan ends, to
   * watch what the scan could not.
   */
  startWatching(): void {
    if (this.stopped) {
      return;
    }
    this.watching = true;
    for (const root of [...this.scanRoots.keys(), ...this.watchedFileDirs]) {
      if (!this.watchedDirs.has(root)) {
        this.awaitRoot(root);
      }
    }
    for (const dir of this.watchedDirs) {
      if (this.watchers.has(dir)) {
        continue;
      }
      try {
        this.watchDir(dir);
      } catch (err) {
        console.error(`Failed to watch directory ${dir}:`, err);
      }
    }
  }

  private watchDir(dir: string): void {
    const watcher = watch(dir, (event, filename) => {
      if (!filename || (event !== "change" && event !== "rename")) {
        return;
      }
      const fileName = Buffer.isBuffer(filename)
        ? filename.toString()
        : filename;
      const filePath = path.join(dir, fileName);
      this.enqueueChange(dir, filePath);
    });
    watcher.on("error", (err) => {
      console.error(`FileWatcher error for ${dir}:`, err);
    });
    this.watchers.set(dir, watcher);
    this.checkWatchedFilesIn(dir);
  }

  /**
   * Watches a folder that is about to be read. One that cannot be watched is
   * left to `startWatching`, which reports it.
   */
  private watchBeforeReading(dir: string): void {
    if (!this.watching || this.stopped || this.watchers.has(dir)) {
      return;
    }
    try {
      this.watchDir(dir);
    } catch {
      return;
    }
  }

  private checkWatchedFilesIn(dir: string): void {
    for (const filePath of this.watchedFiles.keys()) {
      if (path.dirname(filePath) === dir) {
        this.enqueueChange(dir, filePath);
      }
    }
  }

  stopWatching(): void {
    this.stopped = true;
    for (const watcher of this.watchers.values()) {
      watcher.close();
    }
    this.missingFolders.close();
    this.watchers.clear();
    this.changeChains.clear();
  }

  private enqueueChange(dir: string, filePath: string): void {
    this.enqueue(dir, filePath, async () => {
      await this.handleFileChange(filePath);
      await this.forgetVanishedDir(dir);
    });
  }

  private enqueue(key: string, what: string, task: () => Promise<void>): void {
    const previous = this.changeChains.get(key) ?? Promise.resolve();
    const next = previous.then(task).catch((err: unknown) => {
      console.error(`FileWatcher error handling ${what}:`, err);
    });
    this.changeChains.set(key, next);
  }

  private awaitRoot(root: string): void {
    if (this.watching && !this.stopped) {
      this.enqueue(root, root, () => this.followRoot(root));
    }
  }

  private async followRoot(root: string): Promise<void> {
    if (this.stopped || this.watchedDirs.has(root)) {
      this.missingFolders.forget(root);
      return;
    }
    if (!(await this.missingFolders.follow(root))) {
      return;
    }
    const moduleId =
      this.scanRoots.get(root) ?? this.dirModules.get(path.dirname(root));
    if (moduleId === undefined) {
      this.watchedDirs.add(root);
      this.startWatching();
      return;
    }
    await this.forgetIfVanished(root, () => this.exploreDir(moduleId, root));
    this.startWatching();
    this.notifyModuleChange(moduleId);
  }

  private async forgetVanishedDir(dir: string): Promise<void> {
    if (this.watchers.has(dir) && !(await this.fs.exists(dir))) {
      this.handleRemovedDir(dir);
    }
  }

  private setFileEntry(filePath: string, moduleId: string, hash: string): void {
    const existing = this.filesHash.get(filePath);
    if (existing && existing.moduleId !== moduleId) {
      this.moduleFiles.get(existing.moduleId)?.delete(filePath);
    }
    this.filesHash.set(filePath, { moduleId, hash });
    let files = this.moduleFiles.get(moduleId);
    if (!files) {
      files = new Set();
      this.moduleFiles.set(moduleId, files);
    }
    files.add(filePath);
  }

  private deleteFileEntry(filePath: string): void {
    const existing = this.filesHash.get(filePath);
    if (!existing) {
      return;
    }
    this.filesHash.delete(filePath);
    this.moduleFiles.get(existing.moduleId)?.delete(filePath);
  }

  async handleFileChange(filePath: string): Promise<void> {
    const resolved = path.resolve(filePath);
    if (this.stopped || this.isExcludedPath(resolved)) {
      return;
    }
    try {
      await this.processFileChange(resolved);
    } catch (error) {
      if (!(error instanceof Error && isVanishedPathError(error))) {
        throw error;
      }
      this.handleRemovedPath(resolved);
    }
  }

  private async processFileChange(filePath: string): Promise<void> {
    const watchedFile = this.watchedFiles.get(filePath);
    if (watchedFile) {
      await this.handleWatchedFileChange(filePath, watchedFile);
      return;
    }

    const entry = this.filesHash.get(filePath);
    if (!entry) {
      await this.handleNewPath(filePath);
      return;
    }

    if (!(await this.fs.exists(filePath))) {
      this.handleRemovedPath(filePath);
      return;
    }

    if (!(await this.fs.stat(filePath)).isFile()) {
      return;
    }

    const newHash = await this.hasher.hashFile(filePath);
    if (newHash !== entry.hash) {
      this.setFileEntry(filePath, entry.moduleId, newHash);
      this.notifyModuleChange(entry.moduleId);
    }
  }

  private async handleWatchedFileChange(
    filePath: string,
    entry: WatchedFile,
  ): Promise<void> {
    const exists = await this.fs.exists(filePath);
    if (!exists && !entry.optional) {
      console.warn(`Watched file deleted: ${filePath}`);
      return;
    }

    const newHash = exists ? await this.hasher.hashFile(filePath) : undefined;
    if (newHash === entry.hash) {
      return;
    }

    const change: FileChange = { previousHash: entry.hash, hash: newHash };
    entry.hash = newHash;
    if (this.stopped) {
      return;
    }
    for (const listener of entry.listeners) {
      listener(filePath, change);
    }
  }

  private async handleNewPath(filePath: string): Promise<void> {
    if (!(await this.fs.exists(filePath))) {
      this.handleRemovedDir(filePath);
      return;
    }
    const moduleId = this.dirModules.get(path.dirname(filePath));
    if (!moduleId) {
      return;
    }
    const stat = await this.fs.stat(filePath);
    if (stat.isDirectory()) {
      if (this.watchedDirs.has(filePath) || (await this.isLoop(filePath))) {
        return;
      }
      await this.exploreDir(moduleId, filePath);
      this.startWatching();
      this.notifyModuleChange(moduleId);
      return;
    }
    if (!stat.isFile()) {
      return;
    }

    const hash = await this.hasher.hashFile(filePath);
    if (!(await this.fs.exists(filePath))) {
      return;
    }
    this.setFileEntry(filePath, moduleId, hash);
    this.notifyModuleChange(moduleId);
  }

  private handleRemovedPath(filePath: string): void {
    const entry = this.filesHash.get(filePath);
    if (!entry) {
      this.handleRemovedDir(filePath);
      return;
    }
    this.deleteFileEntry(filePath);
    this.notifyModuleChange(entry.moduleId);
  }

  private handleRemovedDir(dirPath: string): void {
    if (!this.watchedDirs.has(dirPath)) {
      return;
    }
    const moduleId = this.dirModules.get(dirPath);
    this.pruneDir(dirPath);
    if (moduleId) {
      this.notifyModuleChange(moduleId);
    }
  }

  private pruneDir(dirPath: string): void {
    const prefix = `${dirPath}${path.sep}`;
    for (const dir of this.watchedDirs) {
      if (dir !== dirPath && !dir.startsWith(prefix)) {
        continue;
      }
      this.watchedDirs.delete(dir);
      this.dirModules.delete(dir);
      this.changeChains.delete(dir);
      const watcher = this.watchers.get(dir);
      if (watcher) {
        watcher.close();
        this.watchers.delete(dir);
      }
      if (this.scanRoots.has(dir) || this.watchedFileDirs.has(dir)) {
        this.awaitRoot(dir);
      }
    }
    for (const filePath of this.filesHash.keys()) {
      if (filePath.startsWith(prefix)) {
        this.deleteFileEntry(filePath);
      }
    }
  }

  getModuleSignature(moduleId: string): string {
    const files = this.moduleFiles.get(moduleId);
    const entries: string[] = [];
    if (files) {
      for (const filePath of files) {
        const entry = this.filesHash.get(filePath);
        if (entry) {
          entries.push(`${filePath}\0${entry.hash}`);
        }
      }
    }
    entries.sort();
    return createHash("sha256").update(entries.join("\n")).digest("hex");
  }

  private async exploreDir(moduleId: string, dirPath: string): Promise<void> {
    this.watchedDirs.add(dirPath);
    this.dirModules.set(dirPath, moduleId);
    this.watchBeforeReading(dirPath);
    const entries = await this.fs.readdir(dirPath);
    for (const entry of entries) {
      await this.exploreEntry(moduleId, path.join(dirPath, entry));
    }
  }

  private async exploreEntry(
    moduleId: string,
    fullPath: string,
  ): Promise<void> {
    try {
      await this.forgetIfVanished(fullPath, () =>
        this.addEntry(moduleId, fullPath),
      );
    } catch (error) {
      if (!(error instanceof Error && isUnreadablePathError(error))) {
        throw error;
      }
      console.warn(`FileWatcher does not watch ${fullPath}: ${error.message}`);
      this.pruneDir(fullPath);
      this.deleteFileEntry(fullPath);
    }
  }

  private async forgetIfVanished(
    fullPath: string,
    explore: () => Promise<void>,
  ): Promise<void> {
    try {
      await explore();
    } catch (error) {
      if (!(error instanceof Error && isVanishedPathError(error))) {
        throw error;
      }
      this.pruneDir(fullPath);
      this.deleteFileEntry(fullPath);
    }
  }

  private async addEntry(moduleId: string, fullPath: string): Promise<void> {
    if (this.isInsideExcludedPath(fullPath)) {
      return;
    }
    const stat = await this.fs.stat(fullPath);
    if (stat.isFile()) {
      this.setFileEntry(fullPath, moduleId, UNREAD_HASH);
      const unread = this.filesHash.get(fullPath);
      const hash = await this.hasher.hashFile(fullPath);
      if (this.filesHash.get(fullPath) === unread) {
        this.setFileEntry(fullPath, moduleId, hash);
      }
      return;
    }
    if (
      stat.isDirectory() &&
      !this.excludedDirs.has(path.basename(fullPath)) &&
      !(await this.isLoop(fullPath))
    ) {
      await this.exploreDir(moduleId, fullPath);
    }
  }

  /** Whether the folder is a link to one of the explored folders that hold it. */
  private async isLoop(dirPath: string): Promise<boolean> {
    const target = (await this.fs.realpath?.(dirPath)) ?? dirPath;
    for (
      let holder = path.dirname(dirPath);
      target !== dirPath && this.dirModules.has(holder);
      holder = path.dirname(holder)
    ) {
      if ((await this.fs.realpath?.(holder)) === target) {
        return true;
      }
    }
    return false;
  }

  private notifyModuleChange(moduleId: string): void {
    if (this.stopped) {
      return;
    }
    for (const listener of this.listeners) {
      listener(moduleId);
    }
  }

  private isExcludedPath(filePath: string): boolean {
    const normalized = path.normalize(filePath);
    const parts = normalized.split(path.sep);
    return (
      parts.some((part) => this.excludedDirs.has(part)) ||
      this.isInsideExcludedPath(filePath)
    );
  }

  private isInsideExcludedPath(filePath: string): boolean {
    const resolved = path.resolve(filePath);
    return (
      resolved.endsWith(WRITE_TEMP_SUFFIX) ||
      [...this.excludedPaths].some((excludedPath) =>
        isInsideDir(resolved, excludedPath),
      )
    );
  }
}
