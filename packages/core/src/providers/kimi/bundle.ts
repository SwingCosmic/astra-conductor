import type { ProviderContribution } from "../registry.js";
import { CoreServices } from "../../services/contracts.js";
import type { ServiceResolver } from "../../services/registry.js";
import { kimiDescriptor } from "./descriptor.js";
import { KimiAccountProvisioner, KimiAdapter } from "./adapter.js";
import { createKimiAuthFlow } from "./auth-flow.js";
import {
  kimiApiKeyModelPolicy,
  kimiCodeCnModelPolicy,
  kimiCodeGlobalModelPolicy,
} from "./model-policy.js";

/**
 * Kimi 组合工厂：Kimi Code 国内版 / 国际版共享同一实现（地区端点由接入点在实现
 * 内部解析），提供 API Key 与设备码两种认证及订阅用量；按量 API 接入点只提供
 * 模型目录与推理。设备码账号随刷新旋转令牌，API Key 无刷新协议。
 */
export function createKimiProvider(services: ServiceResolver): ProviderContribution {
  const storage = services.get(CoreServices.storage);
  const adapter = new KimiAdapter(services, storage);
  const provisioner = new KimiAccountProvisioner(storage, services.get(CoreServices.vault));
  const authFlow = createKimiAuthFlow({ adapter, provisioner });
  return {
    descriptor: kimiDescriptor,
    account: {
      providerId: "kimi",
      supportedMethods: authFlow.supportedMethods,
      startAuth: (offeringId, method, options) => authFlow.start(offeringId, method, options),
      canUseCurrentCredentials: adapter.canUseCurrentCredentials,
      refreshCredentials: (account, envelope, options) =>
        adapter.refreshCredentials(account, envelope, options.force),
    },
    usage: {
      providerId: "kimi",
      fetchUsage: (account, envelope) => adapter.fetchUsage(account, envelope),
    },
    modelPolicies: [kimiCodeCnModelPolicy, kimiCodeGlobalModelPolicy, kimiApiKeyModelPolicy],
  };
}
