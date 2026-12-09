import anthropicIcon from "./assets/icon/anthropic.svg";
import antigravityIcon from "./assets/icon/antigravity.png";
import apiKeyIcon from "./assets/icon/api-key.svg";
import bigmodelIcon from "./assets/icon/bigmodel.svg";
import claudeIcon from "./assets/icon/claude.svg";
import copilotIcon from "./assets/icon/copilot.svg";
import deepseekIcon from "./assets/icon/deepseek.svg";
import geminiIcon from "./assets/icon/gemini.svg";
import githubIcon from "./assets/icon/github.svg";
import googleIcon from "./assets/icon/google.svg";
import grokIcon from "./assets/icon/grok.svg";
import kimiIcon from "./assets/icon/kimi.svg";
import moonshotIcon from "./assets/icon/moonshot.svg";
import newapiIcon from "./assets/icon/newapi.png";
import openaiIcon from "./assets/icon/openai.svg";
import opencodeIcon from "./assets/icon/opencode.svg";
import xaiIcon from "./assets/icon/xai.svg";
import zaiIcon from "./assets/icon/zai.svg";
import type {
  OfferingRouteConfig,
  PublicAccount,
  PublicAuthInteraction,
  PublicAuthOptionDescriptor,
  PublicOfferingDescriptor,
  PublicProviderDescriptor,
} from "@astra-conductor/contract/common";

/**
 * 本地视觉与枚举文案层。目录、标准名称、CLI 导入路径提示全部来自主进程
 * 快照中的 provider 目录（core 单一来源）；这里只保留图标资产、图标缺失时
 * 的首字符占位、封闭枚举的文本映射和窗口时长等纯展示计算。套餐档位的
 * 匹配发生在主进程（解析结果随快照下发），前端不做任何匹配。
 */

/** 图标资产映射：core 声明 iconKey，UI 持有资产；缺失映射时用首字符占位。 */
const iconAssets: Record<string, string> = {
  openai: openaiIcon,
  codex: openaiIcon,
  anthropic: anthropicIcon,
  claude: claudeIcon,
  google: googleIcon,
  antigravity: antigravityIcon,
  gemini: geminiIcon,
  zai: zaiIcon,
  bigmodel: bigmodelIcon,
  xai: xaiIcon,
  grok: grokIcon,
  moonshot: moonshotIcon,
  kimi: kimiIcon,
  deepseek: deepseekIcon,
  github: githubIcon,
  copilot: copilotIcon,
  opencode: opencodeIcon,
  newapi: newapiIcon,
  "api-key": apiKeyIcon,
};

function lookupIconAsset(iconKey: string | null | undefined): string | undefined {
  if (!iconKey || !Object.hasOwn(iconAssets, iconKey)) return undefined;
  return iconAssets[iconKey];
}

/**
 * 供应商（组织/开发商）层级图标解析：仅查询供应商自身 `iconKey`，
 * 缺失时返回 `undefined` 由 `ProviderMark` 渲染首字符占位，不借用任意子接入点图标。
 */
export function resolveProviderIcon(
  descriptor: Pick<PublicProviderDescriptor, "iconKey"> | null | undefined,
): string | undefined {
  return lookupIconAsset(descriptor?.iconKey);
}

/**
 * 接入点层级图标解析：优先查询 `offering.iconKey`，未命中时回退所属供应商 `provider.iconKey`，
 * 均未命中时返回 `undefined` 由 `ProviderMark` 渲染首字符占位。
 */
export function resolveOfferingIcon(
  offering: Pick<PublicOfferingDescriptor, "iconKey"> | null | undefined,
  provider?: Pick<PublicProviderDescriptor, "iconKey"> | null,
): string | undefined {
  return lookupIconAsset(offering?.iconKey) ?? lookupIconAsset(provider?.iconKey);
}

/**
 * 自定义供应商图标解析：优先使用用户设置的图标 URL；未设置且基于 `new-api` 模板创建时
 * 默认使用 New API 品牌图标；其余模板返回 `undefined` 由调用方回退首字符或通用图标。
 */
export function resolveCustomProviderIcon(
  provider: { icon?: string | null; templateKind?: string | null } | null | undefined,
): string | undefined {
  const customIcon = provider?.icon?.trim();
  if (customIcon) return customIcon;
  if (provider?.templateKind === "new-api") return iconAssets.newapi;
  return undefined;
}

/** 无图标时的占位字符：取展示名的第一个字符大写，不维护逐供应商清单。 */
function fallbackMark(name: string): string {
  return name.charAt(0).toUpperCase() || "?";
}

/**
 * 常见认证方式的固定文本映射，不是供应商事实。认证方式是随目录扩张的
 * 动态集合（无封闭词表）：目录 `sourceLabel` 优先，未知 id 回退为连字符
 * 转空格的原文。
 */
const authMethodTexts: Record<string, string> = {
  "browser-oauth": "浏览器 OAuth",
  "device-code": "设备码",
  "cli-import": "CLI 导入",
  "api-key": "API Key",
};

export function authMethodLabel(method: string): string {
  return authMethodTexts[method] ?? method.replaceAll("-", " ");
}

export interface AuthMethodPresentation {
  id: string;
  label: string;
  interaction: PublicAuthInteraction;
  /** 目录声明的附加选项；展示层只按 type 渲染控件并回传绑定值，不解释语义。 */
  options?: readonly PublicAuthOptionDescriptor[];
}

export interface ProviderPresentation {
  connectionKind?: PublicOfferingDescriptor["connectionKind"];
  routeConfig?: OfferingRouteConfig;
  /** offering id：展示行与账号分组的稳定键。 */
  id: string;
  provider: string;
  name: string;
  description: string;
  mark: string;
  icon?: string;
  websiteUrl?: string;
  authMethods: AuthMethodPresentation[];
  cliImportPath?: string;
}

function toPresentation(
  offering: PublicOfferingDescriptor,
  provider: Pick<PublicProviderDescriptor, "displayName" | "iconKey">,
): ProviderPresentation {
  const icon = resolveOfferingIcon(offering, provider);
  const name = offering.displayName || provider.displayName;
  return {
    connectionKind: offering.connectionKind,
    ...(offering.routeConfig ? { routeConfig: offering.routeConfig } : {}),
    id: offering.id,
    provider: offering.provider,
    name,
    description: offering.description ?? "",
    mark: fallbackMark(name),
    icon,
    websiteUrl: offering.websiteUrl,
    authMethods: offering.authMethods.map((method) => ({
      id: method.method,
      label: method.sourceLabel ?? authMethodLabel(method.method),
      interaction: method.interaction,
      ...(method.options?.length ? { options: method.options } : {}),
    })),
    cliImportPath: offering.authMethods.find((method) => method.method === "cli-import")
      ?.sourcePathHint,
  };
}

/**
 * 把主进程提供的 provider 目录投影为接入页的展示行。目录决定结构与全部
 * 供应商事实；目录为空（例如浏览器预览）时不虚构任何供应商。
 */
export function catalogPresentations(
  catalog: readonly PublicProviderDescriptor[] | null | undefined,
): ProviderPresentation[] {
  if (!catalog?.length) return [];
  const rows: ProviderPresentation[] = [];
  for (const descriptor of catalog) {
    for (const offering of descriptor.offerings) {
      rows.push(toPresentation(offering, descriptor));
    }
  }
  return rows;
}

const LEGACY_API_KEY_PLACEHOLDER = "API Key ••••";

export interface AccountDisplayParts {
  /** 主展示文本：有有效名称时为名称，名称缺失时回退为脱敏标识。 */
  primary: string;
  /** 副展示文本：仅当存在名称且与脱敏标识不同时展示脱敏标识。 */
  secondary?: string;
  /** 是否已有用户显式名称（用于重命名弹窗预填）。 */
  hasCustomName: boolean;
}

/**
 * 统一的账号展示投影：无论订阅还是 API Key，始终采用「名称 + 脱敏标识」两项信息，
 * 名称缺失时回退仅展示脱敏标识，不重复展示脱敏信息也不外露未脱敏原始邮箱。
 */
export function resolveAccountDisplay(
  account: Pick<PublicAccount, "displayName" | "maskedIdentifier" | "publicMetadata">,
  isConnection: boolean,
): AccountDisplayParts {
  const masked = account.maskedIdentifier.trim();
  const display = account.displayName.trim();
  const hasName = isConnection
    ? Boolean(display) && display !== masked && display !== LEGACY_API_KEY_PLACEHOLDER
    : account.publicMetadata?.customDisplayName === true && Boolean(display) && display !== masked;
  if (hasName) {
    return {
      primary: display,
      ...(masked ? { secondary: masked } : {}),
      hasCustomName: true,
    };
  }
  return {
    primary: masked || display,
    hasCustomName: false,
  };
}

/** 未知 offering 在展示层显式显示占位，不回退到第一个展示条目（§12.3）。 */
const unknownPresentation = (offeringId: string, provider: string): ProviderPresentation => ({
  id: offeringId,
  provider,
  name: offeringId,
  description: "",
  mark: fallbackMark(offeringId),
  authMethods: [],
});

export function accountPresentation(
  account: PublicAccount,
  catalog: readonly PublicProviderDescriptor[] | null | undefined,
): ProviderPresentation {
  for (const descriptor of catalog ?? []) {
    const offering = descriptor.offerings.find((item) => item.id === account.offeringId);
    if (offering) return toPresentation(offering, descriptor);
  }
  return unknownPresentation(account.offeringId, account.provider);
}
