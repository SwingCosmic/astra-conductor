import { acquireProfileLock, ProfileInUseError } from "../src/host/profile-lock.ts";

// Hold the descriptor until the parent kills this process. No JS cleanup runs.
process.on("disconnect", () => process.exit(0));
try {
  acquireProfileLock(process.argv[2]);
  process.send?.("locked");
} catch (error) {
  if (!(error instanceof ProfileInUseError)) throw error;
  process.send?.("busy");
}
