<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watchEffect } from "vue";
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
    /** 侧栏布局模式，默认 "standard" 保持既有行为。 */
    sidebarLayout?: "standard" | "harness";
    /** 桌面端是否允许折叠侧栏，仅 harness 模式下生效，默认 false。 */
    sidebarCollapsible?: boolean;
    /** 桌面端侧栏受控折叠状态。 */
    sidebarCollapsed?: boolean;
    /** 窄屏顶部栏显示的当前页标题，缺省取品牌名。 */
    mobileTitle?: string;
  }>(),
  {
    showThemeSwitch: true,
    sidebarLayout: "standard",
    sidebarCollapsible: false,
    sidebarCollapsed: false,
  },
);
const emit = defineEmits<{
  navigate: [id: string];
  openThemeSettings: [];
  "update:sidebarCollapsed": [collapsed: boolean];
}>();

const isHarness = computed(() => props.sidebarLayout === "harness");
const mobileDrawerOpen = ref(false);

function closeMobileDrawer() {
  mobileDrawerOpen.value = false;
}

function toggleMobileDrawer() {
  mobileDrawerOpen.value = !mobileDrawerOpen.value;
}

function handleSidebarCollapseClick() {
  if (mobileDrawerOpen.value) {
    closeMobileDrawer();
    return;
  }
  emit("update:sidebarCollapsed", !props.sidebarCollapsed);
}

function handleNavigate(id: string) {
  emit("navigate", id);
  if (isHarness.value) closeMobileDrawer();
}

function handleOpenThemeSettings() {
  emit("openThemeSettings");
  if (isHarness.value) closeMobileDrawer();
}

function onDocumentKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && mobileDrawerOpen.value) {
    event.preventDefault();
    closeMobileDrawer();
  }
}

onMounted(() => {
  if (typeof document !== "undefined") {
    document.addEventListener("keydown", onDocumentKeydown);
  }
});

defineExpose({ closeMobileDrawer });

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
  if (typeof document !== "undefined") {
    document.removeEventListener("keydown", onDocumentKeydown);
  }
  if (typeof document === "undefined" || lastWrittenProduct === null) return;
  if (document.documentElement.getAttribute("data-product") === lastWrittenProduct) {
    if (previousProduct === null)
      document.documentElement.removeAttribute("data-product");
    else document.documentElement.setAttribute("data-product", previousProduct);
  }
});
</script>

<template>
  <div
    class="app-shell"
    :class="[
      `theme-${brand.theme ?? 'blue'}`,
      {
        'app-shell--harness': isHarness,
        'is-sidebar-collapsed': isHarness && sidebarCollapsed,
        'is-drawer-open': isHarness && mobileDrawerOpen,
      },
    ]">
    <header v-if="isHarness" class="mobile-topbar">
      <button
        type="button"
        class="shell-icon-btn"
        aria-label="打开导航菜单"
        :aria-expanded="mobileDrawerOpen"
        data-testid="shell-mobile-menu-toggle"
        @click="toggleMobileDrawer">
        <AppIcon name="menu" :size="18" />
      </button>
      <span class="mobile-topbar-title">{{ mobileTitle || brand.name }}</span>
      <div v-if="$slots['mobile-bar-actions']" class="mobile-topbar-actions">
        <slot name="mobile-bar-actions" />
      </div>
    </header>

    <div
      v-if="isHarness && mobileDrawerOpen"
      class="drawer-scrim"
      aria-hidden="true"
      data-testid="shell-drawer-scrim"
      @click="closeMobileDrawer" />

    <aside class="sidebar">
      <template v-if="isHarness">
        <div class="sidebar-top">
          <div class="brand-row">
            <div class="brand brand--harness">
              <span
                class="brand-mark-plate"
                :data-product="resolvedProduct"
                aria-hidden="true">
                <img class="brand-mark" :src="brand.icon" alt="" />
              </span>
              <span class="brand-name-wrap">
                <strong>{{ brand.name }}</strong>
                <span v-if="brand.version" class="version version--inline"
                  >v{{ brand.version }}</span
                >
              </span>
            </div>
            <button
              v-if="sidebarCollapsible || mobileDrawerOpen"
              type="button"
              class="shell-icon-btn sidebar-collapse-btn"
              :aria-label="mobileDrawerOpen ? '关闭导航菜单' : '收起侧栏'"
              :title="mobileDrawerOpen ? '关闭导航菜单' : '收起侧栏'"
              data-testid="shell-sidebar-collapse"
              @click="handleSidebarCollapseClick">
              <AppIcon name="panel-left" :size="17" />
            </button>
          </div>
          <div v-if="$slots['sidebar-top']" class="sidebar-top-actions">
            <slot name="sidebar-top" />
          </div>
        </div>

        <div class="sidebar-body">
          <slot name="sidebar-body" />
        </div>

        <div class="sidebar-bottom">
          <nav aria-label="主导航">
            <button
              v-for="item in navigation"
              :key="item.id"
              :class="{ active: activeId === item.id }"
              :aria-current="activeId === item.id ? 'page' : undefined"
              @click="handleNavigate(item.id)">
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
          <div class="sidebar-footer sidebar-footer--harness">
            <ThemeQuickSwitch
              v-if="showThemeSwitch"
              compact
              :product="resolvedProduct"
              @open-theme-settings="handleOpenThemeSettings" />
            <div v-if="$slots['sidebar-footer-actions']" class="sidebar-footer-actions">
              <slot name="sidebar-footer-actions" />
            </div>
          </div>
        </div>
      </template>

      <template v-else>
        <div class="brand">
          <span
            class="brand-mark-plate"
            :data-product="resolvedProduct"
            aria-hidden="true">
            <img class="brand-mark" :src="brand.icon" alt="" />
          </span>
          <span class="brand-name-wrap">
            <strong>{{ brand.name }}</strong>
            <span v-if="brand.version" class="version version--inline"
              >v{{ brand.version }}</span
            >
          </span>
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
        <div
          class="sidebar-footer"
          :class="{ 'sidebar-footer--split': Boolean($slots['sidebar-footer-actions']) }">
          <ThemeQuickSwitch
            v-if="showThemeSwitch"
            :compact="Boolean($slots['sidebar-footer-actions'])"
            :product="resolvedProduct"
            @open-theme-settings="$emit('openThemeSettings')" />
          <div v-if="$slots['sidebar-footer-actions']" class="sidebar-footer-actions">
            <slot name="sidebar-footer-actions" />
          </div>
        </div>
      </template>
    </aside>
    <main class="main-panel" :class="{ 'main-panel--wide': width === 'wide' }">
      <slot />
    </main>
  </div>
</template>

<style lang="scss">
.app-shell {
  display: grid;
  grid-template-columns: 216px minmax(0, 1fr);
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
  gap: 8px;
  padding: 0 4px 22px;
  font-size: 15px;
  min-width: 0;
}

.brand-name-wrap {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;

  strong {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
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

.sidebar-footer--split {
  display: flex;
  align-items: center;
  gap: 12px;
}

.sidebar-footer-actions {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
}

.sidebar-footer-settings-btn {
  flex: 1 1 auto;
  min-width: 0;
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--border-control);
  border-radius: var(--radius-sm);
  background: var(--surface);
  color: var(--text-primary);
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
  transition:
    background-color 0.14s ease,
    border-color 0.14s ease,
    color 0.14s ease;

  &:hover:not(.active) {
    background: var(--surface-hover);
    border-color: var(--border-control-hover);
  }

  &.active {
    background: var(--brand-selected);
    border-color: var(--brand-border);
    color: var(--brand-text);
  }
}

.version {
  padding: 0 4px;
  color: var(--text-subtle);
  font-size: 12px;
}

.version--inline {
  flex: 0 0 auto;
  padding: 0 6px;
  border: 1px solid var(--border-subtle);
  border-radius: 999px;
  background: var(--surface-soft);
  color: var(--text-subtle);
  font-size: 11px;
  font-weight: 500;
  line-height: 17px;
}

.main-panel {
  position: relative;
  min-width: 0;

  &--wide > .content-page {
    max-width: none;
  }
}

/* ── Harness 三段式侧栏（GraphAgent） ───────────────────────────────────── */
.app-shell--harness {
  grid-template-columns: 280px minmax(0, 1fr);
  min-height: 100dvh;

  &.is-sidebar-collapsed {
    grid-template-columns: 0 minmax(0, 1fr);

    .sidebar {
      opacity: 0;
      pointer-events: none;
      border-right: 0;
      overflow: hidden;
    }
  }

  .sidebar {
    height: 100dvh;
    padding: 0;
    overflow: hidden;
  }

  .sidebar-top {
    flex: 0 0 auto;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 14px 12px 10px;
  }

  .brand-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 0 2px;
  }

  .brand--harness {
    gap: 8px;
    padding: 0;
    font-size: 14.5px;
    min-width: 0;

    .brand-mark-plate {
      width: 30px;
      height: 30px;
    }

    .brand-mark {
      width: 20px;
      height: 20px;
    }
  }

  .sidebar-top-actions {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .sidebar-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    padding: 4px 8px 12px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    scrollbar-width: thin;
    scrollbar-color: var(--border-control) transparent;
  }

  .sidebar-bottom {
    flex: 0 0 auto;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 8px 10px 10px;
    border-top: 1px solid var(--border-subtle);
    background: var(--bg-sidebar);

    nav {
      gap: 2px;

      button {
        padding: 6.5px 10px;
        gap: 9px;
        font-size: 13px;

        .nav-icon {
          width: 18px;
          height: 18px;
        }
      }
    }
  }

  .sidebar-footer--harness {
    margin-top: 0;
    display: flex;
    align-items: center;
    gap: 12px;
    padding-top: 8px;
    border-top: 1px solid var(--border-faint);
  }

  .mobile-topbar {
    display: none;
  }

  .drawer-scrim {
    display: none;
  }
}

.shell-icon-btn {
  display: inline-grid;
  place-items: center;
  flex: 0 0 auto;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  transition:
    background-color 0.14s ease,
    color 0.14s ease;

  &:hover {
    background: var(--surface-hover);
    color: var(--text-primary);
  }
}

.mobile-topbar-title {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mobile-topbar-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: 0 0 auto;
}

@media (max-width: 768px) {
  .app-shell--harness {
    display: flex;
    flex-direction: column;
    height: 100dvh;

    &.is-sidebar-collapsed {
      grid-template-columns: none;

      .sidebar {
        opacity: 1;
        pointer-events: auto;
        border-right: 1px solid var(--border);
      }
    }

    .mobile-topbar {
      position: sticky;
      top: 0;
      z-index: 25;
      display: flex;
      flex: 0 0 48px;
      align-items: center;
      gap: 8px;
      padding: 0 10px;
      border-bottom: 1px solid var(--border);
      background: var(--bg-sidebar);
    }

    .drawer-scrim {
      position: fixed;
      inset: 0;
      z-index: 35;
      display: block;
      background: rgba(15, 17, 24, 0.36);
    }

    .sidebar {
      position: fixed;
      top: 0;
      bottom: 0;
      left: 0;
      z-index: 40;
      width: min(300px, 84vw);
      height: 100dvh;
      transform: translateX(-100%);
      box-shadow: var(--shadow-popover);
      transition: transform 0.2s ease;
    }

    &.is-drawer-open .sidebar {
      /* 打开时取消 transform，避免为内部 DropdownMenu 的 fixed 浮层创建包含块。 */
      transform: none;
    }

    .main-panel {
      flex: 1 1 auto;
      min-height: 0;
    }
  }
}

@media (max-width: 720px) {
  .app-shell:not(.app-shell--harness) {
    display: block;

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
      gap: 6px;
    }

    .sidebar-footer-actions {
      flex: 0 0 auto;
    }

    .sidebar-footer-settings-btn {
      flex: 0 0 auto;
      height: 30px;
      padding: 0 9px;
    }

    .version {
      display: none;
    }
  }
}
</style>
