<script setup lang="ts">
import { computed, onBeforeUnmount, watchEffect } from "vue";
import AppIcon from "../components/AppIcon.vue";
import ThemeQuickSwitch from "../components/ThemeQuickSwitch.vue";
import { isIconName, type IconName } from "../components/icons";

export interface AppBrand {
  name: string;
  icon: string;
  version?: string;
  theme?: "blue" | "purple";
  product?: "polyquota" | "graph-agent";
}
export interface NavigationItem {
  id: string;
  label: string;
  icon?: IconName | (string & {});
  badge?: "attention";
  badgeTitle?: string;
}
const props = withDefaults(
  defineProps<{
    brand: AppBrand;
    navigation: readonly NavigationItem[];
    activeId: string;
    width?: "wide" | "normal";
    showThemeSwitch?: boolean;
  }>(),
  {
    showThemeSwitch: true,
  },
);
defineEmits<{ navigate: [id: string]; openThemeSettings: [] }>();

const resolvedProduct = computed<"polyquota" | "graph-agent">(
  () =>
    props.brand.product ?? (props.brand.theme === "purple" ? "graph-agent" : "polyquota"),
);

const previousProduct =
  typeof document !== "undefined"
    ? document.documentElement.getAttribute("data-product")
    : null;
let lastWrittenProduct: string | null = null;

watchEffect(() => {
  if (typeof document === "undefined") return;
  const resolved = resolvedProduct.value;
  const current = document.documentElement.getAttribute("data-product");
  if (current === null || current === lastWrittenProduct) {
    document.documentElement.setAttribute("data-product", resolved);
    lastWrittenProduct = resolved;
  }
});

onBeforeUnmount(() => {
  if (typeof document === "undefined" || lastWrittenProduct === null) return;
  if (document.documentElement.getAttribute("data-product") === lastWrittenProduct) {
    if (previousProduct === null)
      document.documentElement.removeAttribute("data-product");
    else document.documentElement.setAttribute("data-product", previousProduct);
  }
});
</script>

<template>
  <div class="app-shell" :class="`theme-${brand.theme ?? 'blue'}`">
    <aside class="sidebar">
      <div class="brand">
        <span class="brand-mark-plate" :data-product="resolvedProduct" aria-hidden="true">
          <img class="brand-mark" :src="brand.icon" alt="" />
        </span>
        <strong>{{ brand.name }}</strong>
      </div>
      <nav aria-label="主导航">
        <button
          v-for="item in navigation"
          :key="item.id"
          :class="{ active: activeId === item.id }"
          :aria-current="activeId === item.id ? 'page' : undefined"
          @click="$emit('navigate', item.id)">
          <span v-if="item.icon" class="nav-icon" aria-hidden="true">
            <AppIcon v-if="isIconName(item.icon)" :name="item.icon" :size="18" />
            <template v-else>{{ item.icon }}</template> </span
          >{{ item.label
          }}<span
            v-if="item.badge === 'attention'"
            class="nav-badge"
            role="status"
            :title="item.badgeTitle"
            :aria-label="item.badgeTitle || '有待处理项'" />
        </button>
      </nav>
      <div class="sidebar-footer">
        <ThemeQuickSwitch
          v-if="showThemeSwitch"
          :product="resolvedProduct"
          @open-theme-settings="$emit('openThemeSettings')" />
        <span v-if="brand.version" class="version">v{{ brand.version }}</span>
      </div>
    </aside>
    <main class="main-panel" :class="{ 'main-panel--wide': width === 'wide' }">
      <slot />
    </main>
  </div>
</template>

<style lang="scss">
.app-shell {
  display: grid;
  grid-template-columns: 190px minmax(0, 1fr);
  min-height: 100vh;
}

.sidebar {
  position: sticky;
  top: 0;
  z-index: 20;
  display: flex;
  height: 100vh;
  flex-direction: column;
  padding: 22px 12px 18px;
  border-right: 1px solid var(--border);
  background: var(--bg-sidebar);

  nav {
    display: grid;
    gap: 5px;

    button {
      display: flex;
      gap: 10px;
      align-items: center;
      width: 100%;
      padding: 8px 11px;
      border: 0;
      border-radius: var(--radius-sm);
      background: transparent;
      color: var(--text-secondary);
      font-size: 13.5px;
      font-weight: 500;
      text-align: left;
      cursor: pointer;
      transition:
        background-color 0.14s ease,
        color 0.14s ease;

      &:hover:not(.active) {
        background: var(--surface-hover);
        color: var(--text-primary);
      }

      .nav-icon {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex: 0 0 auto;
        width: 20px;
        height: 20px;
        color: var(--text-muted);
        font-size: 18px;
        text-align: center;
      }

      .nav-badge {
        display: inline-block;
        flex: 0 0 auto;
        width: 7px;
        height: 7px;
        margin-left: auto;
        border-radius: 50%;
        background: var(--status-warning);
        box-shadow: 0 0 0 2px var(--bg-sidebar);
      }

      &.active {
        color: var(--brand-text);
        background: var(--brand-selected);
        font-weight: 600;

        .nav-icon {
          color: var(--brand-accent);
        }

        .nav-badge {
          box-shadow: 0 0 0 2px var(--brand-selected);
        }
      }
    }
  }
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 10px 24px;
  font-size: 15.5px;
}

.brand-mark-plate {
  --product-icon-primary: #2f7cf6;
  --brand-plate-tint: color-mix(
    in srgb,
    var(--product-icon-primary) 85%,
    var(--text-primary) 15%
  );
  display: grid;
  flex: 0 0 auto;
  width: 34px;
  height: 34px;
  place-items: center;
  border-radius: var(--radius-md);
  background: color-mix(in srgb, var(--brand-plate-tint) 10%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--brand-plate-tint) 30%, transparent);
}

.brand-mark-plate[data-product="graph-agent"] {
  --product-icon-primary: #9366ff;
}

.brand-mark {
  display: block;
  flex: 0 0 auto;
  width: 22px;
  height: 22px;
  object-fit: contain;
}

.sidebar-footer {
  margin-top: auto;
  display: grid;
  gap: 8px;
  padding-top: 12px;
  border-top: 1px solid var(--border-subtle);
}

.version {
  padding: 0 4px;
  color: var(--text-subtle);
  font-size: 12px;
}

.main-panel {
  position: relative;
  min-width: 0;

  &--wide > .content-page {
    max-width: none;
  }
}

@media (max-width: 720px) {
  .app-shell {
    display: block;
  }

  .sidebar {
    position: sticky;
    z-index: 20;
    height: auto;
    flex-direction: row;
    align-items: center;
    padding: 8px 12px;
    border-right: 0;
    border-bottom: 1px solid var(--border);

    nav {
      display: flex;
      gap: 4px;
      margin-left: auto;

      button {
        width: auto;
        gap: 5px;
        padding: 8px;
        font-size: 13px;

        .nav-icon {
          width: 16px;
          font-size: 15px;
        }

        .nav-badge {
          margin-left: 2px;
        }
      }
    }
  }

  .brand {
    gap: 6px;
    padding: 0;
    font-size: 14px;
  }

  .brand-mark-plate {
    width: 28px;
    height: 28px;
    border-radius: 7px;
  }

  .brand-mark {
    width: 18px;
    height: 18px;
  }

  .sidebar-footer {
    margin-top: 0;
    margin-left: 6px;
    padding-top: 0;
    border-top: 0;
    display: flex;
    align-items: center;
  }

  .version {
    display: none;
  }
}
</style>
