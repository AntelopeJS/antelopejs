import type { Module } from "./module";

export class ModuleRegistry {
  private modules = new Map<string, Module>();
  /** The `missingPackageFix` of every module registered from now on. */
  missingPackageFix?: string;

  register(module: Module): void {
    module.missingPackageFix = this.missingPackageFix;
    this.modules.set(module.id, module);
  }

  unregister(id: string): void {
    this.modules.delete(id);
  }

  get(id: string): Module | undefined {
    return this.modules.get(id);
  }

  list(): string[] {
    return [...this.modules.keys()];
  }

  clear(): void {
    this.modules.clear();
  }
}
