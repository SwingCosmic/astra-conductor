<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { ActionButton, AppIcon, SegmentedControl } from "@astra-conductor/shared-ui";
import {
  findDefaultBucketIndex,
  initVisibleSeries,
  resetVisibleSeries,
  selectAllSeries,
  toggleSeriesVisibility,
} from "../analytics/chart-state";
import {
  formatFetchedAt,
  formatSummaryDelta,
  formatSummaryScopeLabel,
  formatTimeZoneLabel,
  formatUnitValue,
} from "../analytics/format";
import type { TimePanel } from "../analytics/types";
import type {
  AnalyticsEntry,
  AnalyticsSection,
  AnalyticsSelection,
  AnalyticsTimeAxis,
  ChartType,
  Dimension,
  Panel,
  PublicAccount,
  PublicError,
  UsageAnalyticsResult,
} from "../models";
import { usePolyQuotaService } from "../services/polyquota-service-vue";
import AnalyticsPanelView from "./analytics/AnalyticsPanelView.vue";

const props = defineProps<{
  account: PublicAccount;
  entry: AnalyticsEntry;
  accountLabel: string;
  firstDayOfWeek?: number;
}>();

const emit = defineEmits<{
  close: [];
  reauthorize: [account: PublicAccount];
  "sync-snapshot": [];
}>();

const service = usePolyQuotaService();
const pageRef = ref<HTMLElement | null>(null);

const result = ref<UsageAnalyticsResult | null>(null);
const loading = ref(false);
const error = ref<PublicError | null>(null);
const isSameConditionError = ref(false);
const pendingSelection = ref<AnalyticsSelection | null>(null);
const filterNotice = ref("");

// 本次查看期间的内存态：按 panelId 记忆图型/图例/热力图系列，按 axisId 同步选桶。
const activeTabBySection = reactive<Record<string, string>>({});
const chartChoiceByPanel = reactive<Record<string, ChartType>>({});
const visibleSeriesByPanel = reactive<Record<string, Set<string>>>({});
const trendSeriesByPanel = reactive<Record<string, string>>({});
const selectedBucketByAxis = reactive<Record<string, number | null>>({});
const hoveredBucketByAxis = reactive<Record<string, number | null>>({});
const pinnedBucketByAxis = reactive<Record<string, number | null>>({});

let requestSeq = 0;
let activeController: AbortController | null = null;
let inFlightQueryKey: string | null = null;
let lastCompletedQueryKey: string | null = null;
let disposed = false;

const axisById = computed(() => {
  const map = new Map<string, AnalyticsTimeAxis>();
  for (const axis of result.value?.axes ?? []) map.set(axis.id, axis);
  return map;
});

const viewOptions = computed(() =>
  (result.value?.views ?? []).map(view => ({ value: view.id, label: view.label })),
);

const activeViewId = computed(() => result.value?.selection.viewId);

function matchesActiveView(viewIds?: readonly string[]): boolean {
  if (!viewIds || viewIds.length === 0) return true;
  return activeViewId.value ? viewIds.includes(activeViewId.value) : true;
}

const globalWindows = computed(() =>
  (result.value?.windows ?? []).filter(w => !w.sectionId && matchesActiveView(w.viewIds)),
);

const activeGlobalWindow = computed(() => {
  const winId = result.value?.selection.windowId;
  return globalWindows.value.find(w => w.id === winId) ?? globalWindows.value[0] ?? null;
});

const globalDimensions = computed(() => {
  const allowedDimIds = new Set(activeGlobalWindow.value?.dimensionIds ?? []);
  return (result.value?.dimensions ?? []).filter(
    d => !d.sectionId && matchesActiveView(d.viewIds) && allowedDimIds.has(d.id),
  );
});

function sectionWindows(sectionId: string) {
  return (result.value?.windows ?? []).filter(
    w => w.sectionId === sectionId && matchesActiveView(w.viewIds),
  );
}

function activeSectionWindow(sectionId: string) {
  const list = sectionWindows(sectionId);
  const chosenId = result.value?.selection.sectionWindowIds?.[sectionId];
  return list.find(w => w.id === chosenId) ?? list[0] ?? null;
}

function sectionDimensions(sectionId: string): Dimension[] {
  const win = activeSectionWindow(sectionId);
  const allowedDimIds = new Set(win?.dimensionIds ?? []);
  return (result.value?.dimensions ?? []).filter(
    d =>
      d.sectionId === sectionId &&
      matchesActiveView(d.viewIds) &&
      (allowedDimIds.size === 0 || allowedDimIds.has(d.id)),
  );
}

function selectedDimensionValue(dim: Dimension): string {
  const found = result.value?.selection.filters.find(f => f.dimensionId === dim.id);
  if (found) return found.optionId;
  if (dim.allowAll === false) {
    return dim.defaultOptionId ?? dim.options[0]?.id ?? "";
  }
  return "__all__";
}

const timeZoneLabel = computed(() =>
  result.value ? formatTimeZoneLabel(result.value.timeZone) : null,
);

const fetchedAtLabel = computed(() =>
  result.value ? formatFetchedAt(result.value.fetchedAt, result.value.timeZone) : null,
);

const summaryScopeLabel = computed(() =>
  result.value?.summaryScope ? formatSummaryScopeLabel(result.value.summaryScope) : null,
);

function activePanelForTabSection(section: AnalyticsSection): Panel | null {
  if (section.panels.length === 0) return null;
  const chosen = activeTabBySection[section.id];
  return section.panels.find(p => p.id === chosen) ?? section.panels[0]!;
}

function syncDerivedStateFromResult(data: UsageAnalyticsResult): void {
  const axisMap = new Map(data.axes.map(axis => [axis.id, axis]));
  const initializedAxes = new Set<string>();

  for (const section of data.sections) {
    if (
      section.panels.length > 0 &&
      !section.panels.some(p => p.id === activeTabBySection[section.id])
    ) {
      activeTabBySection[section.id] = section.panels[0]!.id;
    }

    for (const panel of section.panels) {
      if (panel.kind === "time-breakdown" || panel.kind === "time-trend") {
        visibleSeriesByPanel[panel.id] = initVisibleSeries(
          panel,
          visibleSeriesByPanel[panel.id],
        );
        if (
          panel.kind === "time-trend" &&
          panel.series.length > 0 &&
          !panel.series.some(s => s.id === trendSeriesByPanel[panel.id])
        ) {
          trendSeriesByPanel[panel.id] = panel.series[0]!.id;
        }
        const axis = axisMap.get(panel.axisId);
        if (axis && !initializedAxes.has(axis.id)) {
          initializedAxes.add(axis.id);
          selectedBucketByAxis[axis.id] = findDefaultBucketIndex(
            panel,
            axis,
            visibleSeriesByPanel[panel.id],
          );
          hoveredBucketByAxis[axis.id] = null;
          pinnedBucketByAxis[axis.id] = null;
        }
      }
    }
  }
}

function abortInFlight(): void {
  activeController?.abort();
  activeController = null;
  inFlightQueryKey = null;
}

function clearData(): void {
  result.value = null;
  lastCompletedQueryKey = null;
  for (const key of Object.keys(hoveredBucketByAxis)) delete hoveredBucketByAxis[key];
  for (const key of Object.keys(pinnedBucketByAxis)) delete pinnedBucketByAxis[key];
  for (const key of Object.keys(selectedBucketByAxis)) delete selectedBucketByAxis[key];
}

function sameSelection(
  a: AnalyticsSelection | null,
  b: AnalyticsSelection | null,
): boolean {
  if (!a || !b) return a === b;
  return JSON.stringify(a) === JSON.stringify(b);
}

function makeQueryKey(
  accountId: string,
  binding: string,
  selection: AnalyticsSelection | null,
): string {
  return `${accountId}\0${binding}\0${JSON.stringify(selection)}`;
}

const CLEAR_AND_SYNC_CODES = new Set([
  "permission",
  "access-denied",
  "stale-context",
  "stale-binding",
  "service-unavailable",
]);

const RETRY_REFRESH_CODES = new Set(["validation", "capability-unavailable"]);

async function runQuery(
  selection: AnalyticsSelection | null,
  options: { force?: boolean } = {},
): Promise<void> {
  if (disposed) return;
  if (props.entry.availability.state === "disabled") {
    abortInFlight();
    clearData();
    error.value = {
      code: "validation",
      message: props.entry.availability.reason,
      retryable: false,
    };
    return;
  }

  const queryKey = makeQueryKey(props.account.id, props.entry.binding, selection);
  if (
    !options.force &&
    (queryKey === inFlightQueryKey ||
      (queryKey === lastCompletedQueryKey && result.value !== null && !error.value))
  ) {
    return;
  }

  abortInFlight();
  const seq = ++requestSeq;
  const controller = new AbortController();
  activeController = controller;
  inFlightQueryKey = queryKey;

  const isSameConditionRetry =
    result.value !== null &&
    selection !== null &&
    sameSelection(result.value.selection, selection);

  pendingSelection.value = selection;
  loading.value = true;
  error.value = null;
  isSameConditionError.value = false;

  try {
    const response = await service.queryUsageAnalytics(
      {
        accountId: props.account.id,
        binding: props.entry.binding,
        selection,
      },
      controller.signal,
    );

    if (disposed || seq !== requestSeq || controller.signal.aborted) return;

    if (response.ok) {
      result.value = response.value;
      error.value = null;
      isSameConditionError.value = false;
      lastCompletedQueryKey = queryKey;
      syncDerivedStateFromResult(response.value);
      return;
    }

    const err = response.error;
    error.value = err;

    if (err.code === "authentication") {
      clearData();
      return;
    }
    if (CLEAR_AND_SYNC_CODES.has(err.code) || RETRY_REFRESH_CODES.has(err.code)) {
      clearData();
      emit("sync-snapshot");
      return;
    }
    if (isSameConditionRetry && result.value !== null) {
      isSameConditionError.value = true;
    } else {
      clearData();
    }
  } catch (caught) {
    if (disposed || seq !== requestSeq || controller.signal.aborted) return;
    error.value = {
      code: "network",
      message: caught instanceof Error ? caught.message : "加载用量详情失败",
      retryable: true,
    };
    if (isSameConditionRetry && result.value !== null) {
      isSameConditionError.value = true;
    } else {
      clearData();
    }
  } finally {
    if (!disposed && seq === requestSeq) {
      loading.value = false;
      if (activeController === controller) {
        activeController = null;
        inFlightQueryKey = null;
      }
    }
  }
}

function buildNextSelection(patch: {
  viewId?: string;
  windowId?: string;
  sectionWindowId?: { sectionId: string; windowId: string };
  filter?: { dimensionId: string; optionId: string | null };
}): AnalyticsSelection {
  const current = result.value?.selection ?? {
    windowId: globalWindows.value[0]?.id ?? "",
    filters: [],
  };
  const nextViewId = patch.viewId ?? current.viewId;
  const nextWindowId = patch.windowId ?? current.windowId;
  const nextSectionWindowIds = { ...(current.sectionWindowIds ?? {}) };
  if (patch.sectionWindowId) {
    nextSectionWindowIds[patch.sectionWindowId.sectionId] =
      patch.sectionWindowId.windowId;
  }

  let nextFilters = [...current.filters];
  if (patch.filter) {
    nextFilters = nextFilters.filter(f => f.dimensionId !== patch.filter!.dimensionId);
    if (patch.filter.optionId !== null) {
      nextFilters.push({
        dimensionId: patch.filter.dimensionId,
        optionId: patch.filter.optionId,
      });
    }
  }

  // 切换视角或窗口时保留仍有效的筛选值，自动移除失效条件并给出轻量提示
  const removedLabels: string[] = [];
  if ((patch.viewId || patch.windowId || patch.sectionWindowId) && result.value) {
    const winList = result.value.windows.filter(
      w => !w.viewIds?.length || (nextViewId ? w.viewIds.includes(nextViewId) : true),
    );
    const activeGlobal = winList.find(w => !w.sectionId && w.id === nextWindowId);
    const validDimIds = new Set<string>(activeGlobal?.dimensionIds ?? []);
    for (const [secId, secWinId] of Object.entries(nextSectionWindowIds)) {
      const sw = winList.find(w => w.sectionId === secId && w.id === secWinId);
      if (!sw) {
        delete nextSectionWindowIds[secId];
      } else {
        for (const dId of sw.dimensionIds) validDimIds.add(dId);
      }
    }
    const kept: AnalyticsSelection["filters"] = [];
    for (const f of nextFilters) {
      const dim = result.value.dimensions.find(d => d.id === f.dimensionId);
      const viewOk =
        !dim?.viewIds?.length || (nextViewId ? dim.viewIds.includes(nextViewId) : true);
      const dimOk =
        Boolean(dim) &&
        viewOk &&
        validDimIds.has(f.dimensionId) &&
        dim!.options.some(o => o.id === f.optionId);
      if (dimOk) {
        kept.push(f);
      } else if (dim) {
        removedLabels.push(dim.label);
      }
    }
    nextFilters = kept;
  }

  filterNotice.value =
    removedLabels.length > 0
      ? `已自动移除在当前条件下不适用的筛选：${removedLabels.join("、")}`
      : "";

  return {
    ...(nextViewId ? { viewId: nextViewId } : {}),
    windowId: nextWindowId,
    ...(Object.keys(nextSectionWindowIds).length > 0
      ? { sectionWindowIds: nextSectionWindowIds }
      : {}),
    filters: nextFilters,
  };
}

function handleViewChange(viewId: string): void {
  if (viewId === activeViewId.value) return;
  void runQuery(buildNextSelection({ viewId }));
}

function handleGlobalWindowChange(windowId: string): void {
  if (windowId === result.value?.selection.windowId) return;
  void runQuery(buildNextSelection({ windowId }));
}

function handleSectionWindowChange(sectionId: string, windowId: string): void {
  void runQuery(buildNextSelection({ sectionWindowId: { sectionId, windowId } }));
}

function handleDimensionChange(dim: Dimension, value: string): void {
  const optionId = value === "__all__" ? null : value;
  void runQuery(buildNextSelection({ filter: { dimensionId: dim.id, optionId } }));
}

function handleRetry(): void {
  void runQuery(pendingSelection.value ?? result.value?.selection ?? null, {
    force: true,
  });
}

function handleChangeChart(panelId: string, chart: ChartType): void {
  chartChoiceByPanel[panelId] = chart;
}

function handleToggleSeries(panel: TimePanel, seriesId: string): void {
  const current = visibleSeriesByPanel[panel.id] ?? initVisibleSeries(panel);
  visibleSeriesByPanel[panel.id] = toggleSeriesVisibility(
    current,
    seriesId,
    panel.series.map(s => s.id),
  );
}

function handleResetSeries(panel: TimePanel): void {
  visibleSeriesByPanel[panel.id] = resetVisibleSeries(panel);
}

function handleSelectAllSeries(panel: TimePanel): void {
  visibleSeriesByPanel[panel.id] = selectAllSeries(panel);
}

function handleHoverBucket(axisId: string, index: number | null): void {
  hoveredBucketByAxis[axisId] = index;
}

function handleSelectBucket(axisId: string, index: number): void {
  selectedBucketByAxis[axisId] = index;
  pinnedBucketByAxis[axisId] = pinnedBucketByAxis[axisId] === index ? null : index;
}

function handleUnpinBucket(axisId: string): void {
  pinnedBucketByAxis[axisId] = null;
}

function hasAnyPinnedBucket(): boolean {
  return Object.values(pinnedBucketByAxis).some(v => v !== null);
}

function unpinAllBuckets(): void {
  for (const key of Object.keys(pinnedBucketByAxis)) {
    pinnedBucketByAxis[key] = null;
  }
}

function requestClose(): void {
  abortInFlight();
  clearData();
  emit("close");
}

function handleGlobalKeydown(event: KeyboardEvent): void {
  if (event.key !== "Escape") return;
  event.preventDefault();
  if (hasAnyPinnedBucket()) {
    unpinAllBuckets();
  } else {
    requestClose();
  }
}

/**
 * 监听标量源数组（而非返回新数组的单一 getter）：
 * 当快照刷新携带新 `entry` 对象但 `account.id` 与 `entry.binding` 不变时绝不触发重查或清空已加载图表。
 */
watch(
  [
    () => props.account.id,
    () => props.entry.binding,
    () => props.entry.availability.state,
  ],
  ([accountId, binding, availabilityState], [prevAccountId, prevBinding, prevState]) => {
    if (availabilityState === "disabled") {
      abortInFlight();
      clearData();
      error.value = {
        code: "validation",
        message:
          props.entry.availability.state === "disabled"
            ? props.entry.availability.reason
            : "当前不可用",
        retryable: false,
      };
      return;
    }
    if (
      accountId === prevAccountId &&
      binding === prevBinding &&
      prevState === "enabled"
    ) {
      return;
    }
    clearData();
    void runQuery(null);
  },
);

onMounted(() => {
  if (typeof window !== "undefined") {
    window.addEventListener("keydown", handleGlobalKeydown);
  }
  pageRef.value?.focus({ preventScroll: true });
  void runQuery(null);
});

onBeforeUnmount(() => {
  disposed = true;
  if (typeof window !== "undefined") {
    window.removeEventListener("keydown", handleGlobalKeydown);
  }
  abortInFlight();
  clearData();
});
</script>

<template>
  <section
    ref="pageRef"
    tabindex="-1"
    class="content-page content-page--wide analytics-page"
    :aria-label="`${accountLabel} 用量详情`">
    <header class="analytics-header">
      <div class="analytics-header-left">
        <button
          type="button"
          class="analytics-back-btn"
          data-action="close-analytics"
          aria-label="返回用量概览"
          @click="requestClose">
          <span class="analytics-back-arrow" aria-hidden="true">←</span>
          <span>返回</span>
        </button>
        <div class="analytics-header-identity">
          <h1>{{ accountLabel }} · 用量详情</h1>
          <p class="analytics-header-meta">
            <span v-if="timeZoneLabel">统计时区：{{ timeZoneLabel }}</span>
            <span v-if="fetchedAtLabel">获取时间：{{ fetchedAtLabel }}</span>
          </p>
        </div>
      </div>

      <div class="analytics-header-actions">
        <span
          v-if="loading && result"
          class="analytics-loading-pill"
          data-role="analytics-loading-pill"
          role="status"
          aria-live="polite">
          <AppIcon name="loader" :size="13" />
          <span>更新中…</span>
        </span>
        <SegmentedControl
          v-if="viewOptions.length > 1 && activeViewId"
          :model-value="activeViewId"
          :options="viewOptions"
          aria-label="统计视角切换"
          @update:model-value="handleViewChange" />
      </div>
    </header>

    <div class="analytics-body" :class="{ 'is-refreshing': loading && Boolean(result) }">
      <!-- 鉴权失效恢复态（第 4.3 & 6.2 节） -->
      <div
        v-if="error && error.code === 'authentication'"
        class="analytics-state-box"
        role="alert">
        <strong>管理登录已过期或鉴权失效</strong>
        <p>{{ error.message }}</p>
        <div class="analytics-state-actions">
          <ActionButton
            variant="accent"
            data-action="analytics-reauthorize"
            @click="$emit('reauthorize', account)">
            重新授权
          </ActionButton>
          <ActionButton variant="outline" @click="requestClose">返回</ActionButton>
        </div>
      </div>

      <!-- 同条件刷新失败但保留旧数据时顶部提示 -->
      <div
        v-if="error && isSameConditionError && result"
        class="analytics-stale-banner"
        role="alert">
        <span>
          刷新失败：{{ error.message }}（以下仍为 {{ fetchedAtLabel }} 获取的同条件数据）
        </span>
        <ActionButton
          v-if="error.retryable"
          variant="outline"
          size="sm"
          @click="handleRetry">
          重试
        </ActionButton>
      </div>

      <!-- 无旧数据时的错误态 -->
      <div
        v-else-if="error && error.code !== 'authentication' && !result"
        class="analytics-state-box"
        role="alert">
        <strong>无法加载用量详情</strong>
        <p>{{ error.message }}</p>
        <div class="analytics-state-actions">
          <ActionButton
            v-if="error.retryable"
            variant="accent"
            data-action="analytics-retry"
            @click="handleRetry">
            重试
          </ActionButton>
          <ActionButton variant="outline" @click="requestClose">返回</ActionButton>
        </div>
      </div>

      <!-- 首次加载态 -->
      <div
        v-if="loading && !result"
        class="analytics-state-box"
        data-role="analytics-initial-loading"
        role="status"
        aria-live="polite">
        <strong>正在加载用量详情…</strong>
        <p>按需查询历史统计数据，随时可点击左上角返回。</p>
      </div>

      <template v-if="result">
        <!-- 顶层累计 KPI 摘要条（明确标注统计口径） -->
        <section
          v-if="result.summaries && result.summaries.length > 0"
          class="analytics-kpi-block"
          aria-label="累计统计汇总">
          <div class="analytics-kpi-header">
            <span v-if="summaryScopeLabel" class="analytics-scope-badge">
              {{ summaryScopeLabel }}
            </span>
            <span>不随下方局部时间筛选变动</span>
          </div>
          <div class="analytics-kpi-grid">
            <div
              v-for="metric in result.summaries"
              :key="metric.id"
              class="analytics-kpi-card">
              <span class="analytics-kpi-label">{{ metric.label }}</span>
              <strong class="analytics-kpi-value tabular-nums">
                {{ formatUnitValue(metric.value, metric.unit) }}
              </strong>
              <span v-if="metric.secondaryText" class="analytics-kpi-sub">
                {{ metric.secondaryText }}
              </span>
              <span
                v-if="metric.delta"
                class="analytics-kpi-delta tabular-nums"
                :class="`tone-${formatSummaryDelta(metric.delta).tone}`">
                {{ formatSummaryDelta(metric.delta).text }}
              </span>
            </div>
          </div>
        </section>

        <!-- 全局筛选栏（未绑定 sectionId 的窗口与维度） -->
        <div
          v-if="globalWindows.length > 1 || globalDimensions.length > 0"
          class="analytics-filter-bar"
          role="region"
          aria-label="全局筛选条件">
          <label v-if="globalWindows.length > 1" class="analytics-filter-group">
            <span>时间范围</span>
            <select
              data-filter="global-window"
              :value="result.selection.windowId"
              :disabled="loading"
              @change="
                handleGlobalWindowChange(($event.target as HTMLSelectElement).value)
              ">
              <option v-for="w in globalWindows" :key="w.id" :value="w.id">
                {{ w.label }}
              </option>
            </select>
          </label>

          <label
            v-for="dim in globalDimensions"
            :key="dim.id"
            class="analytics-filter-group">
            <span>{{ dim.label }}</span>
            <select
              :data-filter="`dim-${dim.id}`"
              :value="selectedDimensionValue(dim)"
              :disabled="loading"
              @change="
                handleDimensionChange(dim, ($event.target as HTMLSelectElement).value)
              ">
              <option v-if="dim.allowAll !== false" value="__all__">全部</option>
              <option v-for="opt in dim.options" :key="opt.id" :value="opt.id">
                {{ opt.label }}
              </option>
            </select>
          </label>
        </div>

        <p v-if="filterNotice" class="analytics-notice" role="status">
          {{ filterNotice }}
        </p>

        <!-- 内容分区（tabs / stack / grid） -->
        <section
          v-for="section in result.sections"
          :key="section.id"
          class="analytics-section"
          :data-section-id="section.id">
          <header
            v-if="
              section.title ||
              sectionWindows(section.id).length > 1 ||
              sectionDimensions(section.id).length > 0 ||
              (section.layout === 'tabs' && section.panels.length > 1)
            "
            class="analytics-section-head">
            <div class="analytics-section-controls">
              <h3 v-if="section.title">{{ section.title }}</h3>
              <div
                v-if="section.layout === 'tabs' && section.panels.length > 1"
                class="analytics-tab-bar"
                role="tablist"
                :aria-label="section.title ?? '面板切换'">
                <button
                  v-for="panel in section.panels"
                  :key="panel.id"
                  type="button"
                  role="tab"
                  class="analytics-tab-btn"
                  :data-tab-panel="panel.id"
                  :aria-selected="activePanelForTabSection(section)?.id === panel.id"
                  :class="{
                    'is-active': activePanelForTabSection(section)?.id === panel.id,
                  }"
                  @click="activeTabBySection[section.id] = panel.id">
                  {{ panel.label }}
                </button>
              </div>
            </div>

            <div class="analytics-section-controls">
              <label
                v-if="sectionWindows(section.id).length > 1"
                class="analytics-filter-group">
                <span>范围</span>
                <select
                  :data-section-window="section.id"
                  :value="activeSectionWindow(section.id)?.id"
                  :disabled="loading"
                  @change="
                    handleSectionWindowChange(
                      section.id,
                      ($event.target as HTMLSelectElement).value,
                    )
                  ">
                  <option
                    v-for="w in sectionWindows(section.id)"
                    :key="w.id"
                    :value="w.id">
                    {{ w.label }}
                  </option>
                </select>
              </label>

              <label
                v-for="dim in sectionDimensions(section.id)"
                :key="dim.id"
                class="analytics-filter-group">
                <span>{{ dim.label }}</span>
                <select
                  :data-filter="`dim-${dim.id}`"
                  :value="selectedDimensionValue(dim)"
                  :disabled="loading"
                  @change="
                    handleDimensionChange(dim, ($event.target as HTMLSelectElement).value)
                  ">
                  <option v-if="dim.allowAll !== false" value="__all__">全部</option>
                  <option v-for="opt in dim.options" :key="opt.id" :value="opt.id">
                    {{ opt.label }}
                  </option>
                </select>
              </label>
            </div>
          </header>

          <!-- 分区级区间摘要条（支持 delta 涨跌色） -->
          <div
            v-if="section.summaries && section.summaries.length > 0"
            class="analytics-kpi-grid">
            <div
              v-for="metric in section.summaries"
              :key="metric.id"
              class="analytics-kpi-card">
              <span class="analytics-kpi-label">{{ metric.label }}</span>
              <strong class="analytics-kpi-value tabular-nums">
                {{ formatUnitValue(metric.value, metric.unit) }}
              </strong>
              <span v-if="metric.secondaryText" class="analytics-kpi-sub">
                {{ metric.secondaryText }}
              </span>
              <span
                v-if="metric.delta"
                class="analytics-kpi-delta tabular-nums"
                :class="`tone-${formatSummaryDelta(metric.delta).tone}`">
                {{ formatSummaryDelta(metric.delta).text }}
              </span>
            </div>
          </div>

          <!-- 面板渲染区：tabs 仅渲染当前激活页签，stack / grid 渲染全部面板 -->
          <div class="analytics-section-panels" :class="`layout-${section.layout}`">
            <template v-if="section.layout === 'tabs'">
              <AnalyticsPanelView
                v-if="activePanelForTabSection(section)"
                :key="activePanelForTabSection(section)!.id"
                :panel="activePanelForTabSection(section)!"
                :axis="
                  activePanelForTabSection(section)!.kind === 'time-breakdown' ||
                  activePanelForTabSection(section)!.kind === 'time-trend'
                    ? (axisById.get(
                        (activePanelForTabSection(section) as TimePanel).axisId,
                      ) ?? null)
                    : null
                "
                :time-zone="result.timeZone"
                :remembered-chart="
                  chartChoiceByPanel[activePanelForTabSection(section)!.id]
                "
                :visible-series-ids="
                  visibleSeriesByPanel[activePanelForTabSection(section)!.id]
                "
                :selected-bucket-index="
                  activePanelForTabSection(section)!.kind === 'time-breakdown' ||
                  activePanelForTabSection(section)!.kind === 'time-trend'
                    ? selectedBucketByAxis[
                        (activePanelForTabSection(section) as TimePanel).axisId
                      ]
                    : null
                "
                :hovered-bucket-index="
                  activePanelForTabSection(section)!.kind === 'time-breakdown' ||
                  activePanelForTabSection(section)!.kind === 'time-trend'
                    ? hoveredBucketByAxis[
                        (activePanelForTabSection(section) as TimePanel).axisId
                      ]
                    : null
                "
                :pinned-bucket-index="
                  activePanelForTabSection(section)!.kind === 'time-breakdown' ||
                  activePanelForTabSection(section)!.kind === 'time-trend'
                    ? pinnedBucketByAxis[
                        (activePanelForTabSection(section) as TimePanel).axisId
                      ]
                    : null
                "
                :trend-series-id="
                  trendSeriesByPanel[activePanelForTabSection(section)!.id]
                "
                :first-day-of-week="firstDayOfWeek"
                @change-chart="
                  handleChangeChart(activePanelForTabSection(section)!.id, $event)
                "
                @toggle-series="
                  handleToggleSeries(
                    activePanelForTabSection(section) as TimePanel,
                    $event,
                  )
                "
                @reset-series="
                  handleResetSeries(activePanelForTabSection(section) as TimePanel)
                "
                @select-all-series="
                  handleSelectAllSeries(activePanelForTabSection(section) as TimePanel)
                "
                @hover-bucket="
                  handleHoverBucket(
                    (activePanelForTabSection(section) as TimePanel).axisId,
                    $event,
                  )
                "
                @select-bucket="
                  handleSelectBucket(
                    (activePanelForTabSection(section) as TimePanel).axisId,
                    $event,
                  )
                "
                @unpin-bucket="
                  handleUnpinBucket(
                    (activePanelForTabSection(section) as TimePanel).axisId,
                  )
                "
                @update:trend-series-id="
                  trendSeriesByPanel[activePanelForTabSection(section)!.id] = $event
                " />
            </template>
            <template v-else>
              <AnalyticsPanelView
                v-for="panel in section.panels"
                :key="panel.id"
                :panel="panel"
                :axis="
                  panel.kind === 'time-breakdown' || panel.kind === 'time-trend'
                    ? (axisById.get(panel.axisId) ?? null)
                    : null
                "
                :time-zone="result.timeZone"
                :remembered-chart="chartChoiceByPanel[panel.id]"
                :visible-series-ids="visibleSeriesByPanel[panel.id]"
                :selected-bucket-index="
                  panel.kind === 'time-breakdown' || panel.kind === 'time-trend'
                    ? selectedBucketByAxis[panel.axisId]
                    : null
                "
                :hovered-bucket-index="
                  panel.kind === 'time-breakdown' || panel.kind === 'time-trend'
                    ? hoveredBucketByAxis[panel.axisId]
                    : null
                "
                :pinned-bucket-index="
                  panel.kind === 'time-breakdown' || panel.kind === 'time-trend'
                    ? pinnedBucketByAxis[panel.axisId]
                    : null
                "
                :trend-series-id="trendSeriesByPanel[panel.id]"
                :first-day-of-week="firstDayOfWeek"
                @change-chart="handleChangeChart(panel.id, $event)"
                @toggle-series="handleToggleSeries(panel as TimePanel, $event)"
                @reset-series="handleResetSeries(panel as TimePanel)"
                @select-all-series="handleSelectAllSeries(panel as TimePanel)"
                @hover-bucket="handleHoverBucket((panel as TimePanel).axisId, $event)"
                @select-bucket="handleSelectBucket((panel as TimePanel).axisId, $event)"
                @unpin-bucket="handleUnpinBucket((panel as TimePanel).axisId)"
                @update:trend-series-id="trendSeriesByPanel[panel.id] = $event" />
            </template>
          </div>
        </section>
      </template>
    </div>
  </section>
</template>
