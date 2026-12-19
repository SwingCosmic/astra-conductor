import path from "node:path";
import { homedir } from "node:os";
import {
  localBrokerPackageDirectory,
  WindowsBrokerHost,
} from "@astra-conductor/credentials/host/windows";

export * from "@astra-conductor/credentials/host/windows";

export function createPolyQuotaBrokerHost(
  dataDirectory: string,
  env: NodeJS.ProcessEnv = process.env,
  releaseFetch?: typeof fetch,
  homeDirectory = homedir(),
): WindowsBrokerHost {
  const local = env.LOCALAPPDATA ?? path.join(homeDirectory, "AppData", "Local");
  const cacheDirectory = path.join(dataDirectory, "credential-sharing");
  const home = path.join(local, "AstraCredentialBroker", "v1");
  const packageDir = localBrokerPackageDirectory(
    path.join(local, "AstraCredentialBroker"),
  );
  return new WindowsBrokerHost(home, packageDir, cacheDirectory, false, releaseFetch);
}
