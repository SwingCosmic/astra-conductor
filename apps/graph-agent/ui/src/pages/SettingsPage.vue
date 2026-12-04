<script setup lang="ts">
import { ThemeSettingsPanel } from "@astra-conductor/shared-ui";
import "@astra-conductor/shared-ui/styles/patterns/settings-card";
</script>

<template>
  <section class="content-page graph-settings-page">
    <header class="content-header">
      <div>
        <h1>应用设置</h1>
        <p>管理界面外观模式与主题配色</p>
      </div>
    </header>
    <section class="settings-card">
      <h2>外观与主题</h2>
      <ThemeSettingsPanel product="graph-agent" />
    </section>
  </section>
</template>

<style scoped>
.graph-settings-page {
  max-width: 900px;
}
</style>
