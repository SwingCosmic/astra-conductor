import alibabaIcon from "./assets/icon/alibaba.svg";
import anthropicIcon from "./assets/icon/anthropic.svg";
import antigravityIcon from "./assets/icon/antigravity.png";
import apiKeyIcon from "./assets/icon/api-key.svg";
import bigmodelIcon from "./assets/icon/bigmodel.svg";
import claudeIcon from "./assets/icon/claude.svg";
import cohereIcon from "./assets/icon/cohere.svg";
import copilotIcon from "./assets/icon/copilot.svg";
import openrouterIcon from "./assets/icon/openrouter.svg";
import deepseekIcon from "./assets/icon/deepseek.svg";
import geminiIcon from "./assets/icon/gemini.svg";
import githubIcon from "./assets/icon/github.svg";
import googleIcon from "./assets/icon/google.svg";
import grokIcon from "./assets/icon/grok.svg";
import kimiDarkIcon from "./assets/icon/kimi-dark.svg";
import kimiIcon from "./assets/icon/kimi.svg";
import metaIcon from "./assets/icon/meta.svg";
import mimoIcon from "./assets/icon/mimo.png";
import minimaxIcon from "./assets/icon/minimax.svg";
import moonshotIcon from "./assets/icon/moonshot.svg";
import newapiIcon from "./assets/icon/newapi.png";
import openaiIcon from "./assets/icon/openai.svg";
import opencodeDarkIcon from "./assets/icon/opencode-dark.svg";
import opencodeIcon from "./assets/icon/opencode.svg";
import qwenIcon from "./assets/icon/qwen.svg";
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
import type { ResolvedColorScheme } from "./theme/registry";

/**
 * 本地视觉与枚举文案层。目录、标准名称、CLI 导入路径提示全部来自主进程
 * 快照中的 provider 目录（core 单一来源）；这里只保留图标资产、图标缺失时
 * 的首字符占位、封闭枚举的文本映射和窗口时长等纯展示计算。套餐档位的
 * 匹配发生在主进程（解析结果随快照下发），前端不做任何匹配。
 */

export type IconAssetKind = "monochrome" | "color" | "self-backed";

export type IconPlateStrategy = "theme" | "none" | "high-contrast";

export interface IconAssetMeta {
  /** 浅色背景主资产（无官方深色变体时的默认资产）。 */
  readonly light: string;
  /** 官方发布或明确授权的深色背景变体；缺省时复用 light。 */
  readonly dark?: string;
  /** 视觉与渲染类别：单色（走 mask-image + currentColor）/ 彩色透明标 / 自带实色底板。 */
  readonly kind: IconAssetKind;
  /**
   * 容器托底策略：
   * - theme：大图标采用主题柔和容器（--surface / --surface-subtle），小图标去硬底板
   * - none：自带实色底板与边界，大/小图标均不额外叠底板
   * - high-contrast：大/小图标均使用高对比中性底板（--surface-icon-plate），用于外部自定义 URL
   */
  readonly plate: IconPlateStrategy;
  /** 资产来源、许可证与允许改色说明。 */
  readonly source: string;
}

export interface ResolvedIconDisplay {
  readonly src: string;
  readonly kind: IconAssetKind;
  readonly plate: IconPlateStrategy;
}

const openaiMeta: IconAssetMeta = {
  light: openaiIcon,
  kind: "monochrome",
  plate: "theme",
  source: "OmniRoute openai.svg (MIT); monochrome fill set to currentColor",
};

/** 图标资产元数据映射：core 声明 iconKey，UI 持有资产与深浅渲染策略；缺失映射时用首字符占位。 */
export const ICON_ASSET_META: Readonly<Record<string, IconAssetMeta>> = {
  openai: openaiMeta,
  codex: openaiMeta,
  anthropic: {
    light: anthropicIcon,
    kind: "monochrome",
    plate: "theme",
    source: "OmniRoute anthropic.svg (MIT); monochrome fill set to currentColor",
  },
  claude: {
    light: claudeIcon,
    kind: "color",
    plate: "theme",
    source: "OmniRoute claude.svg (MIT); unmodified",
  },
  google: {
    light: googleIcon,
    kind: "color",
    plate: "theme",
    source: "OmniRoute google.svg (MIT); unmodified",
  },
  antigravity: {
    light: antigravityIcon,
    kind: "color",
    plate: "theme",
    source: "Antigravity official PNG; unmodified",
  },
  gemini: {
    light: geminiIcon,
    kind: "color",
    plate: "theme",
    source: "OmniRoute gemini.svg (MIT); unmodified",
  },
  zai: {
    light: zaiIcon,
    kind: "self-backed",
    plate: "none",
    source: "ZCode logo-zai.svg; unmodified",
  },
  bigmodel: {
    light: bigmodelIcon,
    kind: "color",
    plate: "theme",
    source: "ZCode logo-bigmodel.svg; unmodified",
  },
  xai: {
    light: xaiIcon,
    kind: "monochrome",
    plate: "theme",
    source: "OmniRoute xai.svg (MIT); native currentColor",
  },
  grok: {
    light: grokIcon,
    kind: "monochrome",
    plate: "theme",
    source: "OmniRoute grok.svg (MIT); monochrome fill set to currentColor",
  },
  moonshot: {
    light: moonshotIcon,
    kind: "monochrome",
    plate: "theme",
    source: "OmniRoute moonshot.svg (MIT); native currentColor",
  },
  kimi: {
    light: kimiIcon,
    dark: kimiDarkIcon,
    kind: "self-backed",
    plate: "none",
    source:
      "OmniRoute kimi-logomark-light.svg & kimi-logomark-dark.svg (MIT); unmodified",
  },
  openrouter: {
    light: openrouterIcon,
    kind: "monochrome",
    plate: "theme",
    source: "OmniRoute openrouter.svg (MIT); unmodified",
  },
  deepseek: {
    light: deepseekIcon,
    kind: "color",
    plate: "theme",
    source: "OmniRoute deepseek.svg (MIT); unmodified",
  },
  github: {
    light: githubIcon,
    kind: "monochrome",
    plate: "theme",
    source:
      "Primer Octicons mark-github-24.svg (MIT); monochrome fill set to currentColor",
  },
  copilot: {
    light: copilotIcon,
    kind: "monochrome",
    plate: "theme",
    source: "GitHub official mark; monochrome fill set to currentColor",
  },
  opencode: {
    light: opencodeIcon,
    dark: opencodeDarkIcon,
    kind: "color",
    plate: "theme",
    source:
      "opencode.ai/brand via ZCode model-provider-opencode-light/dark.svg; unmodified",
  },
  newapi: {
    light: newapiIcon,
    kind: "color",
    plate: "theme",
    source: "New API web/public/logo.png; unmodified",
  },
  qwen: {
    light: qwenIcon,
    kind: "monochrome",
    plate: "theme",
    source: "OmniRoute qwen.svg (MIT); monochrome fill set to currentColor",
  },
  alibaba: {
    light: alibabaIcon,
    kind: "color",
    plate: "theme",
    source: "OmniRoute alibaba.svg (MIT); unmodified",
  },
  cohere: {
    light: cohereIcon,
    kind: "color",
    plate: "theme",
    source: "OmniRoute cohere.svg (MIT); unmodified",
  },
  minimax: {
    light: minimaxIcon,
    kind: "color",
    plate: "theme",
    source: "OmniRoute minimax.svg (MIT); unmodified",
  },
  meta: {
    light: metaIcon,
    kind: "color",
    plate: "theme",
    source: "OmniRoute meta.svg (MIT); unmodified",
  },
  mimo: {
    light: mimoIcon,
    kind: "self-backed",
    plate: "none",
    source: "ZCode model-provider-xiaomi-mimo.png (renamed to mimo.png); unmodified",
  },
  "api-key": {
    light: apiKeyIcon,
    kind: "monochrome",
    plate: "theme",
    source: "Repository authored generic key vector; currentColor",
  },
};

const assetUrlToMeta = new Map<string, IconAssetMeta>();
for (const meta of Object.values(ICON_ASSET_META)) {
  if (!assetUrlToMeta.has(meta.light)) assetUrlToMeta.set(meta.light, meta);
  if (meta.dark && !assetUrlToMeta.has(meta.dark)) assetUrlToMeta.set(meta.dark, meta);
}

export function getIconAssetMeta(
  iconKey: string | null | undefined,
): IconAssetMeta | undefined {
  if (!iconKey || !Object.hasOwn(ICON_ASSET_META, iconKey)) return undefined;
  return ICON_ASSET_META[iconKey];
}

function resolveMetaSrc(
  meta: IconAssetMeta,
  scheme: ResolvedColorScheme = "light",
): string {
  return scheme === "dark" && meta.dark ? meta.dark : meta.light;
}

/**
 * 将图标输入（内置资产 URL、外部自定义 URL 或结构化 `IconAssetMeta`）按当前明暗极性
 * 解析为渲染所需三元组 `{ src, kind, plate }`。未知外部 URL 一律归为 `color + high-contrast`。
 */
export function resolveIconDisplay(
  icon: string | IconAssetMeta | null | undefined,
  scheme: ResolvedColorScheme = "light",
): ResolvedIconDisplay | undefined {
  if (!icon) return undefined;
  if (typeof icon !== "string") {
    return {
      src: resolveMetaSrc(icon, scheme),
      kind: icon.kind,
      plate: icon.plate,
    };
  }
  const trimmed = icon.trim();
  if (!trimmed) return undefined;
  const builtin = assetUrlToMeta.get(trimmed);
  if (builtin) {
    return {
      src: resolveMetaSrc(builtin, scheme),
      kind: builtin.kind,
      plate: builtin.plate,
    };
  }
  return {
    src: trimmed,
    kind: "color",
    plate: "high-contrast",
  };
}

/**
 * 供应商（组织/开发商）层级图标元数据解析：仅查询供应商自身 `iconKey`，
 * 缺失时返回 `undefined` 由 `ProviderMark` 渲染首字符占位。
 */
export function resolveProviderIconMeta(
  descriptor: Pick<PublicProviderDescriptor, "iconKey"> | null | undefined,
): IconAssetMeta | undefined {
  return getIconAssetMeta(descriptor?.iconKey);
}

/**
 * 供应商（组织/开发商）层级图标解析：仅查询供应商自身 `iconKey`，
 * 缺失时返回 `undefined` 由 `ProviderMark` 渲染首字符占位，不借用任意子接入点图标。
 */
export function resolveProviderIcon(
  descriptor: Pick<PublicProviderDescriptor, "iconKey"> | null | undefined,
  scheme: ResolvedColorScheme = "light",
): string | undefined {
  const meta = resolveProviderIconMeta(descriptor);
  return meta ? resolveMetaSrc(meta, scheme) : undefined;
}

/**
 * 接入点层级图标元数据解析：优先查询 `offering.iconKey`，未命中时回退所属供应商 `provider.iconKey`。
 */
export function resolveOfferingIconMeta(
  offering: Pick<PublicOfferingDescriptor, "iconKey"> | null | undefined,
  provider?: Pick<PublicProviderDescriptor, "iconKey"> | null,
): IconAssetMeta | undefined {
  return getIconAssetMeta(offering?.iconKey) ?? getIconAssetMeta(provider?.iconKey);
}

/**
 * 接入点层级图标解析：优先查询 `offering.iconKey`，未命中时回退所属供应商 `provider.iconKey`，
 * 均未命中时返回 `undefined` 由 `ProviderMark` 渲染首字符占位。
 */
export function resolveOfferingIcon(
  offering: Pick<PublicOfferingDescriptor, "iconKey"> | null | undefined,
  provider?: Pick<PublicProviderDescriptor, "iconKey"> | null,
  scheme: ResolvedColorScheme = "light",
): string | undefined {
  const meta = resolveOfferingIconMeta(offering, provider);
  return meta ? resolveMetaSrc(meta, scheme) : undefined;
}

/**
 * 自定义供应商图标元数据解析：优先使用用户设置的图标 URL（固定 `high-contrast` 托底）；
 * 未设置且基于 `new-api` 模板创建时默认使用 New API 品牌图标元数据。
 */
export function resolveCustomProviderIconMeta(
  provider: { icon?: string | null; templateKind?: string | null } | null | undefined,
): IconAssetMeta | undefined {
  const customIcon = provider?.icon?.trim();
  if (customIcon) {
    return (
      assetUrlToMeta.get(customIcon) ?? {
        light: customIcon,
        kind: "color",
        plate: "high-contrast",
        source: "User-configured external icon URL",
      }
    );
  }
  if (provider?.templateKind === "new-api") return ICON_ASSET_META.newapi;
  return undefined;
}

/**
 * 自定义供应商图标解析：优先使用用户设置的图标 URL；未设置且基于 `new-api` 模板创建时
 * 默认使用 New API 品牌图标；其余模板返回 `undefined` 由调用方回退首字符或通用图标。
 */
export function resolveCustomProviderIcon(
  provider: { icon?: string | null; templateKind?: string | null } | null | undefined,
  scheme: ResolvedColorScheme = "light",
): string | undefined {
  const meta = resolveCustomProviderIconMeta(provider);
  return meta ? resolveMetaSrc(meta, scheme) : undefined;
}

/**
 * 模型层级图标元数据解析：优先使用模型家族图标键（`familyIconKey`），
 * 未命中内置图标资产时回退到所属供应商图标，均无则返回 `undefined` 由 `ProviderMark` 渲染首字符占位。
 */
export function resolveModelIconMeta(
  model: { familyIconKey?: string | null } | null | undefined,
  fallbackProviderIcon?: IconAssetMeta | null,
): IconAssetMeta | undefined {
  return getIconAssetMeta(model?.familyIconKey) ?? fallbackProviderIcon ?? undefined;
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
    authMethods: offering.authMethods.map(method => ({
      id: method.method,
      label: method.sourceLabel ?? authMethodLabel(method.method),
      interaction: method.interaction,
      ...(method.options?.length ? { options: method.options } : {}),
    })),
    cliImportPath: offering.authMethods.find(method => method.method === "cli-import")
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
    : account.publicMetadata?.customDisplayName === true &&
      Boolean(display) &&
      display !== masked;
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
const unknownPresentation = (
  offeringId: string,
  provider: string,
): ProviderPresentation => ({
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
    const offering = descriptor.offerings.find(item => item.id === account.offeringId);
    if (offering) return toPresentation(offering, descriptor);
  }
  return unknownPresentation(account.offeringId, account.provider);
}
