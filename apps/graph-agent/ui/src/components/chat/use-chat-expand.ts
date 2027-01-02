import { computed, ref, type Ref } from "vue";
import type { UnifiedChatMessage } from "@astra-conductor/contract/graph-agent";
import { findLatestActiveStepId, hasRunningReasoningSegment } from "./chat-content.js";

/** 管理步骤/分组本地折叠展开态与活跃思考段的 1 秒视觉节拍器。 */
export function useChatExpand(messages: Readonly<Ref<readonly UnifiedChatMessage[]>>) {
  const userExpanded = ref<Record<string, boolean>>({});
  const groupExpanded = ref<Record<string, boolean>>({});
  const nowTick = ref(Date.now());
  let tickTimer: ReturnType<typeof setInterval> | null = null;

  const latestActiveStepId = computed(() => findLatestActiveStepId(messages.value));

  function stopTicker() {
    if (tickTimer !== null) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
  }

  function syncTicker(nowMs = Date.now()) {
    if (hasRunningReasoningSegment(messages.value)) {
      if (tickTimer === null) {
        nowTick.value = nowMs;
        tickTimer = setInterval(() => {
          nowTick.value = Date.now();
        }, 1000);
      }
    } else {
      stopTicker();
    }
  }

  function resetExpanded() {
    userExpanded.value = {};
    groupExpanded.value = {};
  }

  /**
   * 折叠规则：
   * - 用户手动点击过的步骤始终尊重用户选择；
   * - 尾部活跃区默认仅展开最新一步；
   * - 已折叠分组内部默认收起。
   */
  function isActivityExpanded(id: string | undefined, inGroup = false) {
    if (!id) return false;
    if (Object.hasOwn(userExpanded.value, id)) {
      return Boolean(userExpanded.value[id]);
    }
    if (inGroup) return false;
    return latestActiveStepId.value === id;
  }

  function toggleActivity(id: string | undefined, inGroup = false) {
    if (!id) return;
    const currentlyOpen = isActivityExpanded(id, inGroup);
    userExpanded.value = { ...userExpanded.value, [id]: !currentlyOpen };
  }

  function isGroupExpanded(groupId: string | undefined) {
    return Boolean(groupId && groupExpanded.value[groupId]);
  }

  function toggleGroup(groupId: string | undefined) {
    if (!groupId) return;
    groupExpanded.value = {
      ...groupExpanded.value,
      [groupId]: !groupExpanded.value[groupId],
    };
  }

  return {
    nowTick,
    syncTicker,
    stopTicker,
    resetExpanded,
    isActivityExpanded,
    toggleActivity,
    isGroupExpanded,
    toggleGroup,
  };
}
