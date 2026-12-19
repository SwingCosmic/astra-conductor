import type { ProviderContribution } from "../registry.js";
import { CoreServices } from "../../services/contracts.js";
import type { ServiceResolver } from "../../services/registry.js";
import { googleDescriptor } from "./descriptor.js";
import { AntigravityAccountProvisioner, AntigravityAdapter } from "./adapter.js";
import { createAntigravityAuthFlow } from "./auth-flow.js";
import { antigravityModelPolicy, geminiModelPolicy } from "./model-policy.js";

export function createGoogleProvider(services: ServiceResolver): ProviderContribution {
  const adapter = new AntigravityAdapter(services);
  const storage = services.get(CoreServices.storage);
  const provisioner = new AntigravityAccountProvisioner(
    storage,
    services.get(CoreServices.vault),
  );
  const authFlow = createAntigravityAuthFlow({
    adapter,
    provisioner,
    startCallbackServer: services.get(CoreServices.callbackServer).start,
  });
  return {
    descriptor: googleDescriptor,
    account: {
      providerId: "google",
      supportedMethods: authFlow.supportedMethods,
      startAuth: (offeringId, method, options) =>
        authFlow.start(offeringId, method, options),
      canUseCurrentCredentials: adapter.canUseCurrentCredentials,
      refreshCredentials: (account, envelope, options) =>
        adapter.refreshCredentials(account, envelope, options.force),
    },
    usage: {
      providerId: "google",
      fetchUsage: (account, envelope) =>
        adapter.fetchUsage(account, envelope, storage.snapshots.get(account.id)?.plan),
    },
    modelPolicies: [antigravityModelPolicy, geminiModelPolicy],
  };
}
