import type { ProviderContribution } from "../registry.js";
import { CoreServices } from "../../services/contracts.js";
import type { ServiceResolver } from "../../services/registry.js";
import { alibabaDescriptor } from "./descriptor.js";
import {
  AliyunTokenPlanAdapter,
  AliyunTokenPlanProvisioner,
  aliyunReauthorizeDisabledReason,
} from "./adapter.js";
import { createAliyunTokenPlanAuthFlow } from "./auth-flow.js";
import {
  aliyunApiKeyModelPolicy,
  aliyunCodingPlanModelPolicy,
  aliyunTokenPlanModelPolicy,
  aliyunTokenPlanSubscriptionModelPolicy,
} from "./model-policy.js";

/** 千问管理令牌到期提前提醒窗口（4 小时，与官方千问 CLI 保持一致）。 */
export const ALIBABA_EXPIRY_WARNING_LEAD_MS = 14_400_000;

/**
 * 阿里云百炼 / 千问AI平台组合工厂。按量、Token Plan 与 Coding Plan 三个接入点是 Key 连接，
 * 只提供模型目录与推理；Token Plan 订阅接入点用千问 Device Flow 登录，承载订阅用量与个人版历史用量分析。
 * 管理令牌没有刷新协议，通过定向重新授权恢复登录。
 */
export function createAlibabaProvider(services: ServiceResolver): ProviderContribution {
  const storage = services.get(CoreServices.storage);
  const clock = services.get(CoreServices.clock);
  const adapter = new AliyunTokenPlanAdapter(services, storage);
  const provisioner = new AliyunTokenPlanProvisioner(
    storage,
    services.get(CoreServices.vault),
    () => clock.now(),
  );
  const authFlow = createAliyunTokenPlanAuthFlow({ adapter, provisioner, storage });
  return {
    descriptor: alibabaDescriptor,
    account: {
      providerId: "alibaba",
      supportedMethods: authFlow.supportedMethods,
      expiryWarningLeadMs: ALIBABA_EXPIRY_WARNING_LEAD_MS,
      supportsTargetedReauthorize: true,
      reauthorizeDisabledReason: aliyunReauthorizeDisabledReason,
      startAuth: (offeringId, method, options) =>
        authFlow.start(offeringId, method, options),
      canUseCurrentCredentials: adapter.canUseCurrentCredentials,
    },
    usage: {
      providerId: "alibaba",
      fetchUsage: (account, envelope) => adapter.fetchUsage(account, envelope),
      analytics: adapter.analytics,
    },
    modelPolicies: [
      aliyunApiKeyModelPolicy,
      aliyunTokenPlanModelPolicy,
      aliyunCodingPlanModelPolicy,
      aliyunTokenPlanSubscriptionModelPolicy,
    ],
  };
}
