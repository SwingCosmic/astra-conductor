import { closeSync, constants, mkdirSync, openSync, realpathSync } from "node:fs";
import path from "node:path";
import { tryLock, unlock } from "fs-native-extensions";

export class ProfileInUseError extends Error {
  constructor(directory: string) {
    super(
      `数据目录正在使用，请先退出使用该目录的桌面版或 Web 服务再切换。目录：${directory}`,
    );
    this.name = "ProfileInUseError";
  }
}

export class DirectoryInUseError extends Error {
  readonly directory: string;
  readonly lockFileName: string;

  constructor(directory: string, lockFileName: string) {
    super(`数据目录正在被其他进程占用（${lockFileName}）：${directory}`);
    this.name = "DirectoryInUseError";
    this.directory = directory;
    this.lockFileName = lockFileName;
  }
}

/** Acquires an exclusive OS kernel file lock on `<directory>/<lockFileName>`. */
export function acquireDirectoryLock(
  directory: string,
  lockFileName: string,
): () => void {
  mkdirSync(directory, { recursive: true });
  const canonical = realpathSync(directory);
  // Never unlink the file. A new opener must contend on the very same file as
  // existing holders, including when two processes race to acquire a free lock.
  const fd = openSync(
    path.join(canonical, lockFileName),
    constants.O_CREAT | constants.O_RDWR | (constants.O_NOFOLLOW ?? 0),
    0o600,
  );
  try {
    if (!tryLock(fd)) {
      throw lockFileName === ".astra-profile.lock"
        ? new ProfileInUseError(canonical)
        : new DirectoryInUseError(canonical, lockFileName);
    }
  } catch (error) {
    closeSync(fd);
    throw error;
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    try {
      unlock(fd);
    } finally {
      closeSync(fd);
    }
  };
}

/** One kernel lock per profile, shared across products, processes and launch modes. */
export function acquireProfileLock(directory: string): () => void {
  return acquireDirectoryLock(directory, ".astra-profile.lock");
}
