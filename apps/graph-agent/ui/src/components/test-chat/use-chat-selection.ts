import { computed, ref, type Ref } from "vue";
import type {
  ChatCandidateAccount,
  ChatCandidateEndpoint,
  ChatCandidateModel,
  ChatCandidatesSnapshot,
  ChatThinkingOverride,
  ModelSelection,
  NativeChatProtocol,
} from "@astra-conductor/contract/graph-agent";

const STORAGE_KEY = "graph-agent.chat.last-selection.v1";

export type ChatTarget = ModelSelection;

/** 当前选择在最新候选快照中解析出的账号、模型与端点。 */
export interface ResolvedChatTarget {
  account: ChatCandidateAccount;
  model: ChatCandidateModel;
  endpoint: ChatCandidateEndpoint;
}

function readStoredSelection(): ChatTarget | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ChatTarget>;
    if (
      typeof parsed.providerId === "string" &&
      typeof parsed.accountId === "string" &&
      typeof parsed.modelId === "string" &&
      typeof parsed.protocol === "string"
    ) {
      return parsed as ChatTarget;
    }
  } catch {
    /* Ignore storage errors in restricted environments. */
  }
  return null;
}

function saveStoredSelection(target: ChatTarget | null) {
  try {
    if (!target) window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, JSON.stringify(target));
  } catch {
    /* Ignore storage errors. */
  }
}

/**
 * 试聊的模型选择与思考覆盖。选择会写入本地存储，并在候选快照变化后自动校正；
 * `isLocked` 为真（例如正在接收回复）时拒绝切换。
 */
export function useChatSelection(
  candidates: Readonly<Ref<ChatCandidatesSnapshot | null>>,
  isLocked: () => boolean,
) {
  const selected = ref<ChatTarget | null>(null);
  const thinkingOverride = ref<ChatThinkingOverride | null>(null);

  const active = computed<ResolvedChatTarget | null>(() => {
    const target = selected.value;
    if (!target || !candidates.value) return null;
    const account = candidates.value.accounts.find(
      a => a.providerId === target.providerId && a.accountId === target.accountId,
    );
    if (!account) return null;
    const model = account.models.find(m => m.modelId === target.modelId);
    if (!model) return null;
    const endpoint = model.endpoints.find(e => e.protocol === target.protocol);
    if (!endpoint) return null;
    return { account, model, endpoint };
  });

  function reconcileThinkingOverride() {
    const ep = active.value?.endpoint;
    if (!ep || !thinkingOverride.value) return;
    if (ep.reasoningMode !== "effort") {
      thinkingOverride.value = null;
      return;
    }
    const effort = thinkingOverride.value.effort;
    if (effort && ep.effortLevels.length > 0 && !ep.effortLevels.includes(effort)) {
      thinkingOverride.value = null;
    }
  }

  /** 候选变化后校正选择：保留仍有效的，其次恢复本地存储，最后回退到首个可用端点。 */
  function reconcile(snap: ChatCandidatesSnapshot) {
    const findValid = (t: ChatTarget | null): ChatTarget | null => {
      if (!t) return null;
      const acc = snap.accounts.find(
        a => a.providerId === t.providerId && a.accountId === t.accountId,
      );
      const model = acc?.models.find(m => m.modelId === t.modelId);
      if (!model) return null;
      const exactEp = model.endpoints.find(e => e.protocol === t.protocol);
      if (exactEp) return t;
      const fallbackEp = model.endpoints[0];
      return fallbackEp ? { ...t, protocol: fallbackEp.protocol } : null;
    };

    const next =
      findValid(selected.value) ??
      findValid(readStoredSelection()) ??
      (() => {
        for (const acc of snap.accounts) {
          const firstModel = acc.models[0];
          const firstEp = firstModel?.endpoints[0];
          if (firstModel && firstEp) {
            return {
              providerId: acc.providerId,
              accountId: acc.accountId,
              modelId: firstModel.modelId,
              protocol: firstEp.protocol,
            };
          }
        }
        return null;
      })();

    selected.value = next;
    saveStoredSelection(next);
    reconcileThinkingOverride();
  }

  function pickModel(account: ChatCandidateAccount, model: ChatCandidateModel) {
    if (isLocked()) return;
    const preferred =
      selected.value &&
      model.endpoints.find(e => e.protocol === selected.value?.protocol)?.protocol;
    const protocol = preferred ?? model.endpoints[0]?.protocol;
    if (!protocol) return;
    selected.value = {
      providerId: account.providerId,
      accountId: account.accountId,
      modelId: model.modelId,
      protocol,
    };
    saveStoredSelection(selected.value);
    reconcileThinkingOverride();
  }

  function pickProtocol(protocol: NativeChatProtocol) {
    if (isLocked() || !selected.value) return;
    selected.value = { ...selected.value, protocol };
    saveStoredSelection(selected.value);
    reconcileThinkingOverride();
  }

  function setThinking(next: ChatThinkingOverride | null) {
    if (isLocked()) return;
    thinkingOverride.value = next;
  }

  function applySelection(target: ChatTarget | null | undefined) {
    if (isLocked() || !target || !candidates.value) return;
    const acc = candidates.value.accounts.find(
      a => a.providerId === target.providerId && a.accountId === target.accountId,
    );
    const model = acc?.models.find(m => m.modelId === target.modelId);
    if (!model) return;
    const ep =
      model.endpoints.find(e => e.protocol === target.protocol) ?? model.endpoints[0];
    if (!ep) return;
    selected.value = {
      providerId: target.providerId,
      accountId: target.accountId,
      modelId: target.modelId,
      protocol: ep.protocol,
    };
    saveStoredSelection(selected.value);
    reconcileThinkingOverride();
  }

  function reset() {
    selected.value = null;
    thinkingOverride.value = null;
  }

  return {
    selected,
    thinkingOverride,
    active,
    reconcile,
    applySelection,
    pickModel,
    pickProtocol,
    setThinking,
    reset,
  };
}
