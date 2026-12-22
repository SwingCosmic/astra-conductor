import type { ProviderContribution } from "../registry.js";
import { CoreServices } from "../../services/contracts.js";
import type { ServiceResolver } from "../../services/registry.js";
import { alibabaDescriptor } from "./descriptor.js";
import { AliyunTokenPlanAdapter, AliyunTokenPlanProvisioner } from "./adapter.js";
import { createAliyunTokenPlanAuthFlow } from "./auth-flow.js";
import {
  aliyunApiKeyModelPolicy,
  aliyunCodingPlanModelPolicy,
  aliyunTokenPlanModelPolicy,
  aliyunTokenPlanSubscriptionModelPolicy,
} from "./model-policy.js";

/**
 * 阿里云百炼 / 千问AI平台组合工厂。按量、Token Plan 与 Coding Plan 三个接入点是 Key 连接，
 * 只提供模型目录与推理；Token Plan 订阅接入点用千问 Device Flow 登录，承载订阅用量。
 * 管理令牌没有刷新协议，账号能力不提供刷新。
 */
export function createAlibabaProvider(services: ServiceResolver): ProviderContribution {
  const storage = services.get(CoreServices.storage);
  const adapter = new AliyunTokenPlanAdapter(services, storage);
  const provisioner = new AliyunTokenPlanProvisioner(
    storage,
    services.get(CoreServices.vault),
  );
  const authFlow = createAliyunTokenPlanAuthFlow({ adapter, provisioner });
  return {
    descriptor: alibabaDescriptor,
    account: {
      providerId: "alibaba",
      supportedMethods: authFlow.supportedMethods,
      startAuth: (offeringId, method, options) =>
        authFlow.start(offeringId, method, options),
      canUseCurrentCredentials: adapter.canUseCurrentCredentials,
    },
    usage: {
      providerId: "alibaba",
      fetchUsage: (account, envelope) => adapter.fetchUsage(account, envelope),
    },
    modelPolicies: [
      aliyunApiKeyModelPolicy,
      aliyunTokenPlanModelPolicy,
      aliyunCodingPlanModelPolicy,
      aliyunTokenPlanSubscriptionModelPolicy,
    ],
  };
}
