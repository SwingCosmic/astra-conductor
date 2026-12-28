import { AppError } from "../../errors.js";
import {
  QIANWEN_GATEWAY_ROOT,
  QIANWEN_GATEWAY_PATH,
  qianwenGatewayTarget,
} from "../../protocols/qianwen/gateway.js";
import {
  parseQianwenIdentityJson,
  qianwenAccountId,
  type QianwenClientPresentation,
} from "./qianwen-device-flow.js";

/**
 * 千问AI平台管理接口（`@qianwenai/qianwen-cli@1.15.0` 同款）。均为私有接口，没有兼容性承诺：
 * - Flat API：`cli.qianwenai.com/data/v2/api.json`，JSON 请求体携带 product / action / region / params，
 *   设备码换到的管理令牌走 `Authorization: Bearer`；
 * - 控制台网关：`cs-data.qianwenai.com/cli/api.json`，承载个人版 Token Plan 的 zeldaHttp 接口，
 *   调用前须经 Flat API 的 `ModelStudioRegional/GenerateCLIAccessToken` 换取绑定签发方的二级令牌，
 *   业务数据在 `data.DataV2.data` 的三层信封之内。
 * 传输由调用方注入；上游正文与错误文案不进入公开错误。
 */
export const QIANWEN_FLAT_API_URL = "https://cli.qianwenai.com/data/v2/api.json";
export const QIANWEN_ACCOUNT_INFO_URL = "https://cli.qianwenai.com/api/account/info.json";
export const QIANWEN_CS_DATA_API_URL = QIANWEN_GATEWAY_ROOT + "/" + QIANWEN_GATEWAY_PATH;

const QIANWEN_REGION = "cn-beijing";

export const QIANWEN_CS_DATA_API = {
  subscription: "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/subscription",
  quotaConfig: "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/quota-config",
  usage: "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/usage",
  addons: "zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/addon/list",
} as const;

export type QianwenCsDataApi =
  (typeof QIANWEN_CS_DATA_API)[keyof typeof QIANWEN_CS_DATA_API];

/** Flat API 请求参数：字符串原样传递，其余取值按官方 CLI 的规则转成字符串。 */
export type QianwenFlatParams = Readonly<
  Record<string, string | number | boolean | null | undefined>
>;

export interface QianwenFlatApiRequest {
  product: string;
  action: string;
  version?: string;
  params?: QianwenFlatParams;
  /** 省略或为空表示匿名调用。 */
  accessToken?: string | null;
  /** 可选响应体流式字节上限；超出时立即中止读取并返回 upstream 错误。 */
  maxBytes?: number;
}

/**
 * 控制台网关剥离外层信封后的业务信封；载荷字段在 `data`。成功响应可以不带 `data` 键
 * （如未订阅），键是否存在本身是解析依据，所以这里不补默认值。
 */
export interface QianwenBusinessEnvelope {
  readonly code: "SUCCESS";
  readonly success: true;
  readonly data?: unknown;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** 机器可读的错误码可以进入公开错误；其余文本一律不回显。 */
function safeCode(code: unknown): string {
  return typeof code === "string" && /^[A-Za-z0-9_.:-]{1,64}$/u.test(code)
    ? code
    : "未知错误码";
}

function isAuthCode(code: string): boolean {
  return /^(?:401|403|unauthori[sz]ed|forbidden|not.?login|login\.required|token.?expired|expired.?token)/iu.test(
    code,
  );
}

function httpError(status: number, label: string): AppError {
  if (status === 401 || status === 403) {
    return new AppError("authentication", "千问登录已失效或账号无权查询订阅，请重新接入");
  }
  if (status === 429)
    return new AppError("rate-limit", `${label}被限流，请稍后再试`, true);
  return new AppError("upstream", `${label}请求失败（HTTP ${status}）`, status >= 500);
}

function envelopeError(code: string, label: string): AppError {
  if (isAuthCode(code)) {
    return new AppError("authentication", "千问登录已失效或账号无权查询订阅，请重新接入");
  }
  return new AppError("upstream", `${label}返回错误（${safeCode(code)}）`);
}

async function readResponseJson(
  response: Response,
  label: string,
  maxBytes?: number,
  signal?: AbortSignal,
  parse: (text: string) => unknown = JSON.parse,
): Promise<unknown> {
  if (maxBytes === undefined) {
    try {
      return await response.json();
    } catch (error) {
      if (signal?.aborted) throw new AppError("upstream", `${label}响应超时`, true);
      throw new AppError("upstream", `${label}返回了无法解析的内容`, true, {
        cause: error,
      });
    }
  }
  const declaredLength = response.headers.get("content-length");
  if (declaredLength !== null && /^\d+$/u.test(declaredLength.trim())) {
    if (Number(declaredLength.trim()) > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new AppError("upstream", `${label}返回数据超出大小限制`, false);
    }
  }
  let text: string;
  try {
    const body = response.body;
    if (!body) {
      const buffer = await response.arrayBuffer();
      if (buffer.byteLength > maxBytes) {
        throw new AppError("upstream", `${label}返回数据超出大小限制`, false);
      }
      text = new TextDecoder("utf-8").decode(buffer);
    } else {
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
              throw new AppError("upstream", `${label}返回数据超出大小限制`, false);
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
      text = new TextDecoder("utf-8").decode(merged);
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (signal?.aborted) throw new AppError("upstream", `${label}响应超时`, true);
    throw new AppError("upstream", `${label}返回了无法读取的内容`, true);
  }
  try {
    return parse(text);
  } catch {
    throw new AppError("upstream", `${label}返回了无法解析的内容`, true);
  }
}

/** Same account lookup as @qianwenai/qianwen-cli 1.15.0 getAuthStatus and login. */
export async function fetchQianwenAccountId(
  accessToken: string,
  fetchImpl: typeof fetch,
  presentation: QianwenClientPresentation,
  signal?: AbortSignal,
): Promise<string> {
  const timeout = AbortSignal.timeout(5_000);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response: Response;
  try {
    response = await fetchImpl(QIANWEN_ACCOUNT_INFO_URL, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "User-Agent": presentation.userAgent,
      },
      redirect: "error",
      signal: requestSignal,
    });
  } catch {
    throw new AppError("network", "无法连接千问账号信息服务，请重试", true);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw httpError(response.status, "千问账号信息查询");
  }
  const result = record(
    await readResponseJson(
      response,
      "千问账号信息查询",
      64 * 1024,
      requestSignal,
      parseQianwenIdentityJson,
    ),
  );
  const id = qianwenAccountId(record(result?.data)?.aliyunId);
  if (
    !id ||
    id === accessToken ||
    result?.success === false ||
    result?.successResponse === false ||
    (result?.code !== undefined && !["200", "0", "SUCCESS"].includes(String(result.code)))
  ) {
    throw new AppError(
      "validation",
      "千问未返回可核验的账号 ID，未保存本次授权，请重试",
      true,
    );
  }
  return id;
}

async function postForJson(
  url: string,
  headers: Record<string, string>,
  body: string,
  fetchImpl: typeof fetch,
  presentation: QianwenClientPresentation,
  label: string,
  signal?: AbortSignal,
  maxBytes?: number,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: { "User-Agent": presentation.userAgent, ...headers },
      body,
      redirect: "error",
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw new AppError("upstream", `${label}响应超时`, true);
    throw new AppError("network", `${label}无法连接`, true, { cause: error });
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw httpError(response.status, label);
  }
  return readResponseJson(response, label, maxBytes, signal);
}

function stringifyParams(params: QianwenFlatParams | undefined): Record<string, string> {
  return Object.fromEntries(
    Object.entries(params ?? {}).map(([key, value]) => [
      key,
      typeof value === "string" ? value : String(value),
    ]),
  );
}

/** 调用 Flat API 并返回信封里的 `data`；`code` 不是 `"200"` 时按鉴权或上游错误归类。 */
export async function callQianwenFlatApi(
  request: QianwenFlatApiRequest,
  fetchImpl: typeof fetch,
  presentation: QianwenClientPresentation,
  signal?: AbortSignal,
): Promise<unknown> {
  const body: Record<string, unknown> = {
    product: request.product,
    action: request.action,
    region: QIANWEN_REGION,
    params: stringifyParams(request.params),
  };
  if (request.version) body.version = request.version;
  const payload = await postForJson(
    QIANWEN_FLAT_API_URL,
    {
      "Content-Type": "application/json",
      ...(request.accessToken ? { Authorization: `Bearer ${request.accessToken}` } : {}),
    },
    JSON.stringify(body),
    fetchImpl,
    presentation,
    "千问管理接口",
    signal,
    request.maxBytes,
  );
  const envelope = record(payload);
  if (!envelope || typeof envelope.code !== "string") {
    throw new AppError("upstream", "千问管理接口返回形态未识别", true);
  }
  if (envelope.code !== "200") throw envelopeError(envelope.code, "千问管理接口");
  return envelope.data;
}

/**
 * 用管理令牌换取控制台网关的二级令牌。令牌与签发方绑定，只在内存中按管理令牌缓存，
 * 不写入凭据库。
 */
export async function issueQianwenCliAccessToken(
  accessToken: string,
  fetchImpl: typeof fetch,
  presentation: QianwenClientPresentation,
  signal?: AbortSignal,
): Promise<string> {
  const data = record(
    await callQianwenFlatApi(
      {
        product: "ModelStudioRegional",
        action: "GenerateCLIAccessToken",
        version: "2026-02-10",
        params: {},
        accessToken,
      },
      fetchImpl,
      presentation,
      signal,
    ),
  );
  const issued = data?.cliAccessToken;
  if (
    typeof issued !== "string" ||
    !issued.length ||
    /\s/u.test(issued) ||
    issued === accessToken
  ) {
    throw new AppError("upstream", "千问控制台令牌签发返回形态未识别", true);
  }
  return issued;
}

/** 剥离控制台网关的三层信封；未登录、业务失败与形态漂移分别归类，不回显上游文案。 */
function unwrapCsDataEnvelope(payload: unknown): QianwenBusinessEnvelope {
  const shapeError = new AppError("upstream", "千问订阅接口返回形态未识别", true);
  const envelope = record(payload);
  if (
    !envelope ||
    typeof envelope.code !== "string" ||
    typeof envelope.successResponse !== "boolean"
  ) {
    throw shapeError;
  }
  if (envelope.code !== "200" || envelope.successResponse !== true) {
    throw envelopeError(envelope.code, "千问订阅网关");
  }
  const gateway = record(envelope.data);
  if (!gateway) throw shapeError;
  if (
    gateway.success === false &&
    gateway.errorCode === "BailianGateway.Login.NotLogined"
  ) {
    throw new AppError("authentication", "千问登录已失效，请重新接入");
  }
  if (gateway.success !== true || ("errorCode" in gateway && gateway.errorCode !== "")) {
    throw shapeError;
  }
  const dataV2 = record(gateway.DataV2);
  const ret = dataV2?.ret;
  if (!dataV2 || !Array.isArray(ret) || typeof ret[0] !== "string") throw shapeError;
  // `ret[0]` 形如 `SUCCESS::` 或 `<错误码>::<文案>`，只有文案可能携带敏感信息。
  const separator = ret[0].indexOf("::");
  const retCode = separator >= 0 ? ret[0].slice(0, separator) : ret[0];
  if (retCode !== "SUCCESS") {
    if (isAuthCode(retCode)) {
      throw new AppError(
        "authentication",
        "千问登录已失效或账号无权查询订阅，请重新接入",
      );
    }
    throw new AppError("upstream", `千问订阅查询未成功（${safeCode(retCode)}）`, true);
  }
  const business = record(dataV2.data);
  if (!business || business.code !== "SUCCESS" || business.success !== true)
    throw shapeError;
  // 不补 `data` 默认值：键是否存在是上层区分“未订阅”与“数据为空”的依据。
  return Object.hasOwn(business, "data")
    ? { code: "SUCCESS", success: true, data: business.data }
    : { code: "SUCCESS", success: true };
}

export async function callQianwenCsDataApi(
  request: {
    api: QianwenCsDataApi;
    data?: Readonly<Record<string, unknown>>;
    cliAccessToken: string;
  },
  fetchImpl: typeof fetch,
  presentation: QianwenClientPresentation,
  signal?: AbortSignal,
): Promise<QianwenBusinessEnvelope> {
  const url = new URL(QIANWEN_CS_DATA_API_URL);
  const { query, form } = qianwenGatewayTarget(request.api, request.data);
  url.search = new URLSearchParams(query).toString();
  const body = form.toString();
  const payload = await postForJson(
    url.toString(),
    {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Bearer ${request.cliAccessToken}`,
    },
    body,
    fetchImpl,
    presentation,
    "千问订阅接口",
    signal,
  );
  return unwrapCsDataEnvelope(payload);
}
