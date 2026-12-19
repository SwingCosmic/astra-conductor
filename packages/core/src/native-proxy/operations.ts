import { setTimeout as delay } from "node:timers/promises";
import {
  modelEndpointDescriptor,
  type ModelRoute,
} from "@astra-conductor/contract/common";
import { AppError } from "../errors.js";
import { protocolRegistry, type ProtocolRegistry } from "../protocols/registry.js";
import type { NativeTarget, OperationImplementation } from "../protocols/types.js";
import { validateNativeBody } from "../providers/model-policy.js";
import {
  assertMatchingNativeBinding,
  readBoundedNativeBody,
  type NativeDispatch,
  type NativePost,
  type PreparedNativePlan,
} from "./request.js";
import { MAX_NATIVE_UPLOAD_BYTES } from "./transfer.js";

export interface OperationInput {
  readonly fields: Readonly<Record<string, unknown>>;
  readonly files?: ReadonlyArray<{ name: string; data: Blob; filename: string }>;
  readonly encoding: "json" | "multipart";
}

function encode(input: OperationInput, fields: Record<string, unknown>) {
  if (input.encoding === "json") {
    if (input.files?.length) throw new AppError("validation", "JSON 请求不能包含文件");
    return new Response(JSON.stringify(fields), {
      headers: { "content-type": "application/json" },
    });
  }
  const form = new FormData();
  for (const [name, value] of Object.entries(fields))
    form.append(name, typeof value === "string" ? value : JSON.stringify(value));
  let total = 0;
  for (const file of input.files ?? []) {
    total += file.data.size;
    if (total > MAX_NATIVE_UPLOAD_BYTES)
      throw new AppError("validation", "上传文件超过大小限制");
    form.append(file.name, file.data, file.filename);
  }
  return new Response(form);
}

/** Encode once before authorization so a controlled retry sends the exact same bytes. */
export async function prepareNativeOperation(
  feature: OperationImplementation["feature"],
  input: OperationInput,
  prepared: PreparedNativePlan,
  route: ModelRoute,
  registry: ProtocolRegistry = protocolRegistry,
): Promise<NativePost> {
  assertMatchingNativeBinding(prepared.binding, route);
  const endpoint = registry.resolve(feature, route.protocol);
  if (
    endpoint.feature === "media"
      ? !endpoint.encodings.includes(input.encoding)
      : input.encoding !== "json"
  )
    throw new AppError("validation", "协议不支持此请求编码");
  const { plan } = prepared;
  const fields = { ...input.fields };
  if (modelEndpointDescriptor(route.protocol).modelIdLocation === "body") {
    if (
      fields.model !== undefined &&
      fields.model !== plan.localModelId &&
      fields.model !== plan.upstreamModelId
    )
      throw new AppError("validation", "请求型号与准备计划不符");
    fields.model = plan.upstreamModelId;
  }
  for (const file of input.files ?? [])
    if (Object.hasOwn(fields, file.name))
      throw new AppError("validation", "文件字段与请求参数重复");
  validateNativeBody(fields, plan, route.protocol, registry);
  endpoint.validate(fields, plan);
  const target = endpoint.target(plan.upstreamModelId);
  const encoded = encode(input, fields);
  const bytes = (await readBoundedNativeBody(encoded.body, MAX_NATIVE_UPLOAD_BYTES))
    .buffer;
  return {
    binding: prepared.binding,
    upstreamModelId: plan.upstreamModelId,
    method: "POST",
    relativePath: target.relativePath,
    query: { ...prepared.fixedQuery, ...target.query },
    headers: prepared.ruleHeaders,
    bytes,
    contentType: encoded.headers.get("content-type")!,
    responseTypes:
      endpoint.feature === "media" ? endpoint.responseTypes : ["application/json"],
  };
}

/** Each exchange runs inside its own authorized transfer. No credential is held during sleeps. */
export async function runNativeTask(
  submit: NativePost,
  exchange: (dispatch: NativeDispatch, signal: AbortSignal) => Promise<unknown>,
  options: {
    signal: AbortSignal;
    intervalMs: number;
    maxPolls: number;
    registry?: ProtocolRegistry;
  },
) {
  const { signal, intervalMs, maxPolls } = options;
  if (
    !Number.isSafeInteger(maxPolls) ||
    maxPolls < 1 ||
    !Number.isSafeInteger(intervalMs) ||
    intervalMs < 0 ||
    intervalMs > 2147483647
  )
    throw new AppError("validation", "无效的轮询限制");
  const endpoint = (options.registry ?? protocolRegistry).resolve(
    "async-task",
    submit.binding.protocol,
  );
  const get = (target: NativeTarget) => {
    signal.throwIfAborted();
    return exchange(
      {
        binding: submit.binding,
        upstreamModelId: submit.upstreamModelId,
        headers: submit.headers,
        method: "GET",
        responseTypes: ["application/json"],
        ...target,
      },
      signal,
    );
  };
  signal.throwIfAborted();
  const id = endpoint.taskId(await exchange(submit, signal));
  if (!id) throw new AppError("upstream", "未返回任务标识");
  for (let i = 0; i < maxPolls; i++) {
    await delay(intervalMs, undefined, { signal });
    const status = await get(endpoint.statusTarget(id));
    switch (endpoint.status(status)) {
      case "complete":
        return get(endpoint.resultTarget(id, status));
      case "failed":
        throw new AppError("upstream", "上游任务失败");
    }
  }
  throw new AppError("network", "任务轮询次数已达上限", true);
}
