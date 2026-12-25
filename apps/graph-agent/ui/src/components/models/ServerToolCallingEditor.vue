<script setup lang="ts">
import { computed, ref } from "vue";
import {
  AppIcon,
  ConfigField,
  FormDialog,
  RichSelect,
  type RichSelectOption,
} from "@astra-conductor/shared-ui";
import {
  graphAgentStandardToolNames,
  isNativeChatProtocol,
  type EndpointProtocol,
  type NativeChatProtocol,
  type ResolvedServerToolEntry,
  type ServerToolCallingInput,
  type ServerToolCallingView,
  type ServerToolConfigInput,
  type ServerToolPresetCandidate,
} from "@astra-conductor/contract/graph-agent";
import { endpointLabel } from "./catalog-labels";

const props = defineProps<{
  view?: ServerToolCallingView;
  draft?: ServerToolCallingInput | null;
  editTarget: "shared" | EndpointProtocol;
  availableProtocols: readonly NativeChatProtocol[];
  disabled: boolean;
  source: string;
  tone: "local" | "preset" | "neutral";
  dirty: boolean;
  resettable: boolean;
}>();

const emit = defineEmits<{
  "update:draft": [value: ServerToolCallingInput];
  reset: [];
}>();

const baseStandardToolOptions: readonly RichSelectOption[] = [
  { value: "", label: "不映射（仅按原名匹配）" },
  ...graphAgentStandardToolNames.map(name => ({
    value: name,
    label: name,
  })),
];

function standardToolOptions(current?: string): RichSelectOption[] {
  const trimmed = current?.trim();
  if (trimmed && !baseStandardToolOptions.some(option => option.value === trimmed)) {
    return [
      baseStandardToolOptions[0]!,
      { value: trimmed, label: trimmed, tag: "自定义", tagTone: "neutral" },
      ...baseStandardToolOptions.slice(1),
    ];
  }
  return [...baseStandardToolOptions];
}

function setStandardName(index: number, value: string) {
  const trimmed = value.trim();
  if (!trimmed) {
    clearStandardName(index);
  } else {
    updateRow(index, { standardName: trimmed });
  }
}

const supportedProtocols = computed<NativeChatProtocol[]>(() => {
  const fromView = props.view?.availableProtocols;
  if (fromView && fromView.length > 0) return [...fromView];
  return [...props.availableProtocols];
});

const effectiveEnabled = computed<boolean>(() => {
  if (props.draft && props.draft !== null) return props.draft.enabled;
  return props.view?.enabled ?? false;
});

const effectiveTools = computed<ServerToolConfigInput[]>(() => {
  if (props.draft && props.draft !== null) return props.draft.tools;
  return (props.view?.tools ?? []).map(item => ({
    name: item.name,
    ...(item.description !== undefined
      ? { description: item.description }
      : item.label !== undefined
        ? { description: item.label }
        : {}),
    ...(item.standardName !== undefined ? { standardName: item.standardName } : {}),
    protocols: [...item.protocols],
  }));
});

const verifiedPresets = computed<ServerToolPresetCandidate[]>(() =>
  (props.view?.presets ?? []).filter(item => item.verificationStatus === "verified"),
);

const pendingPresets = computed<ServerToolPresetCandidate[]>(() =>
  (props.view?.presets ?? []).filter(
    item => item.verificationStatus === "pending-verification",
  ),
);

const verifiedByName = computed(
  () => new Map(verifiedPresets.value.map(item => [item.name, item])),
);

const resolvedByName = computed(
  () =>
    new Map<string, ResolvedServerToolEntry>(
      (props.view?.tools ?? []).map(item => [item.name, item]),
    ),
);

const existingToolNames = computed(
  () => new Set(effectiveTools.value.map(item => item.name.trim()).filter(Boolean)),
);

const hasManualRows = computed(() =>
  effectiveTools.value.some(row => rowSourceKind(row) === "manual"),
);

function cloneTools(list: readonly ServerToolConfigInput[]): ServerToolConfigInput[] {
  return list.map(item => ({
    name: item.name,
    ...(item.description !== undefined ? { description: item.description } : {}),
    ...(item.standardName !== undefined ? { standardName: item.standardName } : {}),
    protocols: [...item.protocols],
  }));
}

function toggleEnabled(event: Event) {
  const checked = (event.target as HTMLInputElement).checked;
  emit("update:draft", {
    enabled: checked,
    tools: cloneTools(effectiveTools.value),
  });
}

function defaultNewProtocols(): NativeChatProtocol[] {
  if (
    props.editTarget !== "shared" &&
    isNativeChatProtocol(props.editTarget) &&
    (!supportedProtocols.value.length ||
      supportedProtocols.value.includes(props.editTarget))
  ) {
    return [props.editTarget];
  }
  if (supportedProtocols.value.length) {
    return [supportedProtocols.value[0]!];
  }
  return ["openai-responses"];
}

function addManualRow() {
  emit("update:draft", {
    enabled: true,
    tools: [
      ...cloneTools(effectiveTools.value),
      {
        name: "",
        protocols: defaultNewProtocols(),
      },
    ],
  });
}

function updateRow(index: number, patch: Partial<ServerToolConfigInput>) {
  const next = cloneTools(effectiveTools.value);
  const current = next[index];
  if (!current) return;
  const updated: ServerToolConfigInput = {
    name: patch.name !== undefined ? patch.name : current.name,
    protocols: patch.protocols !== undefined ? [...patch.protocols] : current.protocols,
  };
  const nextDesc = "description" in patch ? patch.description : current.description;
  if (nextDesc !== undefined) {
    updated.description = nextDesc;
  }
  const nextStd = "standardName" in patch ? patch.standardName : current.standardName;
  if (nextStd !== undefined) {
    updated.standardName = nextStd;
  }
  next[index] = updated;
  emit("update:draft", {
    enabled: effectiveEnabled.value,
    tools: next,
  });
}

function clearStandardName(index: number) {
  const next = cloneTools(effectiveTools.value);
  const current = next[index];
  if (!current) return;
  delete current.standardName;
  emit("update:draft", {
    enabled: effectiveEnabled.value,
    tools: next,
  });
}

function removeRow(index: number) {
  const next = cloneTools(effectiveTools.value);
  next.splice(index, 1);
  if (protocolRowIndex.value === index) {
    protocolRowIndex.value = null;
  }
  emit("update:draft", {
    enabled: effectiveEnabled.value,
    tools: next,
  });
}

function rowSourceKind(row: ServerToolConfigInput): "preset" | "manual" {
  const name = row.name.trim();
  if (verifiedByName.value.has(name)) return "preset";
  return resolvedByName.value.get(name)?.source ?? "manual";
}

function rowPreset(row: ServerToolConfigInput): ServerToolPresetCandidate | undefined {
  return verifiedByName.value.get(row.name.trim());
}

function rowProtocolSummary(row: ServerToolConfigInput): string {
  if (!row.protocols.length) return "未选择适用协议";
  return row.protocols.map(p => endpointLabel(p)).join("、");
}

function rowExclusionNote(row: ServerToolConfigInput): string | null {
  if (
    props.editTarget !== "shared" &&
    isNativeChatProtocol(props.editTarget) &&
    !row.protocols.includes(props.editTarget)
  ) {
    const labels = row.protocols.map(p => endpointLabel(p)).join("、");
    return labels ? `不适用于当前协议（仅适用于 ${labels}）` : "未选择适用协议";
  }
  const resolved = resolvedByName.value.get(row.name.trim());
  if (
    resolved &&
    !resolved.matched &&
    resolved.exclusionReason &&
    resolved.exclusionCode !== "disabled"
  ) {
    return resolved.exclusionReason;
  }
  return null;
}

// ── 适用协议明细选择弹框 ─────────────────────────────────────────────────────
const protocolRowIndex = ref<number | null>(null);
const protocolDraft = ref<NativeChatProtocol[]>([]);

const protocolRow = computed(() =>
  protocolRowIndex.value !== null
    ? (effectiveTools.value[protocolRowIndex.value] ?? null)
    : null,
);

const protocolDialogOptions = computed(() => {
  const row = protocolRow.value;
  if (!row) return [];
  const preset = rowPreset(row);
  const offeringSet = new Set(supportedProtocols.value);
  const ordered: NativeChatProtocol[] = [...supportedProtocols.value];
  for (const p of row.protocols) {
    if (!ordered.includes(p)) ordered.push(p);
  }
  return ordered.map(protocol => {
    const unsupportedByOffering = offeringSet.size > 0 && !offeringSet.has(protocol);
    const disallowedByPreset = Boolean(preset && !preset.protocols.includes(protocol));
    return {
      protocol,
      label: endpointLabel(protocol),
      disabled:
        props.disabled ||
        disallowedByPreset ||
        (unsupportedByOffering && !protocolDraft.value.includes(protocol)),
      note: disallowedByPreset
        ? "该预置工具不支持此协议"
        : unsupportedByOffering
          ? "当前接入点不支持此协议"
          : "",
    };
  });
});

function openProtocolPicker(index: number) {
  const row = effectiveTools.value[index];
  if (!row) return;
  protocolRowIndex.value = index;
  protocolDraft.value = [...row.protocols];
}

function toggleDialogProtocol(protocol: NativeChatProtocol) {
  if (protocolDraft.value.includes(protocol)) {
    protocolDraft.value = protocolDraft.value.filter(item => item !== protocol);
  } else {
    protocolDraft.value = [...protocolDraft.value, protocol];
  }
}

function confirmProtocolSelection() {
  if (protocolRowIndex.value !== null) {
    updateRow(protocolRowIndex.value, { protocols: [...protocolDraft.value] });
  }
  protocolRowIndex.value = null;
}

// ── 供应商预置选择弹框 ───────────────────────────────────────────────────────
const pickerOpen = ref(false);
const pickerSearch = ref("");
const pickerSelected = ref<string[]>([]);

function matchesSearch(item: ServerToolPresetCandidate, query: string): boolean {
  if (!query) return true;
  return (
    item.label.toLowerCase().includes(query) ||
    item.name.toLowerCase().includes(query) ||
    (item.standardName?.toLowerCase().includes(query) ?? false)
  );
}

const filteredVerifiedPresets = computed(() => {
  const q = pickerSearch.value.trim().toLowerCase();
  return verifiedPresets.value.filter(item => matchesSearch(item, q));
});

const filteredPendingPresets = computed(() => {
  const q = pickerSearch.value.trim().toLowerCase();
  return pendingPresets.value.filter(item => matchesSearch(item, q));
});

function openPresetPicker() {
  pickerSearch.value = "";
  pickerSelected.value = [];
  pickerOpen.value = true;
}

function togglePresetChoice(name: string) {
  if (existingToolNames.value.has(name)) return;
  if (pickerSelected.value.includes(name)) {
    pickerSelected.value = pickerSelected.value.filter(item => item !== name);
  } else {
    pickerSelected.value = [...pickerSelected.value, name];
  }
}

function confirmPresetSelection() {
  const chosen = verifiedPresets.value.filter(
    item =>
      pickerSelected.value.includes(item.name) && !existingToolNames.value.has(item.name),
  );
  if (chosen.length) {
    emit("update:draft", {
      enabled: true,
      tools: [
        ...cloneTools(effectiveTools.value),
        ...chosen.map(item => ({
          name: item.name,
          description: item.label,
          ...(item.standardName !== undefined ? { standardName: item.standardName } : {}),
          protocols: [...item.protocols],
        })),
      ],
    });
  }
  pickerOpen.value = false;
  pickerSelected.value = [];
}
</script>

<template>
  <div data-field="serverToolCalling" class="editor-wide server-tool-field">
    <ConfigField
      label="服务端工具调用"
      group
      hide-unknown
      :source="source"
      :tone="tone"
      :dirty="dirty"
      :disabled="disabled"
      :resettable="resettable"
      @reset="emit('reset')">
      <div class="server-tool-editor">
        <label class="server-tool-switch">
          <input
            type="checkbox"
            role="switch"
            aria-label="启用服务端工具调用"
            :checked="effectiveEnabled"
            :disabled="disabled"
            @change="toggleEnabled" />
          <span>{{ effectiveEnabled ? "支持" : "不支持" }}</span>
        </label>

        <div v-if="effectiveEnabled" class="server-tool-panel">
          <p
            v-if="view?.presetsStatus === 'unavailable'"
            role="status"
            class="setting-hint server-tool-warning">
            供应商预置清单暂不可用，依赖该预置的工具暂停生效；仍可手动添加已自动提供的工具。
          </p>

          <div class="server-tool-toolbar">
            <div class="server-tool-actions">
              <button
                type="button"
                class="outline-action compact-btn"
                :disabled="disabled"
                @click="openPresetPicker">
                从供应商预置添加
              </button>
              <button
                type="button"
                class="outline-action compact-btn"
                :disabled="disabled"
                @click="addManualRow">
                手动添加
              </button>
            </div>
            <span v-if="hasManualRows" class="setting-hint">
              手动添加仅填写供应商已自动提供的工具
            </span>
          </div>

          <p v-if="!effectiveTools.length" class="setting-hint server-tool-empty">
            尚未添加服务端工具
          </p>

          <div v-else class="server-tool-table-wrap">
            <table class="mini-price-table server-tool-table">
              <thead>
                <tr>
                  <th>工具名称</th>
                  <th>工具描述</th>
                  <th>内部工具名称（选填）</th>
                  <th>适用协议</th>
                </tr>
              </thead>
              <tbody>
                <template v-for="(row, index) in effectiveTools" :key="index">
                  <tr :data-server-tool-row="index">
                    <td :data-field="`serverToolCalling.tools[${index}].name`">
                      <input
                        type="text"
                        class="server-tool-cell-input"
                        aria-label="供应商工具名"
                        placeholder="供应商工具原名"
                        :value="row.name"
                        :disabled="disabled"
                        @input="
                          updateRow(index, {
                            name: ($event.target as HTMLInputElement).value,
                          })
                        " />
                    </td>
                    <td :data-field="`serverToolCalling.tools[${index}].description`">
                      <input
                        type="text"
                        class="server-tool-cell-input"
                        aria-label="工具描述"
                        placeholder="用途描述"
                        :value="row.description ?? ''"
                        :disabled="disabled"
                        @input="
                          updateRow(index, {
                            description: ($event.target as HTMLInputElement).value,
                          })
                        " />
                    </td>
                    <td :data-field="`serverToolCalling.tools[${index}].standardName`">
                      <RichSelect
                        class="server-tool-std-select"
                        size="sm"
                        searchable
                        allow-custom
                        aria-label="标准工具名（选填）"
                        :model-value="row.standardName ?? ''"
                        :options="standardToolOptions(row.standardName)"
                        placeholder="留空按原名匹配"
                        search-placeholder="搜索或输入 snake_case"
                        empty-text="输入自定义 snake_case 名称"
                        :disabled="disabled"
                        @select="setStandardName(index, $event)" />
                    </td>
                    <td :data-field="`serverToolCalling.tools[${index}].protocols`">
                      <div class="server-tool-protocol-cell">
                        <button
                          type="button"
                          class="link-action server-tool-protocol-btn"
                          :title="rowProtocolSummary(row)"
                          :disabled="disabled"
                          @click="openProtocolPicker(index)">
                          {{
                            row.protocols.length
                              ? `已选择 ${row.protocols.length} 个协议`
                              : "选择协议"
                          }}
                        </button>
                        <button
                          type="button"
                          class="link-action danger-text"
                          aria-label="移除服务端工具"
                          :disabled="disabled"
                          @click="removeRow(index)">
                          移除
                        </button>
                      </div>
                    </td>
                  </tr>
                  <tr v-if="rowExclusionNote(row)" class="server-tool-note-row">
                    <td colspan="4" role="status">{{ rowExclusionNote(row) }}</td>
                  </tr>
                </template>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </ConfigField>

    <FormDialog
      v-if="protocolRow !== null"
      :title="`选择适用协议 · ${protocolRow.name || '未命名工具'}`"
      @close="protocolRowIndex = null">
      <div class="server-tool-protocol-dialog">
        <label
          v-for="item in protocolDialogOptions"
          :key="item.protocol"
          class="inline-check server-tool-protocol-item"
          :class="{ 'is-disabled': item.disabled }">
          <input
            type="checkbox"
            :value="item.protocol"
            :checked="protocolDraft.includes(item.protocol)"
            :disabled="item.disabled"
            @change="toggleDialogProtocol(item.protocol)" />
          <span>{{ item.label }}</span>
          <small v-if="item.note" class="setting-hint">{{ item.note }}</small>
        </label>
        <p v-if="!protocolDialogOptions.length" class="setting-hint">
          当前接入点暂无可选聊天协议。
        </p>
      </div>
      <footer>
        <button type="button" class="outline-action" @click="protocolRowIndex = null">
          取消
        </button>
        <button
          type="button"
          class="primary-action"
          :disabled="disabled"
          @click="confirmProtocolSelection">
          确定
        </button>
      </footer>
    </FormDialog>

    <FormDialog v-if="pickerOpen" title="从供应商预置添加" @close="pickerOpen = false">
      <div class="server-tool-picker">
        <div class="catalog-search-box">
          <AppIcon name="search" :size="14" class="catalog-search-icon" />
          <input
            v-model="pickerSearch"
            type="text"
            aria-label="搜索供应商预置"
            placeholder="搜索中文标签、原名或标准名" />
        </div>

        <div v-if="filteredVerifiedPresets.length" class="server-tool-picker-list">
          <label
            v-for="item in filteredVerifiedPresets"
            :key="item.name"
            class="server-tool-picker-item"
            :class="{ 'is-existing': existingToolNames.has(item.name) }">
            <input
              type="checkbox"
              :checked="
                existingToolNames.has(item.name) || pickerSelected.includes(item.name)
              "
              :disabled="existingToolNames.has(item.name)"
              @change="togglePresetChoice(item.name)" />
            <div class="server-tool-picker-copy">
              <strong>{{ item.label }}</strong>
              <code>{{ item.name }}</code>
              <span v-if="item.standardName" class="subtle-tag">
                内部名：{{ item.standardName }}
              </span>
              <span v-if="existingToolNames.has(item.name)" class="subtle-tag">
                已添加
              </span>
              <small class="setting-hint">
                {{ item.protocols.map(p => endpointLabel(p)).join("、") }} ·
                {{ item.activation === "automatic" ? "自动提供" : "需原生声明"
                }}{{ item.notes ? ` · ${item.notes}` : "" }}
              </small>
            </div>
          </label>
        </div>

        <p v-else class="setting-hint">
          当前接入点暂无可选预置，可关闭后使用「手动添加」。
        </p>

        <div v-if="filteredPendingPresets.length" class="server-tool-picker-pending">
          <h4>待核实候选</h4>
          <div
            v-for="item in filteredPendingPresets"
            :key="item.name"
            class="server-tool-picker-item is-pending">
            <div class="server-tool-picker-copy">
              <strong>{{ item.label }}</strong>
              <code>{{ item.name }}</code>
              <span class="subtle-tag">待核实</span>
              <small class="setting-hint">{{ item.unverifiedReason }}</small>
            </div>
          </div>
        </div>
      </div>
      <footer>
        <button type="button" class="outline-action" @click="pickerOpen = false">
          取消
        </button>
        <button
          type="button"
          class="primary-action"
          :disabled="!pickerSelected.length"
          @click="confirmPresetSelection">
          添加已选（{{ pickerSelected.length }}）
        </button>
      </footer>
    </FormDialog>
  </div>
</template>
