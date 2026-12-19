import type { ProviderContribution } from "../registry.js";
import { CoreServices } from "../../services/contracts.js";
import type { ServiceResolver } from "../../services/registry.js";
import { openAiDescriptor } from "./descriptor.js";
import { CodexAccountProvisioner, CodexAdapter } from "./adapter.js";
import { createCodexAuthFlow } from "./auth-flow.js";
import { codexModelPolicy, openAiApiKeyModelPolicy } from "./model-policy.js";

/** OpenAI 组合工厂：Codex 订阅与 OpenAI API 共享供应商注册，adapter、provisioner、auth-flow 的拼装属于本供应商的知识。 */
export function createOpenAiProvider(services: ServiceResolver): ProviderContribution {
  const adapter = new CodexAdapter(services);
  const provisioner = new CodexAccountProvisioner(
    services.get(CoreServices.storage),
    services.get(CoreServices.vault),
  );
  const authFlow = createCodexAuthFlow({
    adapter,
    provisioner,
    readFile: services.get(CoreServices.files).readText,
    environment: services.get(CoreServices.environment),
    startCallbackServer: services.get(CoreServices.callbackServer).start,
  });
  return {
    descriptor: openAiDescriptor,
    account: {
      providerId: "openai",
      supportedMethods: authFlow.supportedMethods,
      startAuth: (offeringId, method, options) =>
        authFlow.start(offeringId, method, options),
      canUseCurrentCredentials: adapter.canUseCurrentCredentials,
      refreshCredentials: (account, envelope, options) =>
        adapter.refreshCredentials(account, envelope, options.force),
    },
    usage: {
      providerId: "openai",
      fetchUsage: (account, envelope) => adapter.fetchUsage(account, envelope),
      redeemResetCard: (account, envelope, request) =>
        adapter.redeemResetCard(account, envelope, request),
    },
    modelPolicies: [codexModelPolicy, openAiApiKeyModelPolicy],
  };
}
