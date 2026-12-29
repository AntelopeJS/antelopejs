import { existsSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { createLoadedFileMatcher, evictCachedFiles } from "../../utils";
import {
  createInstanceCopy,
  InstanceFolders,
  nextInstanceCopyPath,
  removeInstanceCopy,
} from "../resolution";
import { Logger } from "./module-manager-logger";
import type { ModuleManifest } from "./module-manifest";

const DEFAULT_INSTANCE_ROOT = path.join(os.tmpdir(), "antelopejs-instances");
const LISTED_FOLLOWED_LINKS = 3;

/** Folder, inside a module cache, that holds instance copies of module packages. */
export const INSTANCES_FOLDER = ".instances";

function realFolder(folder: string): string {
  try {
    return realpathSync.native(folder);
  } catch {
    return path.resolve(folder);
  }
}

function warnFollowedLinks(
  moduleId: string,
  folder: string,
  followedLinks: string[],
): void {
  if (followedLinks.length === 0) {
    return;
  }
  const listed = followedLinks.slice(0, LISTED_FOLLOWED_LINKS).join(", ");
  const unlisted = followedLinks.length - LISTED_FOLLOWED_LINKS;
  const more = unlisted > 0 ? ` and ${unlisted} more` : "";
  const links =
    followedLinks.length === 1
      ? "1 link leads"
      : `${followedLinks.length} links lead`;
  Logger.Warn(
    `Module ${moduleId} runs from a copy of ${folder}, where ${links} outside the folder: ${listed}${more}. The copy holds their targets but not the packages installed beside them, so their own dependencies may fail to resolve.`,
  );
}

function evictFolder(folder: string): void {
  evictCachedFiles(createLoadedFileMatcher(folder));
}

/** The runtime whose module runs in place from each folder of the process. */
const runtimesInPlace = new Map<string, ModuleIsolation>();

/**
 * Gives every module instance its own evaluated copy of its package.
 *
 * The first module loaded from a folder uses it in place. Each further module
 * loaded from the same folder (two instances of one package, configured
 * apart) is loaded from an instance copy of that folder, dependencies
 * included, so no module-level state is shared between them.
 *
 * A folder that another runtime of the process uses in place is copied too,
 * so each runtime calls its own providers. That copy resolves the
 * dependencies of the original, which the runtimes share.
 */
export class ModuleIsolation {
  private readonly origins = new Map<string, string>();
  private readonly copies = new Map<string, string>();
  private readonly pendingOrigins = new Map<string, string>();
  private readonly folders = new InstanceFolders();

  constructor(private root = DEFAULT_INSTANCE_ROOT) {}

  /** Sets the folder instance copies are created under. */
  setRoot(root: string): void {
    this.root = root;
  }

  /**
   * The manifest `moduleId` should be loaded from: `manifest` itself, or a
   * relocated copy when another module already loads its folder.
   */
  place(moduleId: string, manifest: ModuleManifest): ModuleManifest {
    const origin = realFolder(manifest.folder);
    const isTaken = [...this.origins].some(
      ([id, taken]) => id !== moduleId && taken === origin,
    );
    const isUsedElsewhere =
      (runtimesInPlace.get(origin) ?? this) !== this && existsSync(origin);
    if (!isTaken && !isUsedElsewhere) {
      return manifest;
    }
    const copy = isTaken
      ? this.createCopy(moduleId, manifest.folder)
      : this.folders.placeApart(manifest.folder, (root) =>
          this.placeCopy(moduleId, manifest.folder, root, true),
        );
    this.pendingOrigins.set(copy, origin);
    return manifest.relocate(copy);
  }

  /** Records that `moduleId` now runs from `manifest`, releasing its previous copy. */
  adopt(moduleId: string, manifest: ModuleManifest): void {
    const folder = manifest.folder;
    const origin = this.pendingOrigins.get(folder) ?? realFolder(folder);
    this.pendingOrigins.delete(folder);
    this.leavePlace(moduleId);
    const previous = this.copies.get(moduleId);
    if (previous && previous !== folder) {
      this.removeCopy(previous);
    }
    this.origins.set(moduleId, origin);
    if (origin === realFolder(folder)) {
      this.copies.delete(moduleId);
      if (!runtimesInPlace.has(origin)) {
        runtimesInPlace.set(origin, this);
      }
      return;
    }
    this.copies.set(moduleId, folder);
  }

  /** Deletes the copy behind a placed manifest that never ran. */
  discard(manifest: ModuleManifest): void {
    if (this.pendingOrigins.delete(manifest.folder)) {
      this.removeCopy(manifest.folder);
    }
  }

  /** Forgets a module that will not run, deleting its copy. */
  forget(moduleId: string): void {
    this.leavePlace(moduleId);
    const copy = this.copies.get(moduleId);
    if (copy) {
      this.removeCopy(copy);
    }
    this.copies.delete(moduleId);
    this.origins.delete(moduleId);
  }

  /** Forgets every module and deletes every copy, once their files are no longer used. */
  releaseAll(): void {
    for (const moduleId of this.origins.keys()) {
      this.leavePlace(moduleId);
    }
    for (const copy of this.copies.values()) {
      this.removeCopy(copy);
    }
    for (const copy of this.pendingOrigins.keys()) {
      this.removeCopy(copy);
    }
    this.folders.release();
    this.copies.clear();
    this.pendingOrigins.clear();
    this.origins.clear();
  }

  /** Frees the folder `moduleId` runs in place from, for the other runtimes. */
  private leavePlace(moduleId: string): void {
    const origin = this.origins.get(moduleId);
    if (
      origin !== undefined &&
      !this.copies.has(moduleId) &&
      runtimesInPlace.get(origin) === this
    ) {
      runtimesInPlace.delete(origin);
    }
  }

  private createCopy(moduleId: string, folder: string): string {
    return this.folders.place(folder, this.root, (root) =>
      this.placeCopy(moduleId, folder, root, false),
    );
  }

  private placeCopy(
    moduleId: string,
    folder: string,
    root: string,
    sharesDependencies: boolean,
  ): string {
    const base = path.join(root, encodeURIComponent(moduleId));
    const copy = nextInstanceCopyPath(base);
    const { followedLinks } = createInstanceCopy(folder, copy, {
      skippedFolder: this.root,
      sharesDependencies,
    });
    warnFollowedLinks(moduleId, folder, followedLinks);
    return copy;
  }

  private removeCopy(copy: string): void {
    evictFolder(copy);
    removeInstanceCopy(copy);
  }
}
