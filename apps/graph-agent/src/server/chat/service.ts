import { randomUUID } from "node:crypto";
import type { EndpointProtocol } from "@astra-conductor/contract/common";
import type {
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
  type NativeDispatch,
  type ParsedNativeChat,
  type PreparedNativePlan,
  type RefreshCoordinator,
} from "@astra-conductor/core/internal";
import { composeChatContext } from "./context.js";
import { projectServerTools } from "../models/server-tool-filter.js";
import { resolveChatTools } from "./server-tools.js";
import { PromptLoader } from "../prompts/loader.js";
import type { GraphModelService } from "../models/service.js";

const PREPARE_TTL_MS = 5 * 60_000;

interface PreparedChatContext {
  prepareId: string;
  instanceId: string;
  contextId: string;
  expiresAt: number;
  lease: NodeJS.Timeout;
  call: ReturnType<GraphModelService["readChatCall"]>;
  plan: PreparedNativePlan;
}

export class GraphChatService {
  private readonly prepared = new Map<string, PreparedChatContext>();

  constructor(
    private readonly models: Pick<
      GraphModelService,
      "readChatCall" | "watchCall" | "assertContext"
    >,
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

  async prepareChat(input: PrepareChatRequest): Promise<PrepareChatResult> {
    const call = this.models.readChatCall(input);
    const bundle = this.prompts.load();
    const configured = projectServerTools(call.entry.serverToolCalling, call.protocol);

    let route = call.localRoute;
    if (!route) {
      route = await this.mutations.run(() =>
        this.credentials.withModelCredential(call.account, async envelope =>
          call.route(envelope),
        ),
      );
    }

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

  proxy(
    prepareId: string,
    parsed: ParsedNativeChat,
    signal: AbortSignal,
    track: <T>(operation: () => Promise<T>) => Promise<T>,
  ): Promise<Response> {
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
    const deadline = AbortSignal.any([cancel.signal, signal]);
    const work = track(() =>
      this.mutations.run(async () => {
        const preparedEntry = this.consumePrepared(prepareId, parsed.protocol);
        const { call, plan } = preparedEntry;

        // Verify live binding/account state and prevalidate local routes before reading credentials.
        call.check();
        let dispatch: NativeDispatch | undefined = call.localRoute
          ? prepareNativeChat(parsed, plan, call.localRoute)
          : undefined;

        const unwatch = this.models.watchCall(call.check, err => cancel.abort(err));
        try {
          await this.credentials.withModelCredential(
            call.account,
            async envelope => {
              deadline.throwIfAborted();
              call.check();
              const route = call.route(envelope);
              if (!dispatch) {
                dispatch = prepareNativeChat(parsed, plan, route);
              } else {
                assertMatchingNativeBinding(dispatch.binding, route);
              }
              await transferNative(dispatch, {
                http: this.http,
                account: call.account,
                envelope,
                route,
                policy: call.policy,
                source: call.source,
                signal: deadline,
                requestSignal: signal,
                check: call.check,
                open: publish,
                abort: () => cancel.abort(),
              });
            },
            dispatch
              ? undefined
              : envelope => {
                  call.check();
                  const route = call.route(envelope);
                  dispatch = prepareNativeChat(parsed, plan, route);
                },
            {
              retryOn: error =>
                nativeAuthRecovery(error, { published, aborted: deadline.aborted }),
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

  stop() {
    for (const id of [...this.prepared.keys()]) this.dropPrepared(id);
  }
}
