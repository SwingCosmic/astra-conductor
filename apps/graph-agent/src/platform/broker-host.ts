import path from "node:path";
import os from "node:os";
import {
  brokerRoot,
  localBrokerPackageDirectory,
  DesktopBrokerHost,
} from "@astra-conductor/credentials/host/desktop";

export function createGraphBrokerHost(
  directory: string,
  existingAuthorizationOnly = false,
  releaseFetch?: typeof fetch,
): DesktopBrokerHost {
  const root = brokerRoot(process.env, os.homedir());
  return new DesktopBrokerHost(
    path.join(root, "v1"),
    localBrokerPackageDirectory(root),
    path.join(directory, "credential-sharing"),
    existingAuthorizationOnly,
    releaseFetch,
  );
}
