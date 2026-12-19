<script setup lang="ts">
import { computed } from "vue";
import type {
  ModelDetailView,
  ModelFacts,
  RateCondition,
} from "@astra-conductor/contract/graph-agent";
import { modelMeterLabels } from "@astra-conductor/contract/graph-agent";
import { CollapsiblePanel } from "@astra-conductor/shared-ui";
import {
  basicPriceKinds,
  catalogSourceLabel,
  endpointLabel,
  factLabels,
  formatEffortLabel,
  parameterLabels,
  priceKindLabels,
  rateUnitLabels,
  type BasicPriceKind,
  valueLabels,
} from "./catalog-labels";

const props = withDefaults(
  defineProps<{
    detail: ModelDetailView;
    mode?: "facts" | "prices" | "all";
  }>(),
  {
    mode: "all",
  },
);

const showFacts = computed(() => props.mode !== "prices");
const showPrices = computed(() => props.mode !== "facts");

const prices = computed(() => {
  const rows = new Map<
    string,
    { tier: string; unit: string; amounts: Partial<Record<BasicPriceKind, string>> }
  >();
  const kinds = new Set<BasicPriceKind>();
  for (const p of props.detail.catalogPrices ?? []) {
    const key = JSON.stringify([p.tier, p.currency, p.unit, p.durationSeconds]);
    let row = rows.get(key);
    if (!row) {
      const unit = rateUnitLabels[p.unit] ?? p.unit;
      const duration = p.durationSeconds == null ? "" : ` · ${p.durationSeconds} 秒`;
      row = {
        tier: p.tier ?? "默认",
        unit: `${p.currency} / ${unit}${duration}`,
        amounts: {},
      };
      rows.set(key, row);
    }
    kinds.add(p.kind);
    row.amounts[p.kind] = p.amount;
  }
  return { rows: [...rows.values()], kinds: basicPriceKinds.filter(k => kinds.has(k)) };
});

const declarations = computed(() => [
  ...new Map(
    (props.detail.endpointDeclarations ?? []).map(d => [
      JSON.stringify([d.key, d.method, d.path, d.address, d.adaptation]),
      d,
    ]),
  ).values(),
]);

function condition(when: RateCondition): string {
  return [
    when.above !== undefined ? `输入 tokens > ${when.above.toLocaleString()}` : "",
    when.weekdays?.map(day => "周" + "一二三四五六日"[day - 1]).join("、"),
    when.windows?.map(w => w.join("–")).join("、"),
    when.timeZone,
  ]
    .filter(Boolean)
    .join(" · ");
}

function lineLabel(lineId: string): string {
  const line = props.detail.catalogRateCard?.chargeLines.find(l => l.lineId === lineId);
  if (!line) return lineId;
  return modelMeterLabels[line.meter] ?? line.meter;
}

function formatUnit(quantity: number, unit: string): string {
  const unitText = rateUnitLabels[unit] ?? unit;
  return `${quantity.toLocaleString()} ${unitText}`;
}

function label(key: string): string {
  return factLabels[key as keyof ModelFacts] ?? key;
}

function formatValue(key: string, value: unknown): string {
  if (value === null || value === undefined) return "未知";
  if (typeof value === "boolean") return value ? "是" : "否";
  if (typeof value === "number") return value.toLocaleString();
  if (Array.isArray(value)) {
    if (!value.length) return "无";
    return value
      .map(item => {
        const str = String(item);
        if (key === "effortLevels") return formatEffortLabel(str);
        if (key === "unsupportedParameters") {
          return (
            parameterLabels[str as keyof typeof parameterLabels] ??
            valueLabels[str] ??
            str
          );
        }
        return valueLabels[str] ?? str;
      })
      .join("、");
  }
  const str = String(value);
  if (key === "defaultEffort") return formatEffortLabel(str);
  return valueLabels[str] ?? str;
}

const facts = computed(() =>
  Object.entries(props.detail.summaryFields ?? {}).flatMap(([key, field]) =>
    field ? [{ key, value: field.value, source: catalogSourceLabel(field.source) }] : [],
  ),
);

function declarationCode(d: {
  displayName: string;
  method?: string | null;
  path?: string | null;
}) {
  const method = d.method?.trim() ?? "";
  const path = d.path?.trim() && d.path.trim() !== d.displayName ? d.path.trim() : "";
  return [method, path].filter(Boolean).join(" ");
}
</script>

<template>
  <div class="catalog-evidence">
    <template v-if="showFacts">
      <CollapsiblePanel
        v-if="declarations.length"
        variant="subtle"
        title="上游协议端点声明"
        :summary="`${declarations.length} 项`">
        <div class="evidence-scroll">
          <div v-for="(d, i) in declarations" :key="i" class="evidence-endpoint">
            <div class="evidence-endpoint-head">
              <strong>{{ d.displayName }}</strong>
              <code v-if="declarationCode(d)">{{ declarationCode(d) }}</code>
              <span v-if="d.adaptation === 'unadapted'" class="mini-badge is-warning">
                协议尚未适配
              </span>
              <span v-else-if="d.protocols.length" class="mini-badge">
                {{ d.protocols.map(endpointLabel).join("、") }}
              </span>
            </div>
            <div class="evidence-endpoint-meta">
              <span v-if="d.addressSource === 'adapter'">本地协议定义</span>
              <span v-else-if="d.addressSource === 'remote'">上游声明</span>
              <span v-else>上游未提供端点地址</span>
              <code v-if="d.address">{{ d.address }}</code>
            </div>
          </div>
        </div>
      </CollapsiblePanel>
      <p
        v-else-if="detail.endpointDeclarationState === 'not-returned'"
        class="setting-hint evidence-empty-hint">
        上游目录未返回协议端点声明
      </p>

      <CollapsiblePanel
        v-if="facts.length || detail.fieldConflicts.length"
        variant="subtle"
        title="目录字段来源与跨源差异">
        <template #summary>
          {{ facts.length }} 项
          <span v-if="detail.fieldConflicts.length" class="mini-badge is-warning">
            {{ detail.fieldConflicts.length }} 项差异
          </span>
        </template>
        <div class="evidence-scroll">
          <table>
            <thead>
              <tr>
                <th>字段</th>
                <th>目录值</th>
                <th>来源</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="fact in facts" :key="fact.key">
                <th scope="row">{{ label(fact.key) }}</th>
                <td>{{ formatValue(fact.key, fact.value) }}</td>
                <td>{{ fact.source }}</td>
              </tr>
              <template v-for="diff in detail.fieldConflicts" :key="diff.field">
                <tr v-for="v in diff.values" :key="v.source" class="catalog-warning">
                  <th scope="row">{{ label(diff.field) }} · 差异</th>
                  <td>{{ formatValue(diff.field, v.value) }}</td>
                  <td>{{ catalogSourceLabel(v.source) }}</td>
                </tr>
              </template>
            </tbody>
          </table>
        </div>
      </CollapsiblePanel>
    </template>

    <template v-if="showPrices">
      <CollapsiblePanel
        v-if="detail.catalogRateCard"
        variant="subtle"
        title="上游渠道报价"
        :summary="`${detail.catalogRateCard.currency} · ${detail.catalogRateCard.chargeLines.length} 项计费`">
        <div class="evidence-scroll">
          <table>
            <thead>
              <tr>
                <th>计费项</th>
                <th>金额</th>
                <th>计费单位</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="line in detail.catalogRateCard.chargeLines" :key="line.lineId">
                <th scope="row">{{ modelMeterLabels[line.meter] ?? line.meter }}</th>
                <td>{{ line.amount }} {{ detail.catalogRateCard.currency }}</td>
                <td>{{ formatUnit(line.per.quantity, line.per.unit) }}</td>
              </tr>
            </tbody>
          </table>
          <template v-for="rule in detail.catalogRateCard.overrides" :key="rule.ruleId">
            <div v-if="rule.mode === 'replace'" class="evidence-rule">
              <strong>{{ condition(rule.when) || "条件覆盖" }}</strong>
              <span v-for="(value, id) in rule.setAmounts" :key="id">
                {{ lineLabel(String(id)) }}：{{ value }}
                {{ detail.catalogRateCard.currency }}
              </span>
            </div>
          </template>
        </div>
      </CollapsiblePanel>

      <CollapsiblePanel
        v-else-if="prices.rows.length"
        variant="subtle"
        title="上游渠道报价"
        :summary="`${prices.rows.length} 组`">
        <div class="evidence-scroll">
          <table class="evidence-prices">
            <thead>
              <tr>
                <th>分组 / 档位</th>
                <th>单位</th>
                <th v-for="kind in prices.kinds" :key="kind">
                  {{ priceKindLabels[kind] }}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(row, i) in prices.rows" :key="i">
                <th scope="row">{{ row.tier }}</th>
                <td>{{ row.unit }}</td>
                <td v-for="kind in prices.kinds" :key="kind">
                  {{ row.amounts[kind] ?? "—" }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </CollapsiblePanel>
    </template>
  </div>
</template>
