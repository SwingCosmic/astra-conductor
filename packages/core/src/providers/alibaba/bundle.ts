import type { ProviderContribution } from "../registry.js";
import type { ServiceResolver } from "../../services/registry.js";
import { alibabaDescriptor } from "./descriptor.js";
import {
  aliyunApiKeyModelPolicy,
  aliyunCodingPlanModelPolicy,
  aliyunTokenPlanModelPolicy,
} from "./model-policy.js";

/**
 * 阿里云百炼 / 千问AI平台组合工厂（第一批：API Key 推理与模型目录）。
 * 复用通用密钥处理，不引入订阅用量或刷新协议。
 */
export function createAlibabaProvider(_services?: ServiceResolver): ProviderContribution {
  return {
    descriptor: alibabaDescriptor,
    modelPolicies: [
      aliyunApiKeyModelPolicy,
      aliyunTokenPlanModelPolicy,
      aliyunCodingPlanModelPolicy,
    ],
  };
}
