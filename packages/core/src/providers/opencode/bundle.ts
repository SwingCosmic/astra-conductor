import type { ProviderContribution } from "../registry.js";
import { CoreServices } from "../../services/contracts.js";
import type { ServiceResolver } from "../../services/registry.js";
import { opencodeDescriptor } from "./descriptor.js";
import { OpencodeGoAccountProvisioner, OpencodeGoAdapter } from "./adapter.js";
import { createOpencodeGoAuthFlow } from "./auth-flow.js";
import { openCodeGoModelPolicy } from "./model-policy.js";

export function createOpencodeProvider(services: ServiceResolver): ProviderContribution {
  const adapter = new OpencodeGoAdapter(services);
  const provisioner = new OpencodeGoAccountProvisioner(
    services.get(CoreServices.storage),
    services.get(CoreServices.vault),
  );
  const authFlow = createOpencodeGoAuthFlow({ adapter, provisioner });
  return {
    descriptor: opencodeDescriptor,
    account: {
      providerId: "opencode",
      supportedMethods: authFlow.supportedMethods,
      startAuth: (offeringId, method, options) =>
        authFlow.start(offeringId, method, options),
    },
    usage: {
      providerId: "opencode",
      fetchUsage: (account, envelope) => adapter.fetchUsage(account, envelope),
    },
    modelPolicies: [openCodeGoModelPolicy],
  };
}
