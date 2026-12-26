import { isIP } from "node:net";
import {
  ANALYTICS_LIMITS,
  isAnalyticsSafeId,
  isValidAnalyticsText,
  type Choice,
} from "@astra-conductor/contract/common";
import { AppError } from "../../errors.js";
import { qianwenCatalog } from "../../protocols/qianwen/catalog.js";
import type { QianwenClientPresentation } from "./qianwen-device-flow.js";
import { callQianwenFlatApi } from "./qianwen-management-api.js";

/**
 * 千问 Token Plan 个人版历史用量监控接口（`getModelMonitorDataWithOss`）及受控 OSS 下载器。
 * 协议事实依据 `@qianwenai/qianwen-cli@1.15.0` 构建产物：
 * - 通过 Flat API (`sfm_bailian` / `BroadScopeAspnGateway`) 调用，使用设备码管理令牌 Bearer 鉴权，
 *   无需控制台二级令牌或浏览器 Cookie；
 * - 响应经三层信封解包后返回内联 `originData` 数组或短期 OSS `dataDownloadUrl`；
 * - OSS 下载仅允许受信任阿里云公网 OSS HTTPS 地址，不携带任何鉴权或客户端头，禁止重定向，
 *   按实际读取字节流式限额 16 MiB，且与管理请求共享 35 秒总超时预算；
 * - 签名 URL 与上游正文绝不写入日志或公开错误。
 */
export const QIANWEN_MONITOR_API =
  "zeldaEasy.bailian-telemetry.platform-model.getModelMonitorDataWithOss";

export const QIANWEN_ANALYTICS_TIMEOUT_MS = 35_000;
export const QIANWEN_ANALYTICS_MAX_BYTES = 16 * 1024 * 1024;

const QIANWEN_MONITOR_CORNERSTONE_PARAM = {
  domain: "cli.qianwenai.com",
  consoleSite: "QIANWENAI",
  console: "ONE_CONSOLE",
  xsp_lang: "zh-CN",
  protocol: "V2",
  productCode: "p_efm",
} as const;

export interface QianwenMonitorRequest {
  readonly startTimeMs: number;
  readonly endTimeMs: number;
  readonly stepSec: number;
  readonly models?: readonly string[];
  readonly accessToken: string;
}

export type QianwenMonitorPayload =
  | { readonly kind: "inline"; readonly data: readonly unknown[] }
  | { readonly kind: "oss"; readonly downloadUrl: string };

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function safeCode(code: unknown): string {
  return typeof code === "string" && /^[A-Za-z0-9_.:-]{1,64}$/u.test(code)
    ? code
    : "未知错误码";
}

function isMonitorAuthCode(code: string): boolean {
  return (
    /^(?:401|403|unauthori[sz]ed|forbidden|not.?login|login\.required|token.?expired|expired.?token|session.?expired)/iu.test(
      code,
    ) ||
    /(?:not.?login|login\.required|token.?expired|expired.?token|session.?expired|unauthori[sz]ed|forbidden)/iu.test(
      code,
    )
  );
}

function parseGatewaySuccess(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true") return true;
    if (normalized === "false") return false;
  }
  return null;
}

/**
 * 解包 `getModelMonitorDataWithOss` 的三层信封（`callQianwenFlatApi` 已校验外层 `code === "200"`）：
 * 1. 网关层：兼容 `success`（布尔）与真实 `BroadScopeAspnGateway` 返回的 PascalCase
 *    `Success`（布尔或 `"true"`/`"false"` 字符串），检查 `ErrorCode`/`errorCode` 与 `HttpStatus`；
 * 2. DataV2 层：`DataV2.ret[0]` 以 `"SUCCESS::"` 开头（鉴权码归类为 `authentication`）；
 * 3. 业务层：`DataV2.data.success === true`，从 `DataV2.data.data` 提取 `originData` 或 `dataDownloadUrl`。
 */
export function unwrapQianwenMonitorEnvelope(
  gatewayPayload: unknown,
): QianwenMonitorPayload {
  const shapeError = new AppError("upstream", "千问用量监控接口返回形态未识别", true);
  const gateway = record(gatewayPayload);
  if (!gateway) throw shapeError;

  const lowerSuccess =
    gateway.success !== undefined ? parseGatewaySuccess(gateway.success) : undefined;
  const upperSuccess =
    gateway.Success !== undefined ? parseGatewaySuccess(gateway.Success) : undefined;
  if (
    lowerSuccess === null ||
    upperSuccess === null ||
    (lowerSuccess !== undefined &&
      upperSuccess !== undefined &&
      lowerSuccess !== upperSuccess)
  ) {
    throw shapeError;
  }
  const gatewaySuccess = lowerSuccess ?? upperSuccess;
  const gatewayErrorCode = gateway.errorCode ?? gateway.ErrorCode;
  const httpStatus = gateway.HttpStatus ?? gateway.httpStatus;

  if (gatewaySuccess === false) {
    if (
      (typeof gatewayErrorCode === "string" && isMonitorAuthCode(gatewayErrorCode)) ||
      httpStatus === 401 ||
      httpStatus === 403
    ) {
      throw new AppError(
        "authentication",
        "千问登录已失效或账号无权查询用量，请重新接入",
      );
    }
    throw new AppError(
      "upstream",
      `千问用量监控网关返回错误（${safeCode(gatewayErrorCode)}）`,
      true,
    );
  }
  if (gatewaySuccess !== true) {
    throw shapeError;
  }

  if (httpStatus !== undefined && httpStatus !== null) {
    if (typeof httpStatus !== "number" || !Number.isInteger(httpStatus)) {
      throw shapeError;
    }
    if (httpStatus === 401 || httpStatus === 403) {
      throw new AppError(
        "authentication",
        "千问登录已失效或账号无权查询用量，请重新接入",
      );
    }
    if (httpStatus === 429) {
      throw new AppError("rate-limit", "千问用量监控网关被限流，请稍后再试", true);
    }
    if (httpStatus !== 200) {
      throw new AppError(
        "upstream",
        `千问用量监控网关返回异常状态（HTTP ${httpStatus}）`,
        true,
      );
    }
  }

  if (
    gatewayErrorCode !== undefined &&
    gatewayErrorCode !== null &&
    gatewayErrorCode !== ""
  ) {
    if (typeof gatewayErrorCode === "string" && isMonitorAuthCode(gatewayErrorCode)) {
      throw new AppError(
        "authentication",
        "千问登录已失效或账号无权查询用量，请重新接入",
      );
    }
    throw shapeError;
  }

  const dataV2 = record(gateway.DataV2);
  const ret = dataV2?.ret;
  if (!dataV2 || !Array.isArray(ret) || typeof ret[0] !== "string") {
    throw shapeError;
  }
  const firstRet = ret[0];
  if (!firstRet.startsWith("SUCCESS::")) {
    const separator = firstRet.indexOf("::");
    const retCode = separator >= 0 ? firstRet.slice(0, separator) : firstRet;
    if (isMonitorAuthCode(retCode)) {
      throw new AppError(
        "authentication",
        "千问登录已失效或账号无权查询用量，请重新接入",
      );
    }
    throw new AppError("upstream", `千问用量查询未成功（${safeCode(retCode)}）`, true);
  }

  const business = record(dataV2.data);
  if (!business) throw shapeError;
  if (business.success === false) {
    const errCode =
      typeof business.errorCode === "string"
        ? business.errorCode
        : typeof business.code === "string"
          ? business.code
          : "";
    if (errCode && isMonitorAuthCode(errCode)) {
      throw new AppError(
        "authentication",
        "千问登录已失效或账号无权查询用量，请重新接入",
      );
    }
    throw new AppError("upstream", `千问用量查询未成功（${safeCode(errCode)}）`, true);
  }
  if (business.success !== true) throw shapeError;

  const payload = record(business.data);
  if (!payload) throw shapeError;

  const hasInvalidOriginType =
    payload.originData !== undefined &&
    payload.originData !== null &&
    !Array.isArray(payload.originData);
  const hasInvalidUrlType =
    payload.dataDownloadUrl !== undefined &&
    payload.dataDownloadUrl !== null &&
    typeof payload.dataDownloadUrl !== "string";
  if (hasInvalidOriginType || hasInvalidUrlType) {
    throw shapeError;
  }

  const inlineData = Array.isArray(payload.originData) ? payload.originData : null;
  const downloadUrl =
    typeof payload.dataDownloadUrl === "string" &&
    payload.dataDownloadUrl.trim().length > 0
      ? payload.dataDownloadUrl.trim()
      : null;

  // 非空内联数组与下载地址并存属于冲突形态；空内联数组配合有效下载地址以下载地址为准。
  if (inlineData !== null && inlineData.length > 0 && downloadUrl !== null) {
    throw shapeError;
  }
  if (downloadUrl !== null) {
    return { kind: "oss", downloadUrl };
  }
  if (inlineData !== null) {
    return { kind: "inline", data: inlineData };
  }
  throw shapeError;
}

const DNS_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const OSS_ENDPOINT_LABEL_RE = /^oss-[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/**
 * 校验千问监控返回的阿里云公网 OSS 下载地址：
 * - 仅允许 `https:` 与默认端口（省略或 443）；
 * - 拒绝控制字符、空白与用户信息（`@`）；
 * - 拒绝 IP 字面量、回环、私网、链路本地与阿里云 VPC 内网（`-internal`）主机；
 * - 仅允许 `<bucket>.oss-<region>.aliyuncs.com` 或 `oss-<region>.aliyuncs.com` 公网 OSS 主机。
 * 抛出的错误绝不包含原始 URL。
 */
export function validateQianwenOssUrl(rawUrl: string): URL {
  const reject = () => new AppError("upstream", "千问用量数据下载地址不受信任", false);
  if (typeof rawUrl !== "string" || !rawUrl.length || /\s/u.test(rawUrl)) {
    throw reject();
  }
  for (const ch of rawUrl) {
    const codePoint = ch.codePointAt(0) ?? 0;
    if (codePoint <= 0x1f || codePoint === 0x7f) throw reject();
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw reject();
  }

  if (parsed.protocol !== "https:") throw reject();
  if (parsed.port !== "") throw reject();
  if (parsed.username || parsed.password) throw reject();

  // WHATWG URL 对 `https://@host/path` 产生空 username，额外校验原始 authority 不含 `@`。
  const afterScheme = rawUrl.slice("https://".length);
  const authorityEnd = afterScheme.search(/[/?#]/u);
  const authority =
    authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd);
  if (authority.includes("@")) throw reject();

  const hostname = parsed.hostname.toLowerCase();
  if (
    !hostname ||
    hostname.endsWith(".") ||
    hostname.startsWith("[") ||
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    isIP(hostname) !== 0
  ) {
    throw reject();
  }

  const labels = hostname.split(".");
  if (labels.length !== 3 && labels.length !== 4) throw reject();
  if (labels[labels.length - 1] !== "com" || labels[labels.length - 2] !== "aliyuncs") {
    throw reject();
  }
  for (const label of labels) {
    if (!DNS_LABEL_RE.test(label)) throw reject();
  }

  const ossLabel = labels[labels.length - 3]!;
  if (!OSS_ENDPOINT_LABEL_RE.test(ossLabel)) throw reject();
  if (ossLabel.split("-").includes("internal")) throw reject();

  return parsed;
}

async function readBoundedStreamText(
  response: Response,
  maxBytes: number,
  timeoutSignal?: AbortSignal,
  outerSignal?: AbortSignal,
): Promise<string> {
  const declaredLength = response.headers.get("content-length");
  if (declaredLength !== null && /^\d+$/u.test(declaredLength.trim())) {
    if (Number(declaredLength.trim()) > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new AppError("upstream", "千问用量数据超出大小限制", false);
    }
  }
  try {
    const body = response.body;
    if (!body) {
      const buffer = await response.arrayBuffer();
      if (buffer.byteLength > maxBytes) {
        throw new AppError("upstream", "千问用量数据超出大小限制", false);
      }
      return new TextDecoder("utf-8").decode(buffer);
    }
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => undefined);
            throw new AppError("upstream", "千问用量数据超出大小限制", false);
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }
    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder("utf-8").decode(merged);
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (timeoutSignal?.aborted) {
      throw new AppError("upstream", "千问用量数据下载超时", true);
    }
    if (outerSignal?.aborted) {
      throw new AppError("upstream", "千问用量查询已取消", false);
    }
    throw new AppError("upstream", "千问用量数据读取失败", true);
  }
}

/**
 * 独立受控 OSS 下载器：
 * - 先校验 URL 白名单，再发起无任何鉴权/客户端头、无正文、禁止重定向的 GET 请求；
 * - 流式计字节上限 16 MiB；
 * - OSS 403/404/超时/网络失败归类为可重试 `upstream`，绝不归类为 `authentication`，
 *   且绝不在错误文案中回显签名 URL 或原始响应。
 */
export async function downloadQianwenMonitorOssJson(
  downloadUrl: string,
  fetchImpl: typeof fetch,
  options: {
    readonly signal?: AbortSignal;
    readonly timeoutSignal?: AbortSignal;
    readonly maxBytes?: number;
  } = {},
): Promise<readonly unknown[]> {
  const url = validateQianwenOssUrl(downloadUrl);
  const maxBytes = options.maxBytes ?? QIANWEN_ANALYTICS_MAX_BYTES;
  const activeSignal =
    options.signal && options.timeoutSignal
      ? AbortSignal.any([options.signal, options.timeoutSignal])
      : (options.signal ?? options.timeoutSignal);

  let response: Response;
  try {
    response = await fetchImpl(url.toString(), {
      method: "GET",
      redirect: "error",
      credentials: "omit",
      signal: activeSignal,
    });
  } catch {
    if (options.timeoutSignal?.aborted) {
      throw new AppError("upstream", "千问用量数据下载超时", true);
    }
    if (options.signal?.aborted) {
      throw new AppError("upstream", "千问用量查询已取消", false);
    }
    throw new AppError("upstream", "千问用量数据下载失败", true);
  }

  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => undefined);
    throw new AppError("upstream", "千问用量数据下载不允许重定向", false);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 403 || response.status === 404) {
      throw new AppError("upstream", "千问用量数据下载地址已失效，请重试", true);
    }
    throw new AppError(
      "upstream",
      `千问用量数据下载失败（HTTP ${response.status}）`,
      true,
    );
  }

  const text = await readBoundedStreamText(
    response,
    maxBytes,
    options.timeoutSignal,
    options.signal,
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new AppError("upstream", "千问用量数据格式无法解析", true);
  }
  if (!Array.isArray(parsed)) {
    throw new AppError("upstream", "千问用量数据格式未识别", true);
  }
  return parsed;
}

/**
 * 调用千问 `getModelMonitorDataWithOss` 并透明处理内联数组与 OSS 下载，两阶段共享同一超时预算。
 */
export async function fetchQianwenMonitorSeries(
  request: QianwenMonitorRequest,
  fetchImpl: typeof fetch,
  presentation: QianwenClientPresentation,
  options: {
    readonly signal?: AbortSignal;
    readonly timeoutMs?: number;
    readonly maxBytes?: number;
  } = {},
): Promise<readonly unknown[]> {
  if (options.signal?.aborted) {
    throw new AppError("upstream", "千问用量查询已取消", false);
  }

  const timeoutMs = options.timeoutMs ?? QIANWEN_ANALYTICS_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? QIANWEN_ANALYTICS_MAX_BYTES;
  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), timeoutMs);
  timer.unref?.();

  const combinedSignal = options.signal
    ? AbortSignal.any([options.signal, timeoutController.signal])
    : timeoutController.signal;

  try {
    const reqDTO: Record<string, unknown> = {
      productMode: "TokenPlanPersonal",
      startTime: request.startTimeMs,
      endTime: request.endTimeMs,
      step: request.stepSec,
      metricFilters: [{ aggMethod: "sum", metricName: "model_usage" }],
    };
    if (request.models && request.models.length > 0) {
      reqDTO.models = [...request.models];
    }

    let gatewayPayload: unknown;
    try {
      gatewayPayload = await callQianwenFlatApi(
        {
          product: "sfm_bailian",
          action: "BroadScopeAspnGateway",
          params: {
            Api: QIANWEN_MONITOR_API,
            V: "1.0",
            Data: JSON.stringify({
              cornerstoneParam: QIANWEN_MONITOR_CORNERSTONE_PARAM,
              reqDTO,
            }),
          },
          accessToken: request.accessToken,
          maxBytes,
        },
        fetchImpl,
        presentation,
        combinedSignal,
      );
    } catch (error) {
      if (options.signal?.aborted && !timeoutController.signal.aborted) {
        throw new AppError("upstream", "千问用量查询已取消", false);
      }
      throw error;
    }

    const unwrapped = unwrapQianwenMonitorEnvelope(gatewayPayload);
    if (unwrapped.kind === "inline") {
      return unwrapped.data;
    }
    return await downloadQianwenMonitorOssJson(unwrapped.downloadUrl, fetchImpl, {
      signal: options.signal,
      timeoutSignal: timeoutController.signal,
      maxBytes,
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 从千问公开模型目录动态读取个人版可用型号（保留 `edition === "PERSONAL" || edition === "BOTH"`，
 * 排除仅团队版型号）。目录拉取或解析失败时优雅降级返回空数组，不阻断“全部模型”默认查询。
 */
export async function loadQianwenPersonalModelOptions(
  fetchImpl: typeof fetch,
  options: {
    readonly signal?: AbortSignal;
    readonly timeoutMs?: number;
    readonly userAgent?: string;
  } = {},
): Promise<Choice[]> {
  if (options.signal?.aborted) return [];

  const timeoutMs = options.timeoutMs ?? qianwenCatalog.defaultTimeoutMs ?? 10_000;
  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), timeoutMs);
  timer.unref?.();
  const activeSignal = options.signal
    ? AbortSignal.any([options.signal, timeoutController.signal])
    : timeoutController.signal;

  try {
    const root = qianwenCatalog.root;
    if (!root) return [];

    type CatalogRow = ReturnType<typeof qianwenCatalog.parseModel>;
    const rows: CatalogRow[] = [];
    const seenIndex = new Map<string, number>();
    const cursors = new Set<string>();
    const observedAt = new Date().toISOString();
    let cursor: string | null = null;

    for (let pageIndex = 0; pageIndex < 100; pageIndex++) {
      if (activeSignal.aborted) return [];
      const target = qianwenCatalog.page(cursor);
      const url = new URL(target.relativePath, `${root.replace(/\/+$/u, "")}/`);
      for (const [key, value] of Object.entries(target.query)) {
        url.searchParams.set(key, value);
      }

      const response = await fetchImpl(url.toString(), {
        method: target.form ? "POST" : "GET",
        ...(target.form ? { body: target.form.toString() } : {}),
        headers: {
          accept: "application/json",
          ...(target.form ? { "content-type": "application/x-www-form-urlencoded" } : {}),
          ...(options.userAgent ? { "User-Agent": options.userAgent } : {}),
        },
        credentials: "omit",
        redirect: "error",
        signal: activeSignal,
      });

      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        return [];
      }

      const text = await readBoundedStreamText(
        response,
        qianwenCatalog.maxBytes,
        timeoutController.signal,
        options.signal,
      );
      const raw: unknown = JSON.parse(text);
      const page = qianwenCatalog.parsePage(raw, cursor);
      if (!page.entries || rows.length + page.entries.length > 10_000) return [];

      const readContext = {
        root,
        revision: "qianwen-analytics-catalog",
        observedAt,
        ...page.data,
      };
      for (const entry of page.entries) {
        const parsed = qianwenCatalog.parseModel(entry, readContext);
        const existingIndex = seenIndex.get(parsed.modelId);
        if (existingIndex !== undefined) {
          if (!qianwenCatalog.mergeDuplicate) return [];
          rows[existingIndex] = qianwenCatalog.mergeDuplicate(
            rows[existingIndex]!,
            parsed,
          );
        } else {
          seenIndex.set(parsed.modelId, rows.length);
          rows.push(parsed);
        }
      }

      if (!page.hasMore) break;
      if (!page.cursor || !page.entries.length || cursors.has(page.cursor)) {
        return [];
      }
      cursor = page.cursor;
      cursors.add(cursor);
    }

    const choices: Choice[] = [];
    for (const row of rows) {
      if (row.edition !== "PERSONAL" && row.edition !== "BOTH") continue;
      if (!isAnalyticsSafeId(row.modelId)) continue;
      const label = isValidAnalyticsText(row.name) ? row.name.trim() : row.modelId;
      choices.push({ id: row.modelId, label });
      if (choices.length >= ANALYTICS_LIMITS.maxOptionsPerDimension) break;
    }
    return choices;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}
