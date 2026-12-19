import { randomUUID } from "node:crypto";
import {
  modelEndpointDescriptor,
  type ModelRoute,
  type NativeChatProtocol,
  type PrepareChatRequest,
  type PrepareChatResult,
} from "@astra-conductor/contract/graph-agent";
import {
  AppError,
  previewModelChat,
  resolveEffectiveModelRule,
  validateNativeBody,
  type CredentialMutationGate,
  type HttpPort,
  type RefreshCoordinator,
  type RequestPlan,
} from "@astra-conductor/core/internal";
import { composeChatContext } from "./context.js";
import type { GraphModelService } from "../models/service.js";
import {
  nativeDestination,
  transferNative,
  type NativeChat,
  type NativeInput,
} from "../native-proxy/transfer.js";

const PREPARE_TTL_MS = 5 * 60_000;

interface PreparedChatContext {
  prepareId: string;
  instanceId: string;
  contextId: string;
  expiresAt: number;
  lease: NodeJS.Timeout;
  call: ReturnType<GraphModelService["readChatCall"]>;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

interface EffortField {
  /** 该协议原生字段里的档位值。 */
  encode(effort: string): unknown;
  read(body: Record<string, unknown>): unknown;
  write(body: Record<string, unknown>, effort: string): void;
}
const identity = (effort: string) => effort;
function nestedEffort(key: string): EffortField {
  return {
    encode: identity,
    read: (body) => asRecord(body[key])?.effort,
    write(body, effort) {
      body[key] = { ...asRecord(body[key]), effort };
    },
  };
}
const effortFields: Record<NativeChatProtocol, EffortField> = {
  "openai-chat": {
    encode: identity,
    read: (body) => body.reasoning_effort,
    write(body, effort) {
      body.reasoning_effort = effort;
    },
  },
  "openai-responses": nestedEffort("reasoning"),
  "anthropic-messages": nestedEffort("output_config"),
  // Gemini 的 thinkingLevel 是大写枚举，与本地档位名不同。
  "gemini-generate-content": {
    encode: (effort) => effort.toUpperCase(),
    read: (body) => asRecord(asRecord(body.generationConfig)?.thinkingConfig)?.thinkingLevel,
    write(body, effort) {
      const config = asRecord(body.generationConfig);
      body.generationConfig = {
        ...config,
        thinkingConfig: {
          ...asRecord(config?.thinkingConfig),
          thinkingLevel: effort.toUpperCase(),
        },
      };
    },
  },
};

/**
 * Lightweight context-based target resolution on the native protocol body.
 * Keeps all fields in protocol-native format, restores resolved upstreamModelId / effort
 * when the client passes local modelId or prepared values, and rejects tampered identities or effort.
 */
export function resolveNativeChatBody(
  body: Record<string, unknown>,
  plan: RequestPlan,
  localModelId: string,
  protocol: NativeChatProtocol,
): { body: Record<string, unknown>; changed: boolean } {
  let next = body;
  let changed = false;
  const clone = () => {
    if (!changed) {
      next = { ...body };
      changed = true;
    }
    return next;
  };
  // Gemini names the model in the URL path, which prepareRoute checks instead.
  const bodyModel = modelEndpointDescriptor(protocol).modelIdLocation === "body";
  if (bodyModel && body.model !== plan.upstreamModelId && body.model !== localModelId) {
    throw new AppError("validation", "请求体中的模型标识与准备上下文不符");
  }
  if (bodyModel && body.model !== plan.upstreamModelId) {
    clone().model = plan.upstreamModelId;
  }

  const expectedEffort =
    plan.thinkingActive && !plan.suppressEffortField && !plan.consumedParameters.includes("effort")
      ? plan.parameters.effort
      : null;

  const field = effortFields[protocol];
  const rawEffort = field.read(body);
  if (expectedEffort === null) {
    if (rawEffort !== undefined)
      throw new AppError("validation", "当前调用已关闭思考或不允许传递思考强度");
  } else {
    if (rawEffort === undefined) {
      field.write(clone(), expectedEffort);
    } else if (rawEffort !== field.encode(expectedEffort)) {
      throw new AppError("validation", "请求体中的思考强度与准备上下文不符");
    }
  }

  return { body: next, changed };
}

/** Gemini 把模型与流式动作放在路径；其余协议使用端点登记的固定路径。 */
function chatRelativePath(input: NativeChat, plan: RequestPlan): string | undefined {
  if (input.protocol !== "gemini-generate-content") return undefined;
  const path = modelEndpointDescriptor(input.protocol).relativePath.replace(
    "{model}",
    encodeURIComponent(plan.upstreamModelId),
  );
  return input.stream ? path.replace(/:generateContent$/, ":streamGenerateContent") : path;
}

export class GraphChatService {
  private readonly prepared = new Map<string, PreparedChatContext>();

  constructor(
    private readonly models: Pick<
      GraphModelService,
      "readChatCall" | "readFamilyDirectory" | "watchCall" | "assertContext"
    >,
    private readonly credentials: Pick<RefreshCoordinator, "withModelCredential">,
    private readonly http: HttpPort,
    private readonly mutations: CredentialMutationGate,
  ) {}

  private dropPrepared(prepareId: string) {
    const entry = this.prepared.get(prepareId);
    if (!entry) return;
    clearTimeout(entry.lease);
    this.prepared.delete(prepareId);
  }

  private consumePrepared(prepareId: string, protocol: NativeChatProtocol): PreparedChatContext {
    const entry = this.prepared.get(prepareId);
    if (!entry) {
      throw new AppError("conflict", "对话准备上下文无效、已过期或已使用，请重新发送");
    }
    this.dropPrepared(prepareId);
    if (Date.now() > entry.expiresAt) {
      throw new AppError("conflict", "对话准备上下文已过期，请重新发送");
    }
    this.models.assertContext({ instanceId: entry.instanceId, contextId: entry.contextId });
    if (entry.call.protocol !== protocol) {
      throw new AppError("conflict", "请求入口与准备上下文的协议不符");
    }
    return entry;
  }

  async prepareChat(input: PrepareChatRequest): Promise<PrepareChatResult> {
    const call = this.models.readChatCall(input);
    const composed = composeChatContext({
      providerId: call.account.provider,
      offeringId: call.account.offeringId,
      modelId: call.modelId,
      protocol: call.protocol,
      contextWindow: call.parameters.contextWindow ?? call.entry.fields.contextWindow.value,
      maxOutputTokens: call.parameters.maxOutputTokens ?? call.entry.fields.maxOutputTokens.value,
    });

    let route = call.localRoute;
    if (!route) {
      route = await this.mutations.run(() =>
        this.credentials.withModelCredential(call.account, async (envelope) =>
          call.route(envelope),
        ),
      );
    }

    const compiled = previewModelChat(
      call.account,
      route,
      call.modelId,
      call.parameters,
      call.source,
      {
        facts: call.facts,
        policy: call.policy,
        catalogModels: call.catalogModels,
        systemPrompt: composed.systemPrompt,
      },
    );

    let prepareId: string | undefined;
    let expiresAt: string | undefined;
    if (!input.previewOnly) {
      prepareId = randomUUID();
      const deadline = Date.now() + PREPARE_TTL_MS;
      expiresAt = new Date(deadline).toISOString();
      const lease = setTimeout(() => this.dropPrepared(prepareId!), PREPARE_TTL_MS);
      lease.unref();
      this.prepared.set(prepareId, {
        prepareId,
        instanceId: input.instanceId,
        contextId: input.contextId,
        expiresAt: deadline,
        lease,
        call,
      });
    }

    return {
      ...(prepareId ? { prepareId, expiresAt } : {}),
      instanceId: input.instanceId,
      contextId: input.contextId,
      selection: call.selection,
      bindingRevision: call.bindingRevision,
      settingsRevision: call.settingsRevision,
      protocol: call.protocol,
      method: compiled.method,
      baseUrl: compiled.baseUrl,
      relativePath: compiled.relativePath,
      upstreamModelId: compiled.upstreamModelId,
      consumedParameters: compiled.consumedParameters,
      effectiveThinking: {
        reasoningMode: call.reasoningMode,
        thinkingEnabled: Boolean(call.parameters.thinkingEnabled),
        effort: call.parameters.effort,
      },
      systemPrompt: composed.systemPrompt,
      environment: composed.environment,
      headers: compiled.headers,
      body: compiled.body,
      warnings: compiled.warnings,
    };
  }

  proxy(
    input: NativeInput,
    headers: Headers,
    signal: AbortSignal,
    track: <T>(operation: () => Promise<T>) => Promise<T>,
  ): Promise<Response> {
    let open!: (response: Response) => void, fail!: (err: unknown) => void;
    const ready = new Promise<Response>((ok, bad) => {
      open = ok;
      fail = bad;
    });
    const cancel = new AbortController();
    const deadline = AbortSignal.any([cancel.signal, signal]);
    const work = track(() =>
      this.mutations.run(async () => {
        const preparedEntry =
          "protocol" in input ? this.consumePrepared(input.prepareId, input.protocol) : undefined;
        const chat = preparedEntry?.call;
        const binding = "family" in input ? this.models.readFamilyDirectory(input) : chat!;

        const prepareRoute = (
          route: ModelRoute,
        ): {
          plan?: RequestPlan;
          ruleHeaders?: Record<string, string>;
          bodyBytes?: ArrayBuffer;
          url: URL;
        } => {
          if (!route.familyBindingRevision)
            throw new AppError("conflict", "该协议族的接入配置有冲突，请先核实族根地址");
          const version = headers.get("anthropic-version");
          if (
            version &&
            (route.protocol !== "anthropic-messages" ||
              version !== (route.protocolVersion ?? "2023-06-01"))
          )
            throw new AppError("validation", "协议版本与当前绑定不符");
          if (chat && "body" in input) {
            const plan = chat.compilePlan(route);
            const resolved = resolveNativeChatBody(input.body, plan, chat.modelId, chat.protocol);
            validateNativeBody(resolved.body, plan, route.protocol);
            const bodyBytes = resolved.changed
              ? (new TextEncoder().encode(JSON.stringify(resolved.body)).buffer as ArrayBuffer)
              : input.bytes;
            const { rule } = resolveEffectiveModelRule(chat.modelId, route.requestRule);
            // Gemini 的型号在路径里，同样只接受本地 ID 或解析后的上游 ID。
            if (
              input.model !== undefined &&
              input.model !== plan.upstreamModelId &&
              input.model !== chat.modelId
            )
              throw new AppError("validation", "请求路径中的模型标识与准备上下文不符");
            const url = nativeDestination(
              input,
              binding.account,
              route,
              chatRelativePath(input, plan) ?? modelEndpointDescriptor(route.protocol).relativePath,
              binding.policy,
              binding.source,
            );
            return { plan, ruleHeaders: rule?.headers, bodyBytes, url };
          }
          const url = nativeDestination(
            input,
            binding.account,
            route,
            undefined,
            binding.policy,
            binding.source,
          );
          return { url };
        };

        // Verify live binding/account state and prevalidate local routes before reading credentials.
        binding.check();
        const prevalidated = chat?.localRoute ? prepareRoute(chat.localRoute) : undefined;

        const unwatch = this.models.watchCall(binding.check, (err) => cancel.abort(err));
        try {
          await this.credentials.withModelCredential(binding.account, async (envelope) => {
            deadline.throwIfAborted();
            binding.check();
            const route = binding.route(envelope);
            const prepared = prevalidated ?? prepareRoute(route);
            await transferNative(input, {
              http: this.http,
              account: binding.account,
              envelope,
              route,
              policy: binding.policy,
              source: binding.source,
              url: prepared.url,
              ruleHeaders: prepared.ruleHeaders,
              bodyBytes: prepared.bodyBytes,
              modelId: prepared.plan?.upstreamModelId,
              signal: deadline,
              requestSignal: signal,
              check: binding.check,
              open,
              abort: () => cancel.abort(),
            });
          });
        } catch (err) {
          if (deadline.aborted && deadline.reason instanceof AppError) throw deadline.reason;
          throw err;
        } finally {
          unwatch();
        }
      }),
    );
    void work.catch(fail);
    return ready;
  }

  stop() {
    for (const id of [...this.prepared.keys()]) this.dropPrepared(id);
  }
}
