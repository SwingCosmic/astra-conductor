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

/** One kernel lock per profile, shared across products, processes and launch modes. */
export function acquireProfileLock(directory: string): () => void {
  mkdirSync(directory, { recursive: true });
  const profile = realpathSync(directory);
  // Never unlink the file. A new opener must contend on the very same file as
  // existing holders, including when two processes race to acquire a free lock.
  const fd = openSync(
    path.join(profile, ".astra-profile.lock"),
    constants.O_CREAT | constants.O_RDWR | (constants.O_NOFOLLOW ?? 0),
    0o600,
  );
  try {
    if (!tryLock(fd)) throw new ProfileInUseError(profile);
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
