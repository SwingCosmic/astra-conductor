<script setup lang="ts">
import { computed, inject, ref } from "vue";
import {
  ActionButton,
  AppIcon,
  CollapsiblePanel,
  ConfigField,
  FormDialog,
  resolveCustomProviderIcon,
  RichSelect,
  type RichSelectOption,
} from "@astra-conductor/shared-ui";
import {
  endpointRelativePath,
  isEndpointRelativePath,
  modelEndpointDescriptors,
  parseFamilyPolicy,
  protocolFamilies,
  protocolFamilyDescriptors,
  type EndpointProtocol,
  type ModelEndpointDescriptor,
  type ModelRouteInput,
  type ProtocolFamily,
  type ProtocolFamilyPolicy,
} from "@astra-conductor/contract/common";
import type {
  CustomOffering,
  CustomProvider,
  CustomProviderDraft,
  CustomProviderTemplateKind,
} from "@astra-conductor/contract/graph-agent";
import ModelRequestRuleEditor from "./ModelRequestRuleEditor.vue";
import { graphServiceKey } from "../../services/graph-agent-service";

const props = defineProps<{
  provider?: CustomProvider;
  account?: { accountId: string; expectedRevision: string };
}>();
const emit = defineEmits<{ close: []; saved: [] }>();
const service = inject(graphServiceKey)!;
const uid = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(8)), n =>
    n.toString(16).padStart(2, "0"),
  ).join("");

const newApiRoutes: readonly EndpointProtocol[] = [
  "openai-chat",
  "openai-responses",
  "anthropic-messages",
];

function makeRoute(protocol: EndpointProtocol, baseUrl = ""): ModelRouteInput {
  return {
    protocol,
    baseUrl,
    protocolVersion: protocol === "anthropic-messages" ? "2023-06-01" : null,
    ...(protocol === "openai-chat"
      ? { chatOutputLimitField: "max_completion_tokens" }
      : {}),
  };
}

function newOffering(
  templateKind: CustomProviderTemplateKind = "generic",
): CustomOffering {
  const ids: readonly EndpointProtocol[] =
    templateKind === "new-api" ? newApiRoutes : ["openai-chat"];
  return {
    offeringId: "o-" + uid(),
    name: "默认接入点",
    ...(templateKind === "new-api" && { siteBaseUrl: "" }),
    routes: ids.map(protocol => makeRoute(protocol)),
  };
}

const operationId = uid();
const original = props.provider;
const draft = ref<CustomProviderDraft>(
  original
    ? {
        templateKind: original.templateKind,
        name: original.name,
        icon: original.icon,
        offerings: original.offerings.map(o => ({
          ...o,
          routes: o.routes.map(r => ({ ...r })),
        })),
      }
    : { templateKind: "generic", name: "", icon: null, offerings: [newOffering()] },
);
const busy = ref(false),
  error = ref("");

function info(route: ModelRouteInput): ModelEndpointDescriptor | undefined {
  return modelEndpointDescriptors.find(d => d.protocol === route.protocol);
}

const families = computed(() => [
  ...new Set(
    draft.value.offerings.flatMap(offering =>
      offering.routes.flatMap(r => {
        const family = info(r)?.protocolFamily;
        return family ? [family] : [];
      }),
    ),
  ),
]);

const policies = ref<
  Partial<
    Record<
      ProtocolFamily,
      {
        authentication: string;
        headers: string;
        query: string;
        body: string;
        disabledCatalog: boolean;
      }
    >
  >
>({});

function policy(family: ProtocolFamily) {
  return (policies.value[family] ??= {
    authentication: original?.familyPolicies?.[family]?.authentication ?? "",
    disabledCatalog: original?.familyPolicies?.[family]?.catalog === "none",
    headers: JSON.stringify(original?.familyPolicies?.[family]?.headers ?? {}, null, 2),
    query: JSON.stringify(original?.familyPolicies?.[family]?.query ?? {}, null, 2),
    body: JSON.stringify(original?.familyPolicies?.[family]?.body ?? {}, null, 2),
  });
}

function familyPolicySummary(family: ProtocolFamily): string {
  const p = policy(family);
  const parts: string[] = [];
  if (p.authentication) parts.push(p.authentication);
  if (p.disabledCatalog) parts.push("跳过目录拉取");
  if (p.headers.trim() !== "{}" && p.headers.trim() !== "") parts.push("自定义请求头");
  if (p.query.trim() !== "{}" && p.query.trim() !== "") parts.push("自定义查询");
  if (p.body.trim() !== "{}" && p.body.trim() !== "") parts.push("自定义请求体");
  return parts.length ? parts.join(" · ") : "协议默认";
}

function readPolicies() {
  const result: Partial<Record<ProtocolFamily, ProtocolFamilyPolicy>> = {
    ...original?.familyPolicies,
  };
  for (const family of families.value) {
    const fields = policy(family);
    const parsed = parseFamilyPolicy({
      authentication: fields.authentication || undefined,
      catalog: fields.disabledCatalog ? "none" : undefined,
      headers: JSON.parse(fields.headers || "{}"),
      query: JSON.parse(fields.query || "{}"),
      body: JSON.parse(fields.body || "{}"),
    });
    if (Object.keys(parsed).length) result[family] = parsed;
    else delete result[family];
  }
  return result;
}

function offeringFamilies(offering: CustomOffering): ProtocolFamily[] {
  const seen: ProtocolFamily[] = [];
  for (const route of offering.routes) {
    const family = info(route)?.protocolFamily;
    if (family && !seen.includes(family)) seen.push(family);
  }
  return seen;
}

function availableFamilies(offering: CustomOffering): ProtocolFamily[] {
  const current = new Set(offeringFamilies(offering));
  return protocolFamilies.filter(family => !current.has(family));
}

function unknownRoutes(offering: CustomOffering): ModelRouteInput[] {
  return offering.routes.filter(route => !info(route));
}

function familyDescriptors(family: ProtocolFamily): ModelEndpointDescriptor[] {
  return modelEndpointDescriptors.filter(d => d.protocolFamily === family);
}

function familyRoutes(
  offering: CustomOffering,
  family: ProtocolFamily,
): ModelRouteInput[] {
  return offering.routes.filter(route => info(route)?.protocolFamily === family);
}

function findRoute(
  offering: CustomOffering,
  protocol: EndpointProtocol,
): ModelRouteInput | undefined {
  return offering.routes.find(route => route.protocol === protocol);
}

function familyBaseUrl(offering: CustomOffering, family: ProtocolFamily): string {
  return familyRoutes(offering, family)[0]?.baseUrl ?? "";
}

function hasFamilyDrift(offering: CustomOffering, family: ProtocolFamily): boolean {
  const routes = familyRoutes(offering, family);
  if (routes.length < 2) return false;
  const first = routes[0]!;
  return routes.some(r => r.baseUrl !== first.baseUrl);
}

function setFamilyBaseUrl(
  offering: CustomOffering,
  family: ProtocolFamily,
  value: string,
) {
  for (const member of familyRoutes(offering, family)) {
    member.baseUrl = value;
  }
}

function familyPlaceholder(family: ProtocolFamily): string {
  return "https://relay.example" + protocolFamilyDescriptors[family].nativeVersionPath;
}

function defaultEndpoint(site?: string, family: ProtocolFamily = "openai") {
  const base = site?.trim().replace(/\/+$/, "");
  if (!base) return "";
  return base + protocolFamilyDescriptors[family].nativeVersionPath;
}

function defaultFamilyProtocol(family: ProtocolFamily): EndpointProtocol {
  const descriptor = protocolFamilyDescriptors[family];
  if (descriptor.defaultProtocol) return descriptor.defaultProtocol;
  return familyDescriptors(family)[0]!.protocol;
}

function addFamily(offering: CustomOffering, family: ProtocolFamily) {
  const protocol = defaultFamilyProtocol(family);
  const baseUrl =
    draft.value.templateKind === "new-api"
      ? defaultEndpoint(offering.siteBaseUrl, family)
      : "";
  offering.routes.push(makeRoute(protocol, baseUrl));
}

function removeFamily(offering: CustomOffering, family: ProtocolFamily) {
  const remaining = offering.routes.filter(r => info(r)?.protocolFamily !== family);
  if (!remaining.length) return;
  offering.routes = remaining;
}

function toggleProtocol(
  offering: CustomOffering,
  family: ProtocolFamily,
  protocol: EndpointProtocol,
  enabled: boolean,
) {
  const existingIndex = offering.routes.findIndex(r => r.protocol === protocol);
  if (enabled) {
    if (existingIndex >= 0) return;
    const baseUrl =
      familyBaseUrl(offering, family) ||
      (draft.value.templateKind === "new-api"
        ? defaultEndpoint(offering.siteBaseUrl, family)
        : "");
    offering.routes.push(makeRoute(protocol, baseUrl));
  } else {
    if (existingIndex < 0) return;
    if (familyRoutes(offering, family).length <= 1) return;
    offering.routes.splice(existingIndex, 1);
  }
}

function removeUnknownRoute(offering: CustomOffering, route: ModelRouteInput) {
  if (offering.routes.length <= 1) return;
  const idx = offering.routes.indexOf(route);
  if (idx >= 0) offering.routes.splice(idx, 1);
}

function hasAdvancedRouteOptions(route: ModelRouteInput) {
  return (
    !!info(route)?.chatExecutable ||
    route.protocol === "openai-chat" ||
    route.protocol === "anthropic-messages" ||
    info(route)?.pathOverridable === true
  );
}

function advancedRoutesForFamily(
  offering: CustomOffering,
  family: ProtocolFamily,
): ModelRouteInput[] {
  return familyRoutes(offering, family).filter(hasAdvancedRouteOptions);
}

function routeAdvancedSummary(route: ModelRouteInput) {
  const parts: string[] = [];
  if (route.protocol === "openai-chat") {
    parts.push(route.chatOutputLimitField ?? "max_completion_tokens");
  }
  if (route.protocol === "anthropic-messages") {
    parts.push("版本 " + (route.protocolVersion || "2023-06-01"));
  }
  if (route.relativePath) parts.push("路径 " + route.relativePath);
  if (route.requestRule) parts.push("已设请求规则");
  return parts.length ? parts.join(" · ") : "默认参数";
}

/** 端点芯片上显示的路径：接入点已覆盖时取覆盖值，否则取协议默认路径。 */
function chipPath(offering: CustomOffering, protocol: EndpointProtocol): string {
  return endpointRelativePath(findRoute(offering, protocol) ?? { protocol });
}

function setRelativePath(route: ModelRouteInput, value: string) {
  const path = value.trim();
  // 与协议默认路径相同时不保留覆盖值。
  if (!path || path === info(route)?.relativePath) delete route.relativePath;
  else route.relativePath = path;
}

/** 路径后缀不合要求时的提示；未填写或合法时为空串。 */
function relativePathProblem(route: ModelRouteInput): string {
  if (route.relativePath === undefined || isEndpointRelativePath(route.relativePath))
    return "";
  return "路径后缀由斜杠分隔的路径段组成，不以斜杠开头或结尾，也不能包含密钥";
}

function setRequestRule(route: ModelRouteInput, rule: ModelRouteInput["requestRule"]) {
  if (rule === undefined) delete route.requestRule;
  else route.requestRule = rule;
}

const templateKindOptions: RichSelectOption[] = [
  { value: "generic", label: "通用兼容接口", iconName: "server" },
  {
    value: "new-api",
    label: "New API 中转站",
    icon: resolveCustomProviderIcon({ templateKind: "new-api" }),
    showMark: true,
  },
];

const chatOutputLimitOptions: RichSelectOption[] = [
  { value: "max_completion_tokens", label: "max_completion_tokens（推荐）" },
  { value: "max_tokens", label: "max_tokens（旧兼容）" },
];

const authOptions: RichSelectOption[] = [
  { value: "", label: "协议默认" },
  { value: "bearer", label: "Bearer" },
  { value: "x-api-key", label: "x-api-key" },
  { value: "x-goog-api-key", label: "x-goog-api-key" },
];

function selectTemplate() {
  if (draft.value.templateKind !== "new-api") return;
  for (const offering of draft.value.offerings) {
    offering.siteBaseUrl ??= "";
    if (
      offering.routes.length === 1 &&
      offering.routes[0]!.protocol === "openai-chat" &&
      !offering.routes[0]!.baseUrl
    ) {
      offering.routes = newApiRoutes.map(protocol => makeRoute(protocol));
    }
    if (!offering.name) offering.name = "默认接入点";
  }
}

function updateSite(offering: CustomOffering, site: string) {
  const previousSite = offering.siteBaseUrl;
  offering.siteBaseUrl = site;
  for (const route of offering.routes) {
    const family = info(route)?.protocolFamily ?? "openai";
    const previousEndpoint = defaultEndpoint(previousSite, family);
    if (!route.baseUrl || route.baseUrl === previousEndpoint) {
      route.baseUrl = defaultEndpoint(site, family);
    }
  }
}

async function save() {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    const problem = draft.value.offerings
      .flatMap(o => o.routes)
      .map(relativePathProblem)
      .find(Boolean);
    if (problem) throw Error(problem);
    const input: CustomProviderDraft = {
      familyPolicies: readPolicies(),
      templateKind: draft.value.templateKind,
      name: draft.value.name.trim(),
      icon: draft.value.icon?.trim() || null,
      offerings: draft.value.offerings.map(o => ({
        offeringId: o.offeringId,
        name: o.name.trim(),
        ...(draft.value.templateKind === "new-api" && {
          siteBaseUrl: o.siteBaseUrl?.trim(),
        }),
        routes: o.routes.map(r => {
          const { requestRule, ...rest } = r;
          return {
            ...rest,
            protocol: r.protocol,
            baseUrl: r.baseUrl.trim(),
            protocolVersion: r.protocolVersion || null,
            ...(requestRule !== undefined ? { requestRule } : {}),
          };
        }),
      })),
    };
    const result = original
      ? await service.customProviders.edit(original.providerId, {
          ...input,
          expectedRevision: original.revision,
        })
      : props.account
        ? await service.customProviders.configureForAccount({
            ...input,
            ...props.account,
          })
        : await service.customProviders.create({ ...input, operationId });
    if (!result.ok) throw Error(result.error.message);
    emit("saved");
  } catch (e) {
    error.value = e instanceof Error ? e.message : "供应商保存失败";
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <FormDialog
    class="custom-provider-dialog"
    :class="{ 'new-api-editor': draft.templateKind === 'new-api' }"
    :title="
      original ? '编辑自定义供应商' : account ? '配置此账号的供应商' : '创建自定义供应商'
    "
    @close="!busy && emit('close')">
    <form class="provider-editor-form" @submit.prevent="save">
      <fieldset class="plain-fields" :disabled="busy">
        <div class="editor-two-col">
          <ConfigField label="供应商模板">
            <RichSelect
              :model-value="draft.templateKind ?? 'generic'"
              :options="templateKindOptions"
              :disabled="!!original"
              @select="
                draft.templateKind = $event as CustomProviderTemplateKind;
                selectTemplate();
              " />
          </ConfigField>
          <ConfigField label="供应商名称">
            <input
              v-model="draft.name"
              required
              maxlength="128"
              placeholder="例如：公司中转站"
              autofocus />
          </ConfigField>
        </div>

        <fieldset
          v-for="(offering, oi) in draft.offerings"
          :key="offering.offeringId"
          class="offering-form">
          <div class="offering-form-head">
            <legend>{{ offering.name || "接入点" }}</legend>
            <button
              v-if="draft.offerings.length > 1"
              type="button"
              class="icon-action-btn danger-text"
              aria-label="移除接入点"
              title="移除接入点"
              @click="draft.offerings.splice(oi, 1)">
              <AppIcon name="trash" :size="14" />
            </button>
          </div>

          <div class="editor-two-col">
            <ConfigField label="接入点名称">
              <input
                v-model="offering.name"
                required
                maxlength="128"
                placeholder="例如：默认接入点" />
            </ConfigField>
            <ConfigField
              v-if="draft.templateKind === 'new-api'"
              label="New API 站点地址"
              hint="可包含子路径，省略 /api 和 /v1，自动填充下方协议族根地址。">
              <input
                :value="offering.siteBaseUrl"
                type="url"
                required
                placeholder="https://relay.example"
                @input="
                  updateSite(offering, ($event.target as HTMLInputElement).value)
                " />
            </ConfigField>
          </div>

          <div class="family-list">
            <section
              v-for="family in offeringFamilies(offering)"
              :key="family"
              class="family-card"
              :data-family="family">
              <header class="family-card-head">
                <div class="family-card-title">
                  <h4>{{ protocolFamilyDescriptors[family].label }}</h4>
                  <span class="family-count-badge">
                    已启用 {{ familyRoutes(offering, family).length }} /
                    {{ familyDescriptors(family).length }} 个端点
                  </span>
                </div>
                <button
                  type="button"
                  class="icon-action-btn danger-text"
                  :aria-label="'移除 ' + protocolFamilyDescriptors[family].label"
                  :title="
                    offeringFamilies(offering).length <= 1
                      ? '至少保留一个协议族'
                      : '移除 ' + protocolFamilyDescriptors[family].label
                  "
                  :disabled="offeringFamilies(offering).length <= 1"
                  @click="removeFamily(offering, family)">
                  <AppIcon name="trash" :size="14" />
                </button>
              </header>

              <ConfigField
                :label="protocolFamilyDescriptors[family].label + ' API 根地址'"
                :source="'该族下所有已勾选端点共用'">
                <input
                  :value="familyBaseUrl(offering, family)"
                  type="url"
                  required
                  :placeholder="familyPlaceholder(family)"
                  @input="
                    setFamilyBaseUrl(
                      offering,
                      family,
                      ($event.target as HTMLInputElement).value,
                    )
                  " />
              </ConfigField>

              <p v-if="hasFamilyDrift(offering, family)" class="form-message">
                同族存量端点根地址不一致，
                <button
                  type="button"
                  class="link-action"
                  @click="
                    setFamilyBaseUrl(offering, family, familyBaseUrl(offering, family))
                  ">
                  整族统一为此地址
                </button>
              </p>

              <div class="family-endpoints">
                <span class="family-section-label">启用明细端点</span>
                <div class="endpoint-chip-grid">
                  <label
                    v-for="desc in familyDescriptors(family)"
                    :key="desc.protocol"
                    class="endpoint-toggle-chip"
                    :class="{
                      'is-checked': !!findRoute(offering, desc.protocol),
                      'is-locked':
                        !!findRoute(offering, desc.protocol) &&
                        familyRoutes(offering, family).length <= 1,
                    }"
                    :title="
                      !!findRoute(offering, desc.protocol) &&
                      familyRoutes(offering, family).length <= 1
                        ? '协议族内至少保留一个端点；如需移除整族请点右上角删除'
                        : chipPath(offering, desc.protocol)
                    ">
                    <input
                      type="checkbox"
                      :checked="!!findRoute(offering, desc.protocol)"
                      :disabled="
                        !!findRoute(offering, desc.protocol) &&
                        familyRoutes(offering, family).length <= 1
                      "
                      @change="
                        toggleProtocol(
                          offering,
                          family,
                          desc.protocol,
                          ($event.target as HTMLInputElement).checked,
                        )
                      " />
                    <span class="endpoint-chip-copy">
                      <span class="endpoint-chip-name">{{ desc.label }}</span>
                      <code class="endpoint-chip-path">{{
                        chipPath(offering, desc.protocol)
                      }}</code>
                    </span>
                  </label>
                </div>
              </div>

              <div
                v-if="advancedRoutesForFamily(offering, family).length"
                class="endpoint-advanced">
                <CollapsiblePanel
                  v-for="route in advancedRoutesForFamily(offering, family)"
                  :key="route.protocol"
                  class="nested-advanced"
                  variant="inline"
                  :title="(info(route)?.label ?? route.protocol) + ' 专属参数'"
                  :default-open="!!route.requestRule || !!route.relativePath"
                  :summary="routeAdvancedSummary(route)">
                  <div class="advanced-panel-body">
                    <ConfigField
                      v-if="info(route)?.pathOverridable"
                      label="路径后缀"
                      :hint="
                        relativePathProblem(route) ||
                        '接在 API 根地址之后；留空使用协议默认的 ' +
                          info(route)?.relativePath
                      ">
                      <input
                        :value="route.relativePath ?? ''"
                        :placeholder="info(route)?.relativePath"
                        maxlength="128"
                        spellcheck="false"
                        :aria-invalid="!!relativePathProblem(route)"
                        @input="
                          setRelativePath(
                            route,
                            ($event.target as HTMLInputElement).value,
                          )
                        " />
                    </ConfigField>
                    <div
                      v-if="
                        route.protocol === 'openai-chat' ||
                        route.protocol === 'anthropic-messages'
                      "
                      class="editor-two-col">
                      <ConfigField
                        v-if="route.protocol === 'openai-chat'"
                        label="输出上限字段">
                        <RichSelect
                          :model-value="
                            route.chatOutputLimitField ?? 'max_completion_tokens'
                          "
                          :options="chatOutputLimitOptions"
                          @select="
                            route.chatOutputLimitField = $event as
                              | 'max_completion_tokens'
                              | 'max_tokens'
                          " />
                      </ConfigField>
                      <ConfigField
                        v-if="route.protocol === 'anthropic-messages'"
                        label="协议版本">
                        <input v-model="route.protocolVersion" placeholder="2023-06-01" />
                      </ConfigField>
                    </div>
                    <ModelRequestRuleEditor
                      v-if="info(route)?.chatExecutable"
                      :key="offering.offeringId + route.protocol"
                      :route="route"
                      @change="setRequestRule(route, $event)" />
                  </div>
                </CollapsiblePanel>
              </div>

              <CollapsiblePanel
                class="nested-advanced"
                variant="inline"
                title="协议族认证与公共参数"
                :summary="familyPolicySummary(family)">
                <div class="advanced-panel-body">
                  <p v-if="draft.offerings.length > 1" class="setting-hint">
                    同供应商下各接入点的
                    {{ protocolFamilyDescriptors[family].label }} 共用此策略。
                  </p>
                  <ConfigField label="认证机制">
                    <RichSelect
                      v-model="policy(family).authentication"
                      :options="authOptions" />
                  </ConfigField>
                  <label class="inline-check">
                    <input v-model="policy(family).disabledCatalog" type="checkbox" />
                    <span>该站点未提供此族的模型列表（跳过自动拉取）</span>
                  </label>
                  <ConfigField
                    label="公共请求头（JSON）"
                    hint="填写非秘密参数，例如 x-tenant。">
                    <textarea v-model="policy(family).headers" rows="2" />
                  </ConfigField>
                  <ConfigField label="公共查询参数（JSON）">
                    <textarea v-model="policy(family).query" rows="2" />
                  </ConfigField>
                  <ConfigField
                    label="公共请求体扩展（JSON）"
                    hint="应用于该协议族的试聊请求。">
                    <textarea v-model="policy(family).body" rows="2" />
                  </ConfigField>
                </div>
              </CollapsiblePanel>
            </section>

            <section
              v-for="(route, ui) in unknownRoutes(offering)"
              :key="'unknown-' + ui + '-' + route.protocol"
              class="family-card family-card--unknown">
              <header class="family-card-head">
                <div class="family-card-title">
                  <h4>未注册协议 · {{ route.protocol }}</h4>
                </div>
                <button
                  type="button"
                  class="icon-action-btn danger-text"
                  aria-label="移除未注册协议"
                  :disabled="offering.routes.length <= 1"
                  @click="removeUnknownRoute(offering, route)">
                  <AppIcon name="trash" :size="14" />
                </button>
              </header>
              <ConfigField label="API 根地址" source="此端点需重新配置">
                <input v-model="route.baseUrl" type="url" required />
              </ConfigField>
            </section>
          </div>

          <div v-if="availableFamilies(offering).length" class="offering-actions">
            <span class="add-family-label">添加协议族：</span>
            <button
              v-for="family in availableFamilies(offering)"
              :key="family"
              type="button"
              class="outline-action compact-btn"
              @click="addFamily(offering, family)">
              <AppIcon name="plus" :size="13" />
              {{ protocolFamilyDescriptors[family].label }}
            </button>
          </div>
        </fieldset>

        <div class="editor-toolbar">
          <button
            type="button"
            class="outline-action"
            @click="draft.offerings.push(newOffering(draft.templateKind))">
            <AppIcon name="plus" :size="14" /> 添加接入点
          </button>
        </div>

        <CollapsiblePanel
          class="advanced-panel"
          variant="subtle"
          title="供应商图标（可选）"
          :default-open="!!draft.icon"
          :summary="
            draft.icon
              ? '已设置自定义图标'
              : draft.templateKind === 'new-api'
                ? '默认 New API 图标'
                : '默认首字母'
          ">
          <div class="advanced-panel-body">
            <ConfigField
              label="图标 URL"
              :hint="
                draft.templateKind === 'new-api'
                  ? '可填写图片 URL，留空默认使用 New API 图标。'
                  : '可填写图片 URL，留空自动使用名称首字母。'
              ">
              <input v-model="draft.icon" placeholder="https://example.com/icon.svg" />
            </ConfigField>
          </div>
        </CollapsiblePanel>
      </fieldset>

      <p v-if="error" role="alert" class="form-message">{{ error }}</p>
      <footer>
        <button type="button" :disabled="busy" @click="emit('close')">取消</button>
        <ActionButton
          variant="primary"
          type="submit"
          :loading="busy"
          loading-label="保存中…">
          保存供应商
        </ActionButton>
      </footer>
    </form>
  </FormDialog>
</template>

<style scoped>
.custom-provider-dialog {
  width: min(740px, calc(100% - 24px));
}

.provider-editor-form {
  display: grid;
  gap: 14px;
  margin-top: 14px;
}

.editor-two-col {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr));
  gap: 12px;
}

.offering-form {
  margin: 12px 0 0;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--surface-subtle);
}

.offering-form-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}

.offering-form legend {
  font-size: 13.5px;
  font-weight: 650;
  color: var(--text-primary);
  padding: 0;
}

.family-list {
  display: grid;
  gap: 10px;
  margin-top: 12px;
}

.family-card {
  display: grid;
  gap: 10px;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--surface);
}

.family-card--unknown {
  border-style: dashed;
}

.family-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.family-card-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}

.family-card-title h4 {
  margin: 0;
  font-size: 13px;
  font-weight: 650;
  color: var(--text-primary);
}

.family-count-badge {
  padding: 1px 7px;
  border-radius: var(--radius-xs);
  background: var(--surface-subtle);
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 500;
}

.family-endpoints {
  display: grid;
  gap: 6px;
}

.family-section-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-secondary);
}

.endpoint-chip-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 200px), 1fr));
  gap: 6px;
}

.endpoint-toggle-chip {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 7px 9px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--surface-subtle);
  cursor: pointer;
  user-select: none;
  transition:
    border-color 0.14s ease,
    background-color 0.14s ease;
}

.endpoint-toggle-chip:hover:not(.is-locked) {
  border-color: var(--border-control-hover);
}

.endpoint-toggle-chip.is-checked {
  border-color: var(--brand-border);
  background: var(--brand-soft);
}

.endpoint-toggle-chip.is-locked {
  cursor: default;
}

.endpoint-toggle-chip input[type="checkbox"] {
  width: 14px;
  height: 14px;
  margin: 2px 0 0;
  flex: 0 0 auto;
  accent-color: var(--brand-accent);
  cursor: inherit;
}

.endpoint-chip-copy {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.endpoint-chip-name {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.3;
}

.endpoint-chip-path {
  font-size: 10.5px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.endpoint-advanced {
  display: grid;
  gap: 6px;
}

.offering-actions,
.editor-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 12px;
}

.add-family-label {
  font-size: 12px;
  color: var(--text-muted);
  margin-right: 2px;
}

.advanced-panel,
.nested-advanced {
  margin-top: 2px;
}

.advanced-panel-body {
  display: grid;
  gap: 10px;
  padding: 10px 12px 12px;
  border-top: 1px solid var(--border-subtle);
  background: var(--surface);
}

.inline-check {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  color: var(--text-primary);
}
</style>
