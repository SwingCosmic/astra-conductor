import { randomUUID } from "node:crypto";
import type { EndpointProtocol, ModelRoute } from "@astra-conductor/contract/common";
import type {
  CommandContext,
  PrepareChatRequest,
  PrepareChatResult,
} from "@astra-conductor/contract/graph-agent";
import {
  AppError,
  assertMatchingNativeBinding,
  nativeAuthRecovery,
  prepareModelChat,
  prepareNativeChat,
  transferNative,
  type CredentialMutationGate,
  type HttpPort,
  type NativePost,
  type ParsedNativeChat,
  type PreparedNativePlan,
  type RefreshCoordinator,
} from "@astra-conductor/core/internal";
import { composeChatContext } from "./context.js";
import { projectServerTools } from "../models/server-tool-filter.js";
import { resolveChatTools } from "./server-tools.js";
import { PromptLoader } from "../prompts/loader.js";
import type { GraphModelService } from "../models/service.js";
import type {
  JsonObject,
  NativeProxyInvocationInput,
  PreparedNativeDispatchEvent,
} from "./ports.js";
import {
  buildParsedNativeChat,
  computeEffectivePromptSnapshotHash,
  hashPromptSnapshot,
} from "./native-dispatch.js";

const PREPARE_TTL_MS = 5 * 60_000;

interface PreparedChatContext {
  prepareId: string;
  instanceId: string;
  contextId: string;
  expiresAt: number;
  lease: NodeJS.Timeout;
  call: ReturnType<GraphModelService["readChatCall"]>;
  plan: PreparedNativePlan;
  promptSnapshotHash?: string;
}

interface TransferHooks {
  readonly onTransportAttempt?: (event: "send" | "auth-refresh") => void;
  readonly onPreparedDispatch?: (
    dispatch: PreparedNativeDispatchEvent,
  ) => Promise<void> | void;
}

export class GraphChatService {
  private readonly prepared = new Map<string, PreparedChatContext>();

  constructor(
    private readonly models: Pick<
      GraphModelService,
      "readChatCall" | "watchCall" | "assertContext"
    > & {
      getSnapshot?: GraphModelService["getSnapshot"];
    },
    private readonly credentials: Pick<RefreshCoordinator, "withModelCredential">,
    private readonly http: HttpPort,
    private readonly mutations: CredentialMutationGate,
    private readonly prompts = new PromptLoader(),
  ) {}

  private dropPrepared(prepareId: string) {
    const entry = this.prepared.get(prepareId);
    if (!entry) return;
    clearTimeout(entry.lease);
    this.prepared.delete(prepareId);
  }

  private consumePrepared(
    prepareId: string,
    protocol: EndpointProtocol,
  ): PreparedChatContext {
    const entry = this.prepared.get(prepareId);
    if (!entry) {
      throw new AppError("conflict", "对话准备上下文无效、已过期或已使用，请重新发送");
    }
    this.dropPrepared(prepareId);
    if (Date.now() > entry.expiresAt) {
      throw new AppError("conflict", "对话准备上下文已过期，请重新发送");
    }
    this.models.assertContext({
      instanceId: entry.instanceId,
      contextId: entry.contextId,
    });
    if (entry.call.protocol !== protocol) {
      throw new AppError("conflict", "请求入口与准备上下文的协议不符");
    }
    return entry;
  }

  private compilePlanForRoute(
    call: ReturnType<GraphModelService["readChatCall"]>,
    route: ModelRoute,
  ) {
    const bundle = this.prompts.load();
    const configured = projectServerTools(call.entry.serverToolCalling, call.protocol);
    let composed!: ReturnType<typeof composeChatContext>;
    let serverTools!: typeof configured;
    const compiled = prepareModelChat(
      call.account,
      route,
      call.modelId,
      call.parameters,
      call.source,
      {
        facts: call.facts,
        policy: call.policy,
        catalogModels: call.catalogModels,
        serverTools: configured.matched,
        systemPrompt({ serverTools: encoded, parameters }) {
          // Chat mounts no local dispatchers. The upstream may provide additional tools.
          const tools = resolveChatTools(configured, encoded, []);
          serverTools = tools.serverTools;
          composed = composeChatContext(
            {
              providerId: call.account.provider,
              offeringId: call.account.offeringId,
              modelId: call.modelId,
              protocol: call.protocol,
              contextWindow:
                parameters.contextWindow ?? call.entry.fields.contextWindow.value,
              maxOutputTokens:
                parameters.maxOutputTokens ?? call.entry.fields.maxOutputTokens.value,
              serverTools: serverTools.matched,
              localTools: tools.localTools.kept,
            },
            bundle,
          );
          return composed.systemPrompt;
        },
      },
    );
    if (route.requestRule) {
      call.validateParameters(compiled.plan.plan.parameters);
    }
    return {
      compiled,
      composed,
      serverTools,
      promptSnapshotHash: hashPromptSnapshot(composed.systemPrompt),
    };
  }

  async prepareChat(input: PrepareChatRequest): Promise<PrepareChatResult> {
    const call = this.models.readChatCall(input);

    let route = call.localRoute;
    if (!route) {
      route = await this.mutations.run(() =>
        this.credentials.withModelCredential(call.account, async envelope =>
          call.route(envelope),
        ),
      );
    }

    const { compiled, composed, serverTools, promptSnapshotHash } =
      this.compilePlanForRoute(call, route);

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
        plan: compiled.plan,
        promptSnapshotHash,
      });
    }

    const { preview } = compiled;
    return {
      ...(prepareId ? { prepareId, expiresAt } : {}),
      instanceId: input.instanceId,
      contextId: input.contextId,
      selection: call.selection,
      bindingRevision: call.bindingRevision,
      settingsRevision: call.settingsRevision,
      protocol: call.protocol,
      method: preview.method,
      baseUrl: preview.baseUrl,
      relativePath: preview.relativePath,
      upstreamModelId: preview.upstreamModelId,
      consumedParameters: preview.consumedParameters,
      effectiveThinking: {
        reasoningMode: call.reasoningMode,
        thinkingEnabled: Boolean(call.parameters.thinkingEnabled),
        effort: call.parameters.effort,
      },
      systemPrompt: composed.systemPrompt,
      environment: composed.environment,
      serverTools,
      headers: preview.headers,
      body: preview.body,
      warnings: preview.warnings,
    };
  }

  private resolveCommandContext(explicit?: CommandContext): CommandContext {
    if (explicit) return explicit;
    const snapshot = this.models.getSnapshot?.();
    if (!snapshot) {
      throw new AppError("validation", "缺少有效的服务端调用上下文");
    }
    return {
      instanceId: snapshot.stamp.instanceId,
      contextId: snapshot.backend.contextId,
    };
  }

  private executeNativeTransfer(options: {
    signal: AbortSignal;
    track: <T>(operation: () => Promise<T>) => Promise<T>;
    hooks?: TransferHooks;
    prepareBeforeCredential: () => {
      call: ReturnType<GraphModelService["readChatCall"]>;
      plan?: PreparedNativePlan;
      parsed?: ParsedNativeChat;
      dispatch?: NativePost;
      promptSnapshotHash?: string;
    };
    compileForEnvelopeRoute?: (
      call: ReturnType<GraphModelService["readChatCall"]>,
      route: ModelRoute,
    ) => {
      plan: PreparedNativePlan;
      parsed: ParsedNativeChat;
      dispatch: NativePost;
      promptSnapshotHash?: string;
    };
  }): Promise<Response> {
    let open!: (response: Response) => void;
    let fail!: (err: unknown) => void;
    const ready = new Promise<Response>((ok, bad) => {
      open = ok;
      fail = bad;
    });
    let published = false;
    const publish = (response: Response) => {
      published = true;
      open(response);
    };
    const cancel = new AbortController();
    const deadline = AbortSignal.any([cancel.signal, options.signal]);
    const work = options.track(() =>
      this.mutations.run(async () => {
        deadline.throwIfAborted();
        const initial = options.prepareBeforeCredential();
        const { call } = initial;
        let plan = initial.plan;
        let parsed = initial.parsed;
        let dispatch = initial.dispatch;
        let promptSnapshotHash = initial.promptSnapshotHash;

        // Verify live binding/account state before touching credentials.
        call.check();
        if (!dispatch && call.localRoute && plan && parsed) {
          dispatch = prepareNativeChat(parsed, plan, call.localRoute);
        }

        let preparedDispatched = false;
        const ensureDispatchForRoute = (route: ModelRoute): NativePost => {
          if (!dispatch) {
            if (plan && parsed) {
              dispatch = prepareNativeChat(parsed, plan, route);
            } else if (options.compileForEnvelopeRoute) {
              const compiled = options.compileForEnvelopeRoute(call, route);
              plan = compiled.plan;
              parsed = compiled.parsed;
              dispatch = compiled.dispatch;
              promptSnapshotHash = compiled.promptSnapshotHash;
            } else {
              throw new AppError("conflict", "缺少可编译的协议准备计划");
            }
          } else {
            assertMatchingNativeBinding(dispatch.binding, route);
          }
          return dispatch;
        };

        const unwatch = this.models.watchCall(call.check, err => cancel.abort(err));
        try {
          await this.credentials.withModelCredential(
            call.account,
            async envelope => {
              deadline.throwIfAborted();
              call.check();
              let route = call.route(envelope);
              const readyDispatch = ensureDispatchForRoute(route);

              if (!preparedDispatched && options.hooks?.onPreparedDispatch) {
                deadline.throwIfAborted();
                call.check();
                assertMatchingNativeBinding(readyDispatch.binding, route);
                const credentialFreeBody = JSON.parse(
                  new TextDecoder("utf-8").decode(readyDispatch.bytes),
                ) as JsonObject;
                const effectiveHash = computeEffectivePromptSnapshotHash(
                  call.protocol,
                  credentialFreeBody,
                  promptSnapshotHash,
                );
                preparedDispatched = true;
                await options.hooks.onPreparedDispatch({
                  credentialFreeBody,
                  ...(effectiveHash !== undefined
                    ? { promptSnapshotHash: effectiveHash }
                    : {}),
                  upstreamModelId: readyDispatch.upstreamModelId,
                  bindingRevision: readyDispatch.binding.bindingRevision,
                  offeringId: call.account.offeringId,
                });
                // Re-verify abort & live binding state after async archive hook before sending.
                deadline.throwIfAborted();
                call.check();
                route = call.route(envelope);
                assertMatchingNativeBinding(readyDispatch.binding, route);
              }

              await transferNative(readyDispatch, {
                http: this.http,
                account: call.account,
                envelope,
                route,
                policy: call.policy,
                source: call.source,
                signal: deadline,
                requestSignal: options.signal,
                check: call.check,
                open: publish,
                abort: () => cancel.abort(),
                ...(options.hooks?.onTransportAttempt
                  ? { onSend: () => options.hooks!.onTransportAttempt!("send") }
                  : {}),
              });
            },
            dispatch
              ? undefined
              : envelope => {
                  call.check();
                  const route = call.route(envelope);
                  ensureDispatchForRoute(route);
                },
            {
              retryOn: error => {
                const willRetry = nativeAuthRecovery(error, {
                  published,
                  aborted: deadline.aborted,
                });
                if (willRetry) {
                  options.hooks?.onTransportAttempt?.("auth-refresh");
                }
                return willRetry;
              },
            },
          );
        } catch (err) {
          if (deadline.aborted && deadline.reason instanceof AppError)
            throw deadline.reason;
          throw err;
        } finally {
          unwatch();
        }
      }),
    );
    void work.catch(fail);
    return ready;
  }

  proxy(
    prepareId: string,
    parsed: ParsedNativeChat,
    signal: AbortSignal,
    track: <T>(operation: () => Promise<T>) => Promise<T>,
  ): Promise<Response> {
    return this.executeNativeTransfer({
      signal,
      track,
      prepareBeforeCredential: () => {
        const preparedEntry = this.consumePrepared(prepareId, parsed.protocol);
        return {
          call: preparedEntry.call,
          plan: preparedEntry.plan,
          parsed,
          promptSnapshotHash: preparedEntry.promptSnapshotHash,
        };
      },
    });
  }

  /**
   * Server-side in-process native proxy invocation for the message/translation layer (§4.2, §6.3).
   * Shares the exact native proxy compilation, binding checks, `watchCall`, 401 refresh retry,
   * and `SecretGuard` pipeline while exposing credential-free `onPreparedDispatch` and
   * `onTransportAttempt` hooks on a caller-owned `AbortSignal`.
   */
  invokeNative(
    input: NativeProxyInvocationInput,
    track: <T>(operation: () => Promise<T>) => Promise<T>,
  ): Promise<Response> {
    return this.executeNativeTransfer({
      signal: input.signal,
      track,
      hooks: {
        onTransportAttempt: input.onTransportAttempt,
        onPreparedDispatch: input.onPreparedDispatch,
      },
      prepareBeforeCredential: () => {
        if (input.protocol !== input.selection.protocol) {
          throw new AppError("conflict", "请求入口与所选协议不符");
        }
        if (input.prepareId) {
          const preparedEntry = this.consumePrepared(input.prepareId, input.protocol);
          const parsed = buildParsedNativeChat(
            input.protocol,
            input.nativeBody,
            preparedEntry.plan,
            { stream: input.stream, model: input.model },
          );
          return {
            call: preparedEntry.call,
            plan: preparedEntry.plan,
            parsed,
            promptSnapshotHash: preparedEntry.promptSnapshotHash,
          };
        }

        const context = this.resolveCommandContext(input.commandContext);
        const call = this.models.readChatCall({
          ...context,
          selection: input.selection,
          expectedSettingsRevision: input.expectedSettingsRevision,
          expectedBindingRevision: input.expectedBindingRevision,
          ...(input.thinking !== undefined ? { thinking: input.thinking } : {}),
        });
        if (call.localRoute) {
          const { compiled, promptSnapshotHash } = this.compilePlanForRoute(
            call,
            call.localRoute,
          );
          const parsed = buildParsedNativeChat(
            input.protocol,
            input.nativeBody,
            compiled.plan,
            { stream: input.stream, model: input.model },
          );
          const dispatch = prepareNativeChat(parsed, compiled.plan, call.localRoute);
          return {
            call,
            plan: compiled.plan,
            parsed,
            dispatch,
            promptSnapshotHash,
          };
        }
        return { call };
      },
      compileForEnvelopeRoute: (call, route) => {
        const { compiled, promptSnapshotHash } = this.compilePlanForRoute(call, route);
        const parsed = buildParsedNativeChat(
          input.protocol,
          input.nativeBody,
          compiled.plan,
          { stream: input.stream, model: input.model },
        );
        const dispatch = prepareNativeChat(parsed, compiled.plan, route);
        return {
          plan: compiled.plan,
          parsed,
          dispatch,
          promptSnapshotHash,
        };
      },
    });
  }

  stop() {
    for (const id of [...this.prepared.keys()]) this.dropPrepared(id);
  }
}
