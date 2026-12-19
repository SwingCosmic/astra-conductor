<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import type { PublicAccount, PublicUsage, PublicUsagePlanDetail } from "../models";
import { findPolyQuotaService } from "../services/polyquota-service-vue";

const props = defineProps<{
  account: PublicAccount;
  /** 上游原始标识直接取快照，开层即见，不等待明细请求。 */
  usage: PublicUsage | null;
  /** 档位标签按钮元素：浮层贴其下方定位。 */
  anchorEl: HTMLButtonElement | null;
}>();
const emit = defineEmits<{ close: [] }>();

// 可选注入：孤立挂载（无宿主）下原始标识仍可展示，明细请求标记失败。
const service = findPolyQuotaService();

/*
 * 每次打开挂载一个新实例；缓存挂在模块级，快照 fetchedAt 变化前
 * 重复打开不重复请求。缓存键带账号与快照时间，跨卡片实例共享安全。
 */
let detailCache: { key: string; detail: PublicUsagePlanDetail | null } | null = null;
const cacheKey = computed(() => `${props.account.id}:${props.usage?.fetchedAt ?? ""}`);

const loaded = ref(false);
const failed = ref(false);
const detail = ref<PublicUsagePlanDetail | null>(null);

const positionStyle = computed<Record<string, string>>(() => {
  const rect = props.anchorEl?.getBoundingClientRect();
  const style: Record<string, string> = {};
  if (rect) {
    style.top = `${Math.min(rect.bottom + 6, window.innerHeight - 200)}px`;
    style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - 320))}px`;
  }
  return style;
});

const rawPlan = computed(() => props.usage?.plan || props.usage?.planLabel || "");

async function load(): Promise<void> {
  failed.value = false;
  if (!service) {
    failed.value = true;
    return;
  }
  try {
    const result = await service.getUsagePlanDetail(props.account.id);
    if (!result.ok) {
      failed.value = true;
      return;
    }
    detail.value = result.value;
    detailCache = { key: cacheKey.value, detail: result.value };
    loaded.value = true;
  } catch {
    failed.value = true;
  }
}

function onMaskClick(): void {
  if (failed.value) void load();
}

function dismiss(): void {
  // 滚动或缩放会让定位失效，直接收起而不是追帧重算。
  emit("close");
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape") dismiss();
}

onMounted(() => {
  document.addEventListener("keydown", onKeydown);
  document.addEventListener("scroll", dismiss, { capture: true });
  document.addEventListener("resize", dismiss);
  const cached = detailCache?.key === cacheKey.value ? detailCache.detail : undefined;
  if (cached !== undefined) {
    detail.value = cached;
    loaded.value = true;
    return;
  }
  void load();
});
onBeforeUnmount(() => {
  document.removeEventListener("keydown", onKeydown);
  document.removeEventListener("scroll", dismiss, { capture: true });
  document.removeEventListener("resize", dismiss);
});
</script>

<template>
  <div class="plan-popover-backdrop" aria-hidden="true" @click="dismiss" />
  <div
    class="plan-popover"
    :style="positionStyle"
    role="dialog"
    aria-label="订阅档位解析明细">
    <!-- 遮罩默认展示，明细就绪后一次性切换到全部内容。 -->
    <div
      v-if="!loaded"
      class="plan-popover-mask"
      :class="{ 'is-failed': failed }"
      @click="onMaskClick">
      <span>{{ failed ? "获取失败，点击重试" : "获取中…" }}</span>
    </div>
    <template v-else-if="detail">
      <dl class="plan-popover-rows">
        <div class="plan-popover-row">
          <dt>原始标识</dt>
          <dd>
            <code>{{ rawPlan || "—" }}</code>
          </dd>
        </div>
        <div v-if="detail.rawPlanLabel" class="plan-popover-row">
          <dt>原始名称</dt>
          <dd>{{ detail.rawPlanLabel }}</dd>
        </div>
        <div class="plan-popover-row">
          <dt>匹配的档位</dt>
          <dd>
            {{ detail.planKey ? (detail.planDisplayName ?? detail.planKey) : "未识别" }}
            <span v-if="detail?.planLegacy">（旧版）</span>
          </dd>
        </div>
        <div class="plan-popover-row">
          <dt>估测用量倍率</dt>
          <dd>{{ detail.multiplier != null ? `${detail.multiplier}x` : "—" }}</dd>
        </div>
      </dl>
      <p class="plan-popover-hint">原始标识仅用于样本核对；倍率来自内置目录。</p>
    </template>
  </div>
</template>
