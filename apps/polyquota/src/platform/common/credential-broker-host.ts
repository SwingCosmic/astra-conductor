import path from "node:path";
import { homedir } from "node:os";
import {
  brokerRoot,
  localBrokerPackageDirectory,
  DesktopBrokerHost,
} from "@astra-conductor/credentials/host/desktop";

export * from "@astra-conductor/credentials/host/desktop";

export function createPolyQuotaBrokerHost(
  dataDirectory: string,
  env: NodeJS.ProcessEnv = process.env,
  releaseFetch?: typeof fetch,
  homeDirectory = homedir(),
): DesktopBrokerHost {
  const root = brokerRoot(env, homeDirectory);
  const cacheDirectory = path.join(dataDirectory, "credential-sharing");
  const home = path.join(root, "v1");
  const packageDir = localBrokerPackageDirectory(root);
  return new DesktopBrokerHost(home, packageDir, cacheDirectory, false, releaseFetch);
}
