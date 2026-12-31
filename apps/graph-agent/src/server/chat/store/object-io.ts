import { randomUUID } from "node:crypto";
import { open, readdir, rename, rm, stat, type FileHandle } from "node:fs/promises";
import path from "node:path";
import { ChatStoreError } from "./ChatStoreError.js";

const SAFE_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

export function assertSafeObjectId(value: string, label: string): string {
  if (
    typeof value !== "string" ||
    !SAFE_ID_PATTERN.test(value) ||
    value === "." ||
    value === ".."
  ) {
    throw new ChatStoreError(
      "INVALID_OBJECT_ID",
      `非法的外部对象路径标识 (${label}): ${String(value)}`,
    );
  }
  return value;
}

export async function writeAtomicFile(
  targetPath: string,
  data: Uint8Array,
): Promise<void> {
  const dir = path.dirname(targetPath);
  const tempPath = path.join(dir, `.tmp-${path.basename(targetPath)}-${randomUUID()}`);
  let handle: FileHandle | undefined;
  try {
    handle = await open(tempPath, "wx", 0o600);
    await handle.writeFile(data);
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(tempPath, targetPath);
  } catch (error) {
    if (handle) {
      try {
        await handle.close();
      } catch {
        // Ignore close error on cleanup path.
      }
    }
    try {
      await rm(tempPath, { force: true });
    } catch {
      // Ignore temp cleanup error.
    }
    throw error;
  }
}

export async function computeDirectoryBytes(dir: string): Promise<number> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
  let total = 0;
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      total += await computeDirectoryBytes(fullPath);
    } else if (entry.isFile()) {
      try {
        total += (await stat(fullPath)).size;
      } catch {
        // Ignore concurrently removed entry.
      }
    }
  }
  return total;
}
