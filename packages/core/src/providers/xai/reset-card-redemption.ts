import { createHash } from "node:crypto";
import { AppError, ResetCreditRedemptionError } from "../../errors.js";
import type { ResetCreditItem } from "../../models.js";
import { fetchGrokResetCredits } from "@omniroute/open-sse/services/grokResetCredits.ts";
import {
  decodeGrokGrpcWebRpc,
  encodeGrpcWebRequest,
  encodeRedeemResetRequest,
  type GrokResetCreditToken,
} from "@omniroute/open-sse/services/grokResetCreditsFrame.ts";

// OmniRoute ea96ddeb6da8, open-sse/services/grokResetCredits.ts (consumeGrokResetCredit).
// The protocol has no idempotency key. Only submit the exact selection once.
const redeemUrl = "https://grok.com/prod_mc_billing.ConsumerUiSvc/RedeemReset";

// Stable across refreshes and restarts for reconciliation. Never persist the raw token.
function selectionId(accountId: string, tokenId: string): string {
  return (
    "grok-" +
    createHash("sha256")
      .update(JSON.stringify([accountId, tokenId]))
      .digest("base64url")
  );
}

export function grokResetItems(
  accountId: string,
  tokens: readonly GrokResetCreditToken[],
): ResetCreditItem[] {
  const items = new Map<string, ResetCreditItem>();
  for (const { tokenId, expiresAt } of tokens) {
    const id = selectionId(accountId, tokenId);
    items.set(id, { id, type: "grok-reset", expiresAt });
  }
  return [...items.values()].sort(
    (a, b) =>
      (a.expiresAt ? Date.parse(a.expiresAt) : Infinity) -
      (b.expiresAt ? Date.parse(b.expiresAt) : Infinity),
  );
}

function unavailable(alreadyUsed = false): never {
  throw new ResetCreditRedemptionError(
    "unavailable",
    alreadyUsed
      ? "所选 Grok 重置项已使用，请查看最新列表。"
      : "所选 Grok 重置项已失效或不存在，请查看最新列表。",
  );
}

function unknownOutcome(): never {
  throw new ResetCreditRedemptionError(
    "unknown",
    "无法确认 Grok 重置是否成功，请先核对最新用量，避免重复使用。",
  );
}

export async function redeemGrokResetCredit(
  accountId: string,
  accessToken: string,
  itemId: string,
  fetchImpl: typeof fetch,
): Promise<void> {
  if (!/^grok-[\w-]{43}$/u.test(itemId))
    throw new AppError("validation", "Grok 重置项标识无效");
  const inventory = await fetchGrokResetCredits(accessToken, fetchImpl);
  if (!inventory?.ok)
    throw new AppError("upstream", "使用前无法确认 Grok 重置次数，请刷新后重试。", true);
  const selected = inventory.tokens.find(
    token => selectionId(accountId, token.tokenId) === itemId,
  );
  if (!selected || (selected.expiresAt && Date.parse(selected.expiresAt) <= Date.now()))
    unavailable();

  let response: Response;
  try {
    response = await fetchImpl(redeemUrl, {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: "Bearer " + accessToken,
        "Content-Type": "application/grpc-web+proto",
        "X-Grpc-Web": "1",
      },
      body: new Uint8Array(
        encodeGrpcWebRequest(encodeRedeemResetRequest(selected.tokenId)),
      ),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    unknownOutcome();
  }
  await checkRedemptionResponse(response);
}

async function checkRedemptionResponse(response: Response): Promise<void> {
  if (response.status === 401 || response.status === 403)
    throw new AppError("authentication", "Grok 拒绝了重置请求，请检查账号授权。");
  if (response.status === 429)
    throw new AppError("rate-limit", "Grok 重置请求过于频繁，请稍后再试。");
  if (!response.ok) unknownOutcome();
  let body: ArrayBuffer;
  try {
    body = await response.arrayBuffer();
  } catch {
    unknownOutcome();
  }
  const { grpcStatus, grpcMessage } = decodeGrokGrpcWebRpc(
    Buffer.from(body),
    response.headers.get("grpc-status"),
    response.headers.get("grpc-message"),
  );
  if (grpcStatus === "0") return;
  // The upstream message may echo the private token. Only use it to classify the error.
  const message = grpcMessage?.toLowerCase() ?? "";
  if (grpcStatus === "9") unavailable(message.includes("already"));
  if (grpcStatus === "3" && message.includes("token_id")) unavailable();
  if (grpcStatus === "16" || grpcStatus === "7")
    throw new AppError("authentication", "Grok 拒绝了重置请求，请检查账号授权。");
  if (grpcStatus === "8")
    throw new AppError("rate-limit", "Grok 重置请求过于频繁，请稍后再试。");
  unknownOutcome();
}
