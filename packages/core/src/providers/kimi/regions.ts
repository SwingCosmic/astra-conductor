import { KIMI_CODING_CONFIG } from "@omniroute/src/lib/oauth/constants/oauth.ts";
import { AppError } from "../../errors.js";

/**
 * 地区是 Kimi 实现内部选择上游端点的细节：Kimi Code 国内版与国际版是两个接入
 * 点，差异由 offering 声明承载，region 不出现在 descriptor、认证输入或账号元数据。
 */
export type KimiRegion = "mainland-cn" | "global";

const offeringRegions: Record<string, KimiRegion> = {
  "kimi-code-cn": "mainland-cn",
  "kimi-code-global": "global",
};

export function kimiRegionForOffering(offeringId: string): KimiRegion {
  const region = offeringRegions[offeringId];
  if (!region) throw new AppError("validation", `Kimi Code 不提供接入点：${offeringId}`);
  return region;
}

export function serviceName(region: KimiRegion): string {
  return region === "mainland-cn" ? "Kimi Code 国内版" : "Kimi Code 国际版";
}

export interface KimiRegionEndpoints {
  /** Kimi Code API 根地址（用量读取 `{apiBaseUrl}/usages`）。 */
  apiBaseUrl: string;
  deviceCodeUrl: string;
  tokenUrl: string;
}

export const kimiRegionEndpoints: Record<KimiRegion, KimiRegionEndpoints> = {
  "mainland-cn": {
    apiBaseUrl: "https://api.kimi.com/coding/v1",
    deviceCodeUrl: KIMI_CODING_CONFIG.deviceCodeUrl,
    tokenUrl: KIMI_CODING_CONFIG.tokenUrl,
  },
  // 国际版端点来自第三方实现的观测（两个独立来源一致），官方文档尚未列出；
  // 真实账号验收时确认。
  global: {
    apiBaseUrl: "https://api.kimi.ai/coding/v1",
    deviceCodeUrl: "https://auth.kimi.ai/api/oauth/device_authorization",
    tokenUrl: "https://auth.kimi.ai/api/oauth/token",
  },
};

/**
 * Kimi Code 公开 OAuth 客户端（官方 CLI 的 public client id），两个地区共用；
 * 与上游一致允许经 `KIMI_CODING_OAUTH_CLIENT_ID` 覆盖。
 */
export const KIMI_CODE_OAUTH_CLIENT_ID = KIMI_CODING_CONFIG.clientId;
