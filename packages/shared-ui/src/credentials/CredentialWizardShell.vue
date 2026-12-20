<script setup lang="ts">
import ActionButton from "../components/ActionButton.vue";
import AppIcon from "../components/AppIcon.vue";
import type { WizardStepDefinition } from "./types";

defineProps<{
  title: string;
  steps: readonly WizardStepDefinition[];
  currentStep: number;
  activeBackendLabel: string;
  activeBackendTone: "success" | "info" | "warning";
  canCancel?: boolean;
  cancelLabel?: string;
  canceling?: boolean;
  leaveDisabled?: boolean;
}>();

const emit = defineEmits<{
  leave: [];
  cancel: [];
}>();
</script>

<template>
  <section class="wizard-shell" :aria-label="title">
    <header class="wizard-topbar">
      <div class="wizard-topbar-left">
        <button
          type="button"
          class="outline-action wizard-leave-btn"
          :disabled="leaveDisabled"
          @click="emit('leave')">
          ← 暂离返回概览
        </button>
        <h1 class="wizard-title">{{ title }}</h1>
      </div>
      <div class="wizard-topbar-right">
        <span class="wizard-pill is-brand tabular-nums">
          <i></i>第 {{ currentStep }} / {{ steps.length }} 步
        </span>
        <span class="wizard-pill" :class="`is-${activeBackendTone}`">
          <i></i>当前使用：{{ activeBackendLabel }}
        </span>
        <ActionButton
          v-if="canCancel"
          variant="ghost"
          danger
          size="sm"
          :loading="canceling"
          loading-label="正在取消…"
          @click="emit('cancel')">
          {{ cancelLabel || "取消本次操作" }}
        </ActionButton>
      </div>
    </header>

    <div class="wizard-stepper" role="list" aria-label="向导步骤">
      <div
        v-for="(step, idx) in steps"
        :key="step.key"
        class="wizard-step"
        :class="{
          'is-done': idx + 1 < currentStep,
          'is-active': idx + 1 === currentStep,
        }"
        role="listitem"
        :aria-current="idx + 1 === currentStep ? 'step' : undefined">
        <span class="wizard-step-node tabular-nums">
          <AppIcon v-if="idx + 1 < currentStep" name="check" :size="13" />
          <span v-else>{{ idx + 1 }}</span>
        </span>
        <span class="wizard-step-label">{{ step.label }}</span>
        <span v-if="idx < steps.length - 1" class="wizard-step-line" aria-hidden="true" />
      </div>
    </div>

    <div class="wizard-body">
      <div class="wizard-card">
        <slot />
      </div>
    </div>

    <footer v-if="$slots['footer-left'] || $slots['footer-right']" class="wizard-footer">
      <div class="wizard-footer-inner">
        <div class="wizard-footer-left">
          <slot name="footer-left" />
        </div>
        <div class="wizard-footer-right">
          <slot name="footer-right" />
        </div>
      </div>
    </footer>
  </section>
</template>

<style scoped>
.wizard-shell {
  display: flex;
  flex-direction: column;
  min-height: 100%;
  width: 100%;
  background: var(--bg-canvas);
}

.wizard-topbar {
  position: sticky;
  top: 0;
  z-index: 12;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 12px 24px;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
}

.wizard-topbar-left {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.wizard-title {
  margin: 0;
  font-size: 16px;
  font-weight: 650;
  line-height: 1.25;
  color: var(--text-primary);
  white-space: nowrap;
}

.wizard-topbar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.wizard-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  padding: 0 9px;
  border-radius: var(--radius-xs);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}

.wizard-pill > i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  flex: 0 0 auto;
}

.wizard-pill.is-brand {
  color: var(--brand-text);
  background: var(--brand-selected);
}

.wizard-pill.is-success {
  color: var(--status-success-fg);
  background: var(--status-success-bg);
  border: 1px solid var(--status-success-border);
}

.wizard-pill.is-info {
  color: var(--status-info-fg);
  background: var(--status-info-bg);
  border: 1px solid var(--status-info-border);
}

.wizard-pill.is-warning {
  color: var(--status-warning-fg);
  background: var(--status-warning-bg);
  border: 1px solid var(--status-warning-border);
}

.wizard-stepper {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0;
  padding: 14px 24px;
  background: var(--surface-subtle);
  border-bottom: 1px solid var(--border-subtle);
  overflow-x: auto;
}

.wizard-step {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 0 1 auto;
  min-width: 0;
}

.wizard-step-node {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  border: 1.5px solid var(--border-control);
  background: var(--surface);
  color: var(--text-subtle);
  font-size: 12px;
  font-weight: 650;
}

.wizard-step.is-done .wizard-step-node {
  border-color: var(--status-success);
  background: var(--status-success);
  color: var(--text-on-brand);
}

.wizard-step.is-active .wizard-step-node {
  border-color: var(--brand-accent);
  background: var(--brand-accent);
  color: var(--text-on-brand);
  box-shadow: 0 0 0 4px var(--brand-soft);
}

.wizard-step-label {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-muted);
  white-space: nowrap;
}

.wizard-step.is-done .wizard-step-label {
  color: var(--status-success-fg);
}

.wizard-step.is-active .wizard-step-label {
  color: var(--brand-text);
  font-weight: 650;
}

.wizard-step-line {
  width: 34px;
  height: 1.5px;
  margin: 0 10px;
  background: var(--border);
  flex: 0 0 auto;
}

.wizard-step.is-done .wizard-step-line {
  background: var(--status-success);
}

.wizard-body {
  flex: 1 1 auto;
  padding: 20px 24px 28px;
}

.wizard-card {
  max-width: 740px;
  width: 100%;
  margin: 0 auto;
  padding: 22px 24px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-card);
  display: grid;
  gap: 14px;
}

.wizard-footer {
  position: sticky;
  bottom: 0;
  z-index: 12;
  padding: 12px 24px;
  background: var(--surface-overlay);
  backdrop-filter: blur(8px);
  border-top: 1px solid var(--border);
}

.wizard-footer-inner {
  max-width: 740px;
  width: 100%;
  margin: 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.wizard-footer-left,
.wizard-footer-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

@media (max-width: 720px) {
  .wizard-topbar,
  .wizard-stepper,
  .wizard-body,
  .wizard-footer {
    padding-left: 14px;
    padding-right: 14px;
  }

  .wizard-card {
    padding: 16px;
  }

  .wizard-step-line {
    width: 18px;
    margin: 0 6px;
  }
}
</style>
