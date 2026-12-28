import { createHash, randomBytes } from "node:crypto";
import { AppError } from "../../errors.js";

/**
 * 千问AI平台官方 CLI（`@qianwenai/qianwen-cli@1.15.0`）同款 Device Flow。协议事实取自该版本
 * 构建产物 `dist/bin/qianwen.js` 的文本取证（官方源码仓库不可公开访问）：
 * - 设备码与令牌端点都是 POST，参数在查询串，请求体为空；
 * - 交互式终端默认 PKCE：授权请求携带 S256 `code_challenge`，轮询携带 `code_verifier`；
 * - `client_id` 是本机随机设备标识，无需登记应用；授权结果只有验证链接，没有手工输入的用户码；
 * - 轮询的等待态是 HTTP 200 加 `Data.Status`，拒绝、过期与降速也可能是 HTTP 4xx 加错误文本。
 */
export const QIANWEN_AUTH_ENDPOINT = "https://t.qianwenai.com";
export const QIANWEN_DEVICE_CODE_URL = `${QIANWEN_AUTH_ENDPOINT}/cli/device/code`;
export const QIANWEN_DEVICE_TOKEN_URL = `${QIANWEN_AUTH_ENDPOINT}/cli/device/token`;

/** 用户显式开启兼容选项时记录在账号元数据里的 `clientIdentity` 值。 */
export const QIANWEN_CLI_IDENTITY = "qianwen-cli";
/** 官方 CLI 的 User-Agent，版本与取证所用构建产物一致。 */
export const QIANWEN_CLI_USER_AGENT = "qianwen-cli/1.15.0";

/** 上游没有给出有效轮询间隔时的默认值（秒）。 */
const DEFAULT_POLL_INTERVAL_SEC = 5;

export type QianwenDevicePollStatus =
  | "pending"
  | "slow_down"
  | "access_denied"
  | "expired_token"
  | "complete";

export interface QianwenDeviceAuthorization {
  /** 上游签发的设备令牌（轮询查询串 `token`），只在本次授权期间使用。 */
  deviceToken: string;
  verificationUrl: string;
  expiresIn: number;
  intervalSec: number;
  /** PKCE verifier，轮询时必须与授权请求携带的 challenge 配对。 */
  codeVerifier: string;
}

export interface QianwenDeviceUser {
  id: string | null;
  email: string | null;
  aliyunId: string | null;
}

export interface QianwenDeviceCredentials {
  accessToken: string;
  /** 上游 `ExpireTime` 换算的毫秒时间戳；协议没有刷新令牌，到期后须重新授权。 */
  expiresAtMs: number | null;
  user: QianwenDeviceUser;
}

export type QianwenDevicePoll =
  | { status: Exclude<QianwenDevicePollStatus, "complete"> }
  | { status: "complete"; credentials: QianwenDeviceCredentials };

export interface QianwenClientPresentation {
  userAgent: string;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** Preserve the original digits for unquoted 64-bit IDs. Never use a rounded number. */
export function parseQianwenIdentityJson(source: string): unknown {
  return JSON.parse(
    source,
    (key: string, value: unknown, context?: { source?: string }) => {
      if (
        typeof value !== "number" ||
        !/^(?:id|aliyun_?id|organization|sub)$/iu.test(key)
      )
        return value;
      if (!context?.source) return value;
      return /^[1-9]\d*$/u.test(context.source) ? context.source : null;
    },
  );
}

export function qianwenAccountId(value: unknown): string | null {
  if (typeof value === "number")
    return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  const id = text(value);
  return id &&
    id.length <= 256 &&
    !/[\s\p{Cc}]/u.test(id) &&
    !/^(?:0+|null|undefined|unknown)$/iu.test(id)
    ? id
    : null;
}

/** 令牌必须是非空且不含空白的字符串。 */
function token(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && !/\s/u.test(value)
    ? value
    : null;
}

function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return {
    verifier,
    challenge: createHash("sha256").update(verifier, "ascii").digest("base64url"),
  };
}

/** 验证链接由宿主打开：只接受 HTTPS（或回环地址的 HTTP），拒绝内嵌凭据与控制字符。 */
function validateVerificationUrl(value: string): string {
  let url: URL;
  try {
    if ([...value].some(character => (character.codePointAt(0) ?? 0) <= 0x1f))
      throw new Error();
    url = new URL(value);
  } catch {
    throw new AppError("upstream", "千问设备授权返回的验证链接无效", true);
  }
  const loopbackHttp =
    url.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !loopbackHttp) || url.username || url.password) {
    throw new AppError("upstream", "千问设备授权返回的验证链接无效", true);
  }
  return value;
}

/**
 * `ExpireTime` 的真实格式待账号验证：数值按毫秒时间戳处理，字符串按 `Date` 可解析的形式处理，
 * 与官方 CLI 的 `new Date(expires_at)` 一致。
 */
function parseExpireTime(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = Date.parse(value.trim());
  return Number.isFinite(parsed) ? parsed : null;
}

async function postForText(
  url: URL,
  fetchImpl: typeof fetch,
  presentation: QianwenClientPresentation,
): Promise<{ status: number; body: string }> {
  let response: Response;
  try {
    response = await fetchImpl(url.toString(), {
      method: "POST",
      headers: { "User-Agent": presentation.userAgent },
      redirect: "error",
    });
  } catch (error) {
    throw new AppError("network", "无法连接千问授权服务", true, { cause: error });
  }
  // 正文只读一次：json() 失败后流已消耗，无法再退回 text()。
  let body: string;
  try {
    body = await response.text();
  } catch (error) {
    throw new AppError("network", "无法读取千问授权服务的响应", true, { cause: error });
  }
  return { status: response.status, body };
}

export async function requestQianwenDeviceCode(
  deviceId: string,
  fetchImpl: typeof fetch,
  presentation: QianwenClientPresentation,
): Promise<QianwenDeviceAuthorization> {
  const { verifier, challenge } = createPkcePair();
  const url = new URL(QIANWEN_DEVICE_CODE_URL);
  url.searchParams.set("client_id", deviceId);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  const { status, body } = await postForText(url, fetchImpl, presentation);
  if (status < 200 || status >= 300) {
    throw new AppError(
      "upstream",
      `千问设备授权请求失败（HTTP ${status}）`,
      status >= 500 || status === 429,
    );
  }
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    payload = null;
  }
  const envelope = record(payload);
  const data = envelope?.Success === true ? record(envelope.Data) : null;
  const deviceToken = token(data?.Token);
  const verificationUrl = text(data?.VerificationUrl);
  const expiresIn = data?.ExpiresIn;
  const interval = data?.Interval;
  if (
    !data ||
    !deviceToken ||
    !verificationUrl ||
    typeof expiresIn !== "number" ||
    !Number.isFinite(expiresIn) ||
    expiresIn <= 0 ||
    typeof interval !== "number" ||
    !Number.isFinite(interval)
  ) {
    throw new AppError("upstream", "千问设备授权返回形态未识别", true);
  }
  return {
    deviceToken,
    verificationUrl: validateVerificationUrl(verificationUrl),
    expiresIn,
    intervalSec: interval > 0 ? Math.floor(interval) : DEFAULT_POLL_INTERVAL_SEC,
    codeVerifier: verifier,
  };
}

function classifyStatus(status: string): QianwenDevicePoll {
  if (
    status === "slow_down" ||
    status === "access_denied" ||
    status === "expired_token"
  ) {
    return { status };
  }
  // 未知的等待态与 authorization_pending 一样继续轮询，直至授权超时（同官方 CLI）。
  return { status: "pending" };
}

function complete(
  envelope: Record<string, unknown>,
  data: Record<string, unknown> | null,
) {
  // 产物同时接受 PascalCase（Data.Credentials）与 snake_case（credentials）两种信封。
  const credentials = record(data?.Credentials) ?? record(envelope.credentials);
  const accessToken = token(credentials?.AccessToken ?? credentials?.access_token);
  if (!credentials || !accessToken) {
    throw new AppError("upstream", "千问授权已完成但没有返回凭据", true);
  }
  const user = record(credentials.User) ?? record(credentials.user);
  return {
    status: "complete" as const,
    credentials: {
      accessToken,
      expiresAtMs: parseExpireTime(credentials.ExpireTime ?? credentials.expire_time),
      user: {
        id: qianwenAccountId(user?.Id ?? user?.id),
        email: text(user?.Email ?? user?.email),
        aliyunId:
          qianwenAccountId(user?.AliyunId ?? user?.aliyunId ?? user?.aliyun_id) ??
          qianwenAccountId(user?.Organization ?? user?.organization),
      },
    },
  };
}

export async function pollQianwenDeviceToken(
  authorization: Pick<QianwenDeviceAuthorization, "deviceToken" | "codeVerifier">,
  deviceId: string,
  fetchImpl: typeof fetch,
  presentation: QianwenClientPresentation,
): Promise<QianwenDevicePoll> {
  const url = new URL(QIANWEN_DEVICE_TOKEN_URL);
  url.searchParams.set("client_id", deviceId);
  url.searchParams.set("token", authorization.deviceToken);
  url.searchParams.set("code_verifier", authorization.codeVerifier);
  const { status, body } = await postForText(url, fetchImpl, presentation);
  if (status < 200 || status >= 300) {
    if (/expired/i.test(body)) return { status: "expired_token" };
    if (/access_denied/i.test(body)) return { status: "access_denied" };
    if (/slow_down/i.test(body)) return { status: "slow_down" };
    throw new AppError(
      status === 429 ? "rate-limit" : "upstream",
      `千问设备授权轮询失败（HTTP ${status}）`,
      true,
    );
  }
  let payload: unknown;
  try {
    payload = parseQianwenIdentityJson(body);
  } catch {
    payload = null;
  }
  const envelope = record(payload);
  const data = record(envelope?.Data);
  const statusText = String(data?.Status ?? envelope?.status ?? "authorization_pending");
  if (statusText.toLowerCase() === "complete") return complete(envelope ?? {}, data);
  return classifyStatus(statusText.toLowerCase());
}

/** 读取未校验的 JWT 载荷：仅在授权响应没有给出账号标识时用作稳定身份的回退。 */
export function readQianwenJwtClaims(
  accessToken: string,
): { aliyunId?: string; sub?: string } | null {
  const parts = accessToken.split(".");
  if (parts.length !== 3) return null;
  try {
    const payload = record(
      parseQianwenIdentityJson(Buffer.from(parts[1], "base64url").toString("utf8")),
    );
    const aliyunId = qianwenAccountId(payload?.aliyun_id ?? payload?.aliyunId);
    const sub = qianwenAccountId(payload?.sub);
    return {
      ...(aliyunId ? { aliyunId } : {}),
      ...(sub ? { sub } : {}),
    };
  } catch {
    return null;
  }
}
