import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { AppShell, isIconName } from "../src/index";

describe("AppShell harness layout", () => {
  it("registers panel-left and menu icons", () => {
    expect(isIconName("panel-left")).toBe(true);
    expect(isIconName("menu")).toBe(true);
  });

  it("renders standard layout with top inline version and optional footer actions slot", () => {
    const wrapper = mount(AppShell, {
      props: {
        brand: {
          name: "PolyQuota",
          icon: "pq.svg",
          version: "0.6.3",
          product: "polyquota",
        },
        activeId: "usage",
        navigation: [{ id: "usage", label: "用量", icon: "usage" }],
      },
      slots: {
        "sidebar-footer-actions": '<button data-testid="pq-settings">设置</button>',
      },
    });
    expect(wrapper.find(".app-shell--harness").exists()).toBe(false);
    expect(wrapper.find('[data-testid="shell-mobile-menu-toggle"]').exists()).toBe(false);
    expect(wrapper.find(".sidebar-top").exists()).toBe(false);
    expect(wrapper.find(".sidebar-body").exists()).toBe(false);
    expect(wrapper.find(".brand .version--inline").text()).toBe("v0.6.3");
    expect(wrapper.find(".sidebar-footer .version").exists()).toBe(false);
    expect(wrapper.find(".sidebar-footer--split").exists()).toBe(true);
    expect(wrapper.find(".theme-quick-switch.is-compact").exists()).toBe(true);
    expect(wrapper.find('[data-testid="pq-settings"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it("renders three-region harness layout with inline version, slots, and compact theme switch", async () => {
    const wrapper = mount(AppShell, {
      props: {
        brand: {
          name: "GraphAgent",
          icon: "ga.svg",
          version: "0.4.0",
          theme: "purple",
          product: "graph-agent",
        },
        activeId: "models",
        sidebarLayout: "harness",
        sidebarCollapsible: true,
        sidebarCollapsed: false,
        mobileTitle: "模型配置",
        navigation: [
          { id: "models", label: "模型配置", icon: "models" },
          { id: "providers", label: "供应商", icon: "providers" },
          { id: "credentials", label: "凭据管理", icon: "credentials" },
        ],
      },
      slots: {
        "sidebar-top": '<button data-testid="new-chat-slot">新建对话</button>',
        "sidebar-body": '<div data-testid="body-slot">会话列表</div>',
        "sidebar-footer-actions": '<button data-testid="settings-slot">设置</button>',
        "mobile-bar-actions": '<button data-testid="mobile-new-slot">+</button>',
      },
    });

    expect(wrapper.find(".app-shell--harness").exists()).toBe(true);
    expect(wrapper.find(".sidebar-top .version--inline").text()).toBe("v0.4.0");
    expect(wrapper.find(".sidebar-footer .version").exists()).toBe(false);
    expect(wrapper.find('[data-testid="new-chat-slot"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="body-slot"]').exists()).toBe(true);
    expect(wrapper.find(".theme-quick-switch.is-compact").exists()).toBe(true);
    expect(wrapper.find('[data-testid="settings-slot"]').exists()).toBe(true);
    expect(wrapper.find(".mobile-topbar-title").text()).toBe("模型配置");

    await wrapper.get('[data-testid="shell-sidebar-collapse"]').trigger("click");
    expect(wrapper.emitted("update:sidebarCollapsed")).toEqual([[true]]);

    await wrapper.get('[data-testid="shell-mobile-menu-toggle"]').trigger("click");
    expect(wrapper.find(".is-drawer-open").exists()).toBe(true);
    expect(wrapper.find('[data-testid="shell-drawer-scrim"]').exists()).toBe(true);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".is-drawer-open").exists()).toBe(false);

    await wrapper.get('[data-testid="shell-mobile-menu-toggle"]').trigger("click");
    expect(wrapper.find(".is-drawer-open").exists()).toBe(true);
    await wrapper.get('[data-testid="shell-drawer-scrim"]').trigger("click");
    expect(wrapper.find(".is-drawer-open").exists()).toBe(false);

    wrapper.unmount();
  });
});
