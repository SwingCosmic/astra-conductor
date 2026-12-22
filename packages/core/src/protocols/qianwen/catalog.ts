import { catalogLabel, catalogLabels, catalogRecord, invalidCatalog } from "../shared.js";
import type { CatalogProtocol } from "../types.js";
import { QIANWEN_GATEWAY_ROOT, qianwenGatewayTarget } from "./gateway.js";
import { tokenPlanFacts } from "./model-facts.js";

const API = "zeldaHttp.dashscopeModel./zelda/api/v1/modelCenter/listTokenPlanModels";
const PAGE_SIZE = 100;

type Edition = "PERSONAL" | "TEAM";
interface TokenPlanRow {
  modelId: string;
  name: string;
  capabilities: string[];
  edition: Edition | "BOTH";
}

// 游标只由本协议生成。每个版本分别核对页号和总数，两个版本完整后才更新缓存。
function position(cursor?: string | null) {
  const [edition, page, total] = (cursor ?? "PERSONAL:1").split(":");
  if (edition !== "PERSONAL" && edition !== "TEAM") return invalidCatalog();
  return {
    edition,
    pageNo: Number(page),
    total: total === undefined ? null : Number(total),
  } as const;
}

function modelName(name: unknown, fallback: string) {
  if (typeof name !== "string") return fallback;
  try {
    const labels = catalogRecord(JSON.parse(name));
    return catalogLabel(labels["zh-CN"]) ?? catalogLabel(labels["en-US"]) ?? fallback;
  } catch {
    return catalogLabel(name) ?? fallback;
  }
}

/** @qianwenai/qianwen-cli 1.15.0 的匿名目录。此处只提供模型信息，可见范围由 Key 目录决定。 */
export const qianwenCatalog: CatalogProtocol<TokenPlanRow, { edition: Edition }> = {
  protocol: "qianwen-token-plan",
  source: "qianwen-catalog",
  root: QIANWEN_GATEWAY_ROOT,
  scope: "provider-site",
  auth: "anonymous",
  authoritativeMembership: false,
  maxBytes: 4 * 1024 * 1024,
  defaultTimeoutMs: 10_000,
  page(cursor) {
    const { pageNo, edition } = position(cursor);
    return qianwenGatewayTarget(API, { input: { pageNo, pageSize: PAGE_SIZE, edition } });
  },
  parsePage(raw, cursor) {
    const outer = catalogRecord(raw);
    const gateway = catalogRecord(outer.data);
    const v2 = catalogRecord(gateway.DataV2);
    const business = catalogRecord(v2.data);
    // 模型目录的业务成功码是 "200"，订阅查询使用 "SUCCESS"。
    if (
      outer.code !== "200" ||
      outer.successResponse !== true ||
      gateway.success !== true ||
      (gateway.errorCode !== undefined && gateway.errorCode !== "") ||
      !Array.isArray(v2.ret) ||
      typeof v2.ret[0] !== "string" ||
      !v2.ret[0].startsWith("SUCCESS::") ||
      business.code !== "200" ||
      business.success !== true
    )
      return invalidCatalog();

    const { edition, pageNo, total: expected } = position(cursor);
    const { total, list, pageNo: actual, pageSize } = catalogRecord(business.data);
    const offset = (pageNo - 1) * PAGE_SIZE;
    if (
      actual !== pageNo ||
      pageSize !== PAGE_SIZE ||
      typeof total !== "number" ||
      !Number.isSafeInteger(total) ||
      total <= offset ||
      (expected !== null && total !== expected) ||
      !Array.isArray(list) ||
      list.length !== Math.min(PAGE_SIZE, total - offset)
    )
      return invalidCatalog();
    const next =
      offset + list.length < total
        ? `${edition}:${pageNo + 1}:${total}`
        : edition === "PERSONAL"
          ? "TEAM:1"
          : undefined;
    return { entries: list, hasMore: !!next, cursor: next, data: { edition } };
  },
  parseModel(entry, { edition }) {
    const row = catalogRecord(entry);
    const modelId = catalogLabel(row.modelId)?.trim() ?? invalidCatalog();
    return {
      modelId,
      name: modelName(row.name, modelId),
      capabilities: catalogLabels(row.capabilities) ?? [],
      edition,
    };
  },
  mergeDuplicate(previous, next) {
    if (previous.edition !== "PERSONAL" || next.edition !== "TEAM")
      return invalidCatalog();
    return {
      ...previous,
      edition: "BOTH",
      capabilities: [...new Set([...previous.capabilities, ...next.capabilities])],
    };
  },
  toModel({ modelId, name, capabilities, edition }) {
    const suffix =
      edition === "PERSONAL" ? "（仅个人版）" : edition === "TEAM" ? "（仅团队版）" : "";
    return {
      modelId,
      displayName: name + suffix,
      facts: tokenPlanFacts(modelId, capabilities),
      prices: [],
      sourceExtras: { "qianwen-catalog": { edition, capabilities } },
    };
  },
};
