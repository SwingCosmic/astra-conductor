import {
  acquireDirectoryLock,
  DirectoryInUseError,
} from "@astra-conductor/core/host/profile-lock";
import { ChatStoreError } from "./ChatStoreError.js";

export const USER_DATA_LOCK_FILE_NAME = ".graph-agent-data.lock";

/**
 * Acquires the exclusive OS kernel lock on `<userDataDir>/.graph-agent-data.lock`.
 * Throws a structured `ChatStoreError("DATA_DIRECTORY_LOCKED")` when already held.
 */
export function acquireUserDataDirectoryLock(directory: string): () => void {
  try {
    return acquireDirectoryLock(directory, USER_DATA_LOCK_FILE_NAME);
  } catch (error) {
    if (error instanceof DirectoryInUseError) {
      throw new ChatStoreError(
        "DATA_DIRECTORY_LOCKED",
        `用户数据目录已被其他进程占用：${error.directory}`,
        { cause: error },
      );
    }
    throw new ChatStoreError(
      "DATA_DIRECTORY_UNAVAILABLE",
      `无法获取用户数据目录独占锁：${directory}`,
      { cause: error },
    );
  }
}
