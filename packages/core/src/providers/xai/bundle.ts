import type { ProviderContribution } from "../registry.js";
import { CoreServices } from "../../services/contracts.js";
import type { ServiceResolver } from "../../services/registry.js";
import { xAiDescriptor } from "./descriptor.js";
import { GrokBuildAccountProvisioner, GrokBuildAdapter } from "./adapter.js";
import { createGrokBuildAuthFlow } from "./auth-flow.js";
import { grokBuildModelPolicy } from "./model-policy.js";

export function createXAiProvider(services: ServiceResolver): ProviderContribution {
  const adapter = new GrokBuildAdapter(services);
  const provisioner = new GrokBuildAccountProvisioner(
    services.get(CoreServices.storage),
    services.get(CoreServices.vault),
  );
  const authFlow = createGrokBuildAuthFlow({
    adapter,
    provisioner,
    readFile: services.get(CoreServices.files).readText,
    environment: services.get(CoreServices.environment),
    startCallbackServer: services.get(CoreServices.callbackServer).start,
  });
  return {
    descriptor: xAiDescriptor,
    account: {
      providerId: "xai",
      supportedMethods: authFlow.supportedMethods,
      startAuth: (offeringId, method, options) =>
        authFlow.start(offeringId, method, options),
      canUseCurrentCredentials: adapter.canUseCurrentCredentials,
      refreshCredentials: (account, envelope, options) =>
        adapter.refreshCredentials(account, envelope, options.force),
    },
    usage: {
      providerId: "xai",
      fetchUsage: (account, envelope) => adapter.fetchUsage(account, envelope),
      redeemResetCard: (account, envelope, request) =>
        adapter.redeemResetCard(account, envelope, request),
    },
    modelPolicies: [grokBuildModelPolicy],
  };
}
