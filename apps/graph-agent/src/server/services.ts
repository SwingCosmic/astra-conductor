import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  AppError,
  AppearanceService,
  AuthCoordinator,
  CommonProviderApplicationService,
  CredentialVault,
  CatalogReaderPool,
  CredentialMutationGate,
  CredentialMigrationService,
  SelectedBusinessStorage,
  RefreshCoordinator,
  SwitchingCredentialService,
  credentialDirectoryRequest,
  protocolRegistry,
  unavailableDirectoryPicker,
  type AuthorizationInteractionService,
  type CredentialCipherPort,
  type DirectoryPicker,
  type FileService,
  type HttpPort,
  type StartOAuthCallbackServer,
} from "@astra-conductor/core/internal";
import type {
  BackendContext,
  CredentialManagementStatus,
} from "@astra-conductor/contract/common";
import type {
  ChatCandidatesSnapshot,
  GraphChatChangeReason,
  PrepareChatResult,
} from "@astra-conductor/contract/graph-agent";
import {
  BROKER_COMPATIBILITY,
  type BrokerHost,
} from "@astra-conductor/credentials/host/windows";
import { migrationHttpService } from "@astra-conductor/core/http";
import { CustomProviders } from "./custom-providers/service.js";
import { GraphBusinessDatabase } from "../platform/business-database.js";
import { GraphStorage } from "../platform/storage.js";
import { GraphCredentialRuntime } from "./runtime.js";
import {
  resolveAdoptedBinding,
  writeBrokerBinding,
  type BrokerBinding,
} from "../platform/broker-binding.js";

import { GraphModelService } from "./models/service.js";
import type { ProviderPresetsRegistry } from "./models/provider-presets.js";
import { GraphChatService } from "./chat/service.js";
import { NativeProxyInvoker } from "./chat/NativeProxyInvoker.js";
import {
  AgentLoopController,
  DEFAULT_MAX_CONCURRENT_TOOL_CALLS,
  InMemoryLoopCheckpointSink,
  type LoopToolDispatchPort,
} from "./chat/loop/index.js";
import {
  RunStreamHub,
  TranslationExecutor,
  type PreparedTurnContext,
} from "./chat/stream/index.js";
import {
  ChatRestrictedFilePolicy,
  ChatTempDirectoryManager,
  createCoreFileToolDispatcher,
  createCoreFileToolRegistry,
  type LocalToolRegistry,
} from "./tools/index.js";
import {
  ChatStoreError,
  defaultUserDataDirectory,
  SqliteConversationStore,
} from "./chat/store/index.js";
import type {
  ICommitQueue,
  IConversationObjectStore,
  IConversationStore,
  IRunStreamHub,
  ITranslationExecutor,
} from "./chat/ports.js";
import type { PromptLoader } from "./prompts/loader.js";
import { NewApiService } from "./new-api/service.js";
import { reserveNewApiCreation } from "./new-api/creations.js";

export interface GraphChatRuntime {
  readonly store: IConversationStore;
  readonly objectStore: IConversationObjectStore;
  readonly commitQueue: ICommitQueue;
  readonly streamHub: IRunStreamHub;
  readonly executor: ITranslationExecutor;
  readonly controller: AgentLoopController;
  readonly chatTempManager: ChatTempDirectoryManager;
}

export type GraphChatDataDirectoryState =
  | { readonly status: "ready"; readonly path: string }
  | {
      readonly status: "unavailable";
      readonly path: string;
      readonly errorCode: string;
      readonly errorMessage: string;
    };

function safeChatUnavailableMessage(error: unknown): string {
  if (error instanceof ChatStoreError) {
    switch (error.reason) {
      case "DATA_DIRECTORY_LOCKED":
        return "默认聊天数据目录已被其他进程占用（DATA_DIRECTORY_UNAVAILABLE），请先关闭占用该目录的实例后重试";
      case "INVALID_DATA_DIRECTORY_PATH":
        return "默认聊天数据目录路径无效或指向符号链接（DATA_DIRECTORY_UNAVAILABLE）";
      case "DATA_DIRECTORY_NOT_WRITABLE":
        return "默认聊天数据目录不可写（DATA_DIRECTORY_UNAVAILABLE），请检查目录权限后重试";
      case "DATA_DIRECTORY_OVERLAPS_FORBIDDEN_PATH":
        return "默认聊天数据目录与受保护目录重叠（DATA_DIRECTORY_UNAVAILABLE）";
      case "SCHEMA_INCOMPATIBLE":
        return "默认聊天状态数据库版本或结构不兼容（DATA_DIRECTORY_UNAVAILABLE）";
      default:
        return "默认聊天数据目录不可用（DATA_DIRECTORY_UNAVAILABLE），请检查目录状态后重试";
    }
  }
  return "默认聊天数据目录不可用（DATA_DIRECTORY_UNAVAILABLE），请检查目录状态后重试";
}

function openDefaultChatStore(
  directory: string,
  nativeBinding?: string,
): {
  store: SqliteConversationStore | null;
  unavailableError: ChatStoreError | null;
  state: GraphChatDataDirectoryState;
} {
  const targetPath = defaultUserDataDirectory(directory);
  try {
    const store = SqliteConversationStore.openDefault(directory, { nativeBinding });
    return {
      store,
      unavailableError: null,
      state: { status: "ready", path: store.layout.root },
    };
  } catch (error) {
    const message = safeChatUnavailableMessage(error);
    const unavailableError = new ChatStoreError("DATA_DIRECTORY_UNAVAILABLE", message, {
      cause: error,
    });
    return {
      store: null,
      unavailableError,
      state: {
        status: "unavailable",
        path: targetPath,
        errorCode: "DATA_DIRECTORY_UNAVAILABLE",
        errorMessage: message,
      },
    };
  }
}

function formatThinkingSummary(prepared: PrepareChatResult): string | null {
  const { reasoningMode, thinkingEnabled, effort } = prepared.effectiveThinking;
  if (reasoningMode === "none") return null;
  if (!thinkingEnabled) return "已关闭";
  return effort ? `思考：${effort}` : "思考已开启";
}

function buildPreparedTurnContext(
  prepared: PrepareChatResult,
  candidates: ChatCandidatesSnapshot | null,
): PreparedTurnContext {
  const account = candidates?.accounts.find(
    a =>
      a.accountId === prepared.selection.accountId &&
      a.providerId === prepared.selection.providerId,
  );
  const model = account?.models.find(m => m.modelId === prepared.selection.modelId);
  const endpoint = model?.endpoints.find(e => e.protocol === prepared.protocol);

  return {
    prepared,
    displayMetaBase: {
      providerId: prepared.selection.providerId,
      providerDisplayName: account?.providerDisplayName ?? prepared.selection.providerId,
      offeringId: prepared.environment.offeringId,
      accountId: prepared.selection.accountId,
      accountDisplayName: account?.accountDisplayName ?? prepared.selection.accountId,
      modelId: prepared.selection.modelId,
      modelDisplayName: model?.displayName ?? prepared.selection.modelId,
      protocol: prepared.protocol,
      endpointLabel: endpoint?.label ?? prepared.protocol,
      thinkingSummary: formatThinkingSummary(prepared),
    },
    reasoningDisplay: {
      thinkingEnabled: prepared.effectiveThinking.thinkingEnabled,
      mode:
        prepared.effectiveThinking.reasoningMode === "none"
          ? "none"
          : (endpoint?.reasoningOutputMode ?? "unknown"),
    },
  };
}

function assembleChatRuntime(params: {
  store: SqliteConversationStore;
  chat: GraphChatService;
  models: GraphModelService;
  toolRegistry: LocalToolRegistry;
  track: <T>(operation: () => Promise<T>) => Promise<T>;
  publishChatChanged: (reasons: readonly GraphChatChangeReason[]) => void;
}): GraphChatRuntime {
  const { store, chat, models, toolRegistry, track, publishChatChanged } = params;
  const proxyInvoker = new NativeProxyInvoker(chat, track);
  const streamHub = new RunStreamHub({
    snapshotProvider: conversationId => {
      const page = store.listMessages({ conversationId, limit: 200 }, null);
      return {
        messages: page.messages,
        activeRun: null,
        rawRetentionState: page.rawRetentionState,
      };
    },
  });
  const executor = new TranslationExecutor({
    store,
    objectStore: store.objectStore,
    commitQueue: store.commitQueue,
    streamHub,
    proxyInvoker,
    translators: protocol => protocolRegistry.resolveChatTranslator(protocol),
  });
  const chatTempManager = new ChatTempDirectoryManager(store.layout.chatTempDir);
  const coreToolDispatcher = createCoreFileToolDispatcher({
    registry: toolRegistry,
    maxConcurrentToolCalls: DEFAULT_MAX_CONCURRENT_TOOL_CALLS,
  });
  const toolDispatcher: LoopToolDispatchPort = {
    executeToolCall(request) {
      const filePolicy = new ChatRestrictedFilePolicy({
        agentTempDir: chatTempManager.getSessionDir(request.conversationId),
        redactedRoots: [store.layout.root, store.layout.chatTempDir],
      });
      return coreToolDispatcher.dispatchOne(request.call, {
        mode: "chat",
        conversationId: request.conversationId,
        filePolicy,
        effectiveToolNames: request.effectiveLocalTools.map(tool => tool.name),
        maxConcurrentToolCalls: DEFAULT_MAX_CONCURRENT_TOOL_CALLS,
        signal: request.signal,
      });
    },
  };
  const chatLocalToolCandidates = toolRegistry.exportCandidates("chat");
  const controller = new AgentLoopController({
    store,
    objectStore: store.objectStore,
    commitQueue: store.commitQueue,
    streamHub,
    executor,
    profileId: "chat",
    checkpointSink: new InMemoryLoopCheckpointSink(),
    toolDispatcher,
    prepareStep: async input => {
      const stepPrepared = await chat.prepareStep({
        instanceId: input.request.instanceId,
        contextId: input.request.contextId,
        selection: input.request.selection,
        expectedSettingsRevision: input.request.expectedSettingsRevision,
        expectedBindingRevision: input.request.expectedBindingRevision,
        ...(input.request.thinking !== undefined
          ? { thinking: input.request.thinking }
          : {}),
        localToolCandidates: chatLocalToolCandidates,
        historyMessages: input.historyMessages,
        priorContinuation: input.priorContinuation,
        pairedToolResults: input.pairedToolResults,
        isSingleTurnSlice: false,
      });
      if (stepPrepared.kind !== "ready" || !stepPrepared.prepared) {
        return stepPrepared;
      }
      const candidates = await models.listChatCandidates().catch(() => null);
      const enriched = buildPreparedTurnContext(stepPrepared.prepared, candidates);
      return {
        ...stepPrepared,
        displayMetaBase: enriched.displayMetaBase,
        reasoningDisplay: enriched.reasoningDisplay,
      };
    },
    onChatChanged: publishChatChanged,
  });
  return {
    store,
    objectStore: store.objectStore,
    commitQueue: store.commitQueue,
    streamHub,
    executor,
    controller,
    chatTempManager,
  };
}
export interface GraphServicesOptions {
  directory: string;
  nativeBinding?: string;
  host: BrokerHost;
  http: HttpPort;
  cipher?: CredentialCipherPort;
  files: FileService;
  callbackServer: { start: StartOAuthCallbackServer };
  authorization: AuthorizationInteractionService;
  directoryPicker?: DirectoryPicker;
  brokerBinding?: BrokerBinding;
  rememberedBindingError?: string | null;
  providerPresets?: () => ProviderPresetsRegistry;
  promptLoader?: PromptLoader;
}

export async function createGraphServices(options: GraphServicesOptions) {
  const business = new GraphBusinessDatabase(options.directory, options.nativeBinding);
  try {
    return await assembleGraphServices(options, business);
  } catch (error) {
    business.db.close();
    throw error;
  }
}

async function assembleGraphServices(
  options: GraphServicesOptions,
  business: GraphBusinessDatabase,
) {
  const privateReady = options.cipher ? await options.cipher.isAvailable() : false;
  const directoryPicker = options.directoryPicker ?? unavailableDirectoryPicker;
  const appSettings = new GraphStorage(
    path.join(options.directory, "app-settings.json"),
    "settings",
  );
  const vaultFile = options.cipher
    ? new GraphStorage(
        path.join(options.directory, "private-business.json"),
        "credentials",
      )
    : undefined;
  const base = business.source("private", vaultFile ?? appSettings, Boolean(vaultFile));
  const profileStorage: typeof base = vaultFile
    ? {
        ...base,
        settings: {
          get: key => appSettings.settings.get(key) ?? vaultFile.settings.get(key),
          save: appSettings.settings.save,
        },
        transaction: <T>(op: () => T) =>
          base.transaction(() => appSettings.transaction(op)),
        close: () => {
          base.close();
          appSettings.close();
        },
      }
    : base;
  const privateStorage = options.cipher ? profileStorage : undefined;
  const storage = new SelectedBusinessStorage(profileStorage, identity =>
    business.source(identity),
  );
  const appearance = new AppearanceService({ settings: storage.settings });
  const mutations = new CredentialMutationGate();
  const unavailable = async (): Promise<never> => {
    throw new AppError("service-unavailable", "请接入已授权的共享凭据服务");
  };
  const credentials = new SwitchingCredentialService(
    privateStorage
      ? new CredentialVault(privateStorage, options.cipher!, undefined, mutations)
      : { load: unavailable, save: unavailable, saveAccount: unavailable },
  );
  let webContextId = randomUUID();
  let webConnected = false;
  const listeners = new Set<(event: unknown) => void>();
  const eventControllers = new Set<AbortController>();
  const operations = new Set<Promise<unknown>>();
  const instanceId = randomUUID();
  let providers: CommonProviderApplicationService;
  let stopped = false;
  let models: GraphModelService;
  const publish = () => {
    if (!migration && webConnected !== runtime.isConnected) {
      webConnected = runtime.isConnected;
      webContextId = randomUUID();
    }
    if (!providers || stopped) return;
    const revision = providers.getRevision();
    for (const scope of ["providers", "credentials"] as const) {
      const event = {
        schemaVersion: 1,
        instanceId,
        revision,
        occurredAt: new Date().toISOString(),
        reasons: ["accounts", "credentials"],
        contextId: providers.getBackend().contextId,
        stamp: { instanceId, scope, revision },
      };
      for (const listener of listeners) listener(event);
    }
    models?.bindingsChanged();
  };
  const runtime = new GraphCredentialRuntime(options.host, options.http, {
    storage,
    credentials,
    files: options.files,
    callbackServer: options.callbackServer,
    sharedSelected: binding => storage.selectShared(binding),
    changed: () => providers?.changed(),
  });
  const auth = new AuthCoordinator(runtime.providers, undefined, {
    authorization: options.authorization,
    changed: () => providers?.changed(),
  });
  const refresh = new RefreshCoordinator(
    storage,
    credentials,
    runtime.providers,
    undefined,
    undefined,
    mutations,
  );
  const migration =
    privateStorage && options.cipher
      ? new CredentialMigrationService({
          product: "graph-agent",
          cacheDirectory: path.join(options.directory, "credential-sharing"),
          privateDataDirectory: options.directory,
          storage: privateStorage,
          selectStorage: (selection, binding) =>
            selection === "shared" && binding
              ? storage.selectShared(binding)
              : storage.selectPrivate(),
          cipher: options.cipher,
          mutations,
          providers: runtime.providers,
          host: options.host,
          switcher: credentials,
          hasActiveAuth: () => auth.hasActiveSessions(),
          directoryPicker,
          changed: () => providers?.changed(),
        })
      : undefined;
  const backend = (): BackendContext => {
    if (migration) {
      const current = migration.getBackendContext();
      return current.active === "private" && !privateReady
        ? { ...current, active: "unavailable" }
        : current;
    }
    return {
      contextId: webContextId,
      selected: "shared",
      active: runtime.isConnected ? "shared" : "unavailable",
    };
  };
  const visible = () =>
    migration
      ? migration.visibleAccountIds()
      : (runtime.visibleAccountIds() ?? new Set<string>());
  const customProviders = new CustomProviders(business.db, () => providers.changed());
  providers = new CommonProviderApplicationService({
    connectionProviders: customProviders,
    accountDeleted: id => business.unlinkDeletedAccount(id),
    storage,
    credentials,
    auth,
    registry: runtime.providers,
    refresh,
    mutations,
    instanceId,
    backend,
    assertWritable: () => {
      const current = backend();
      if (current.selected === "private" && !privateReady)
        throw new AppError("secure-storage", "系统安全存储不可用，请恢复后重试");
      if (current.active === "unavailable")
        throw new AppError("service-unavailable", "请接入已授权的共享凭据服务");
    },
    visibleAccountIds: visible,
    changed: publish,
  });
  const catalogReaders = new CatalogReaderPool();
  models = new GraphModelService({
    catalogReaders,
    repository: business.models,
    visibilityRef: () => storage.visibilityRef,
    connectionProviders: providers.routeSource,
    providerPresets: options.providerPresets,
    customProviders,
    storage,
    credentials,
    refresh,
    http: options.http,
    mutations,
    providers,
    visible,
    registry: runtime.providers,
    publish(reason) {
      if (stopped) return;
      const revision = models.getRevision();
      const event = {
        schemaVersion: 1,
        instanceId,
        revision,
        occurredAt: new Date().toISOString(),
        stamp: { instanceId, scope: "graph-agent.models", revision },
        contextId: backend().contextId,
        reasons: [reason],
      };
      for (const listener of listeners) listener(event);
    },
  });
  const coreFileToolRegistry = createCoreFileToolRegistry();
  const chat = new GraphChatService(
    models,
    refresh,
    options.http,
    mutations,
    options.promptLoader,
    coreFileToolRegistry.exportCandidates("chat"),
  );
  let chatEventRevision = 0;
  const publishChatChanged = (reasons: readonly GraphChatChangeReason[]) => {
    if (stopped || reasons.length === 0) return;
    chatEventRevision += 1;
    const event = {
      schemaVersion: 1,
      instanceId,
      revision: chatEventRevision,
      occurredAt: new Date().toISOString(),
      stamp: { instanceId, scope: "graph-agent.chat", revision: chatEventRevision },
      contextId: backend().contextId,
      reasons: [...reasons],
    };
    for (const listener of listeners) listener(event);
  };
  const track = <T>(operation: () => T | Promise<T>): Promise<T> => {
    if (stopped)
      return Promise.reject(new AppError("service-unavailable", "服务正在停止"));
    const pending = Promise.resolve().then(operation);
    operations.add(pending);
    void pending.then(
      () => operations.delete(pending),
      () => operations.delete(pending),
    );
    return pending;
  };
  const newApi = new NewApiService({
    providers,
    sites: customProviders,
    credentials,
    mutations,
    visible,
    http: options.http,
    account: id => storage.accounts.get(id),
    reserveCreation: (input, site) =>
      reserveNewApiCreation(business.db, input, storage.visibilityRef, site),
    retireCatalogs: ({ accountId, offeringId, providerId }) =>
      business.models.removeAccountCatalog({
        accountId,
        offeringId,
        providerId,
        visibilityRef: storage.visibilityRef,
      }),
    watch: (check, onStale) => models.watchCall(check, onStale),
  });
  let binding = options.brokerBinding;
  let rememberedError = options.rememberedBindingError ?? null;
  let gate = Promise.resolve();
  const exclusive = <T>(action: () => Promise<T>): Promise<T> => {
    const run = gate.then(action, action);
    gate = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
  const retryWeb = () =>
    exclusive(async () => {
      const current = binding;
      if (!current)
        throw new AppError("capability-unavailable", "请先接入已授权的共享目录");
      if (auth.hasActiveSessions())
        throw new AppError("conflict", "请先完成或取消当前账号授权");
      await mutations.freeze();
      try {
        await runtime.activate(current, () => providers.changed());
      } finally {
        mutations.resume();
        providers.changed();
      }
    });
  const adoptVault = (vaultDirectory: string, clientId?: string) =>
    exclusive(async () => {
      if (auth.hasActiveSessions())
        throw new AppError("conflict", "请先完成或取消当前账号授权");
      const next = await resolveAdoptedBinding(
        options.directory,
        vaultDirectory,
        clientId,
        binding,
      );
      writeBrokerBinding(options.directory, next);
      binding = next;
      rememberedError = null;
      await mutations.freeze();
      try {
        await runtime.activate(next, () => providers.changed());
      } finally {
        mutations.resume();
        providers.changed();
      }
    });
  const webCredentials = {
    async getStatus(): Promise<CredentialManagementStatus> {
      const host = options.host;
      const installation = await host.inspect();
      const current = binding;
      const service =
        current && installation.installState === "installed"
          ? await host.status?.(current.vaultDirectory)
          : undefined;
      const accounts = runtime.isConnected ? await runtime.accounts() : [];
      return {
        ...installation,
        localPackageDirectory: host.localPackageDirectory,
        localPackageState: (await host.inspectPackage?.()) ?? "unknown",
        requiredApiLevel: BROKER_COMPATIBILITY.requiredApiLevel,
        downloadState: "not-configured",
        directorySelectionAvailable: true,
        migrationState: null,
        available: runtime.isConnected,
        serviceState: service?.serviceState ?? "NOT_CHECKED",
        vaultDirectory: current?.vaultDirectory ?? null,
        storageVersion: null,
        recordCount: accounts.length,
        frozen: mutations.isFrozen,
        deliveryAcknowledged: false,
        rememberedKey: false,
        selectedBackend: "shared",
        activeBackend: runtime.isConnected ? "shared" : "unavailable",
        snapshotAt: null,
        keyCleanupPending: false,
        sessionCleanupPending: false,
        brokerOwnership: service?.brokerOwnership ?? "NOT_CHECKED",
        lastError: current ? null : rememberedError,
        role: "receiver",
        privateAvailable: false,
        connected: runtime.isConnected,
        accounts,
        wizard: null,
        instanceId,
        contextId: webContextId,
        capabilities: {
          adoptVault: { state: "enabled" },
          retry: current
            ? { state: "enabled" }
            : { state: "disabled", reason: "请先接入已授权的共享目录" },
          verifyImport: { state: "hidden" },
          confirmImport: { state: "hidden" },
          exportCredentials: { state: "hidden" },
          returnToPrivate: { state: "hidden" },
        },
      };
    },
    selectDirectory: () => directoryPicker.selectDirectory(credentialDirectoryRequest),
    adoptVault,
    retry: retryWeb,
  };
  const credentialManagement = migration
    ? migrationHttpService(migration, providers)
    : webCredentials;
  if (migration) await migration.start();
  else if (binding) await retryWeb().catch(() => undefined);

  const defaultChatStore = openDefaultChatStore(options.directory, options.nativeBinding);
  const chatStore = defaultChatStore.store;
  const chatRuntime = chatStore
    ? assembleChatRuntime({
        store: chatStore,
        chat,
        models,
        toolRegistry: coreFileToolRegistry,
        track,
        publishChatChanged,
      })
    : null;
  const requireChatRuntime = (): GraphChatRuntime => {
    if (chatRuntime) return chatRuntime;
    throw (
      defaultChatStore.unavailableError ??
      new ChatStoreError(
        "DATA_DIRECTORY_UNAVAILABLE",
        "默认聊天数据目录不可用（DATA_DIRECTORY_UNAVAILABLE）",
      )
    );
  };

  const siteReader = catalogReaders.get("new-api");

  return {
    appearance,
    providers,
    customProviders,
    async listSiteModels(
      providerId: string,
      offeringId: string,
      revision: number,
      signal: AbortSignal,
    ) {
      const site = () => {
        if (customProviders.revision(providerId) !== revision)
          throw new AppError("conflict", "接入点配置已变化，请重新打开站点目录");
        const url = customProviders.newApiSite(providerId, offeringId);
        if (!url)
          throw new AppError("capability-unavailable", "此接入点没有 New API 站点目录");
        return url;
      };
      const { models } = await siteReader.read(options.http, site(), signal, {
        allowStale: false,
        timeoutMs: 10_000,
      });
      site();
      return models.map(({ modelId, displayName, endpointTypes, prices, billing }) => ({
        modelId,
        displayName,
        endpointTypes,
        prices,
        billing,
      }));
    },
    async verifyAccountCredential(
      accountId: string,
      expected: unknown,
      context: Parameters<typeof providers.assertContext>[0],
    ) {
      const snapshot = await providers.getSnapshot();
      providers.assertContext(context);
      const conn = snapshot.connections.find(c => c.accountId === accountId);
      if (
        !conn ||
        conn.recordRevision !== expected ||
        conn.actions.editConnection?.state !== "enabled"
      )
        throw new AppError("conflict", "账号凭据或编辑权限已变化，请重读");
      const current = await credentials.loadCurrent(accountId);
      const latest = await providers.getSnapshot();
      providers.assertContext(context);
      if (
        current.accountId !== accountId ||
        current.authMethod !== "api-key" ||
        storage.accounts.get(accountId)?.provider !== current.provider ||
        latest.connections.find(c => c.accountId === accountId)?.recordRevision !==
          expected
      )
        throw new AppError("stale-binding", "凭据与当前账号不匹配");
      return current.provider;
    },
    models,
    chat,
    chatDataDirectory: defaultChatStore.state,
    conversationStore: chatRuntime?.store ?? null,
    conversationObjectStore: chatRuntime?.objectStore ?? null,
    translationExecutor: chatRuntime?.executor ?? null,
    runStreamHub: chatRuntime?.streamHub ?? null,
    singleTurnChat: chatRuntime?.controller ?? null,
    chatTempManager: chatRuntime?.chatTempManager ?? null,
    cleanupChatTemp: async (conversationId: string) => {
      if (!chatRuntime) return { removed: false };
      return chatRuntime.chatTempManager.cleanupSessionDir(conversationId);
    },
    requireChatRuntime,
    notifyChatChanged: publishChatChanged,
    newApi,
    credentials: credentialManagement,
    runtime,
    get stopped() {
      return stopped;
    },
    track,
    eventStream(signal: AbortSignal): Response {
      const controller = new AbortController();
      eventControllers.add(controller);
      const combined = AbortSignal.any([signal, controller.signal]);
      const encoder = new TextEncoder();
      let cleanup = () => undefined as void;
      const stream = new ReadableStream<Uint8Array>({
        start(output) {
          let closed = false;
          const send = (type: string, value: unknown) => {
            if (closed) return;
            if ((output.desiredSize ?? 0) < -64) {
              cleanup();
              return;
            }
            output.enqueue(
              encoder.encode(`event: ${type}\ndata: ${JSON.stringify(value)}\n\n`),
            );
          };
          const changed = (event: unknown) => send("changed", event);
          const heartbeat = setInterval(() => send("heartbeat", null), 15_000);
          heartbeat.unref?.();
          cleanup = () => {
            if (closed) return;
            closed = true;
            clearInterval(heartbeat);
            listeners.delete(changed);
            eventControllers.delete(controller);
            combined.removeEventListener("abort", cleanup);
            try {
              output.close();
            } catch {
              /* cancelled reader */
            }
          };
          listeners.add(changed);
          combined.addEventListener("abort", cleanup, { once: true });
          if (combined.aborted || stopped) {
            cleanup();
            return;
          }
          const revision = providers.getRevision();
          send("ready", {
            schemaVersion: 1,
            instanceId,
            revision,
            stamps: [
              ...["providers", "credentials"].map(scope => ({
                instanceId,
                scope,
                revision,
              })),
              { instanceId, scope: "graph-agent.models", revision: models.getRevision() },
              { instanceId, scope: "graph-agent.chat", revision: chatEventRevision },
            ],
          });
        },
        cancel() {
          cleanup();
        },
      });
      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache, no-transform",
        },
      });
    },
    async stop() {
      if (stopped) return;
      stopped = true;
      for (const controller of eventControllers) controller.abort();
      const chatShutdown = chatRuntime?.controller.stopAll(3_000);
      chat.stop();
      const catalogsStopped = models.stop();
      auth.cancelAll();
      try {
        await auth.drain();
        await Promise.allSettled([
          ...(chatShutdown ? [chatShutdown] : []),
          catalogsStopped,
          ...operations,
        ]);
        await migration?.stop();
      } finally {
        try {
          await chatStore?.close();
        } finally {
          try {
            await runtime.dispose();
          } finally {
            storage.close();
            business.db.close();
          }
        }
      }
    },
  };
}
export type GraphServices = Awaited<ReturnType<typeof createGraphServices>>;
