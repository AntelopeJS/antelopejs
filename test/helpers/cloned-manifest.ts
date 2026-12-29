import type { InMemoryFileSystem } from "./in-memory-filesystem";

export async function writeClonedManifest(
  fs: InMemoryFileSystem,
  command: string,
): Promise<void> {
  const parts = command.split(" ");
  const folderName = parts[parts.length - 1];
  await fs.writeFile(
    `/cache/${folderName}/package.json`,
    JSON.stringify({ name: "repo", version: "1.0.0" }),
  );
}
