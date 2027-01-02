export * from "./types.js";
export * from "./path-guard.js";
export * from "./chat-temp.js";
export * from "./file-policy.js";
export * from "./resource-lock.js";
export * from "./registry.js";
export * from "./dispatcher.js";
export * from "./file/index.js";

import { LocalToolDispatcher, type LocalToolDispatcherConfig } from "./dispatcher.js";
import { registerCoreFileTools } from "./file/index.js";
import { LocalToolRegistry } from "./registry.js";

/**
 * Convenience factory creating a `LocalToolRegistry` pre-populated with the 4 core file tools.
 */
export function createCoreFileToolRegistry(): LocalToolRegistry {
  return registerCoreFileTools(new LocalToolRegistry());
}

/**
 * Convenience factory creating a `LocalToolDispatcher` wired to the 4 core file tools.
 */
export function createCoreFileToolDispatcher(
  config?: Omit<LocalToolDispatcherConfig, "registry"> & {
    readonly registry?: LocalToolRegistry;
  },
): LocalToolDispatcher {
  const registry = config?.registry ?? createCoreFileToolRegistry();
  return new LocalToolDispatcher({
    ...config,
    registry,
  });
}
