import { mount } from "@vue/test-utils";
import { beforeEach, describe, expect, it } from "vitest";
import App from "../src/App.vue";
import { useTheme } from "../src/composables/useTheme";
import { vReveal } from "../src/composables/useReveal";

function mountSite() {
  return mount(App, {
    global: {
      directives: {
        reveal: vReveal,
      },
      stubs: {
        Transition: {
          template: "<slot />",
        },
      },
    },
  });
}

describe("@astra-conductor/website", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.history.replaceState(null, "", "#/polyquota");
    const { setTheme } = useTheme();
    setTheme("dark");
    document.documentElement.setAttribute("data-product", "polyquota");
  });

  it("renders PolyQuota home with HTML preview mocks, animated SVG diagrams, 11 provider tiles, consolidated boundaries, and GitHub icons", () => {
    const wrapper = mountSite();

    expect(wrapper.find('[data-page="polyquota"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="hero-preview-mock"]').exists()).toBe(true);
    expect(wrapper.find('[data-preview-kind="codex-pair"]').exists()).toBe(true);
    expect(wrapper.findAll('[data-provider-tile="true"]')).toHaveLength(11);
    expect(wrapper.find('[data-testid="boundaries-section"]').exists()).toBe(true);
    expect(wrapper.find('[data-diagram="dual-path"] svg').exists()).toBe(true);
    expect(wrapper.find('[data-diagram="alert-flow"] svg').exists()).toBe(true);
    expect(wrapper.findAll('[data-icon="github"]').length).toBeGreaterThanOrEqual(3);
  });

  it("switches cleanly between PolyQuota and GraphAgent homepages via the top product switcher", async () => {
    const wrapper = mountSite();

    await wrapper.find('[data-product-switch="graph-agent"]').trigger("click");

    expect(wrapper.find('[data-page="graph-agent"]').exists()).toBe(true);
    expect(wrapper.find('[data-page="polyquota"]').exists()).toBe(false);
    expect(document.documentElement.getAttribute("data-product")).toBe("graph-agent");
    expect(window.location.hash).toBe("#/graph-agent");
    expect(wrapper.text()).toContain("独立产品页待填充");

    await wrapper.find('[data-product-switch="polyquota"]').trigger("click");

    expect(wrapper.find('[data-page="polyquota"]').exists()).toBe(true);
    expect(document.documentElement.getAttribute("data-product")).toBe("polyquota");
    expect(window.location.hash).toBe("#/polyquota");
  });

  it("switches feature showcase HTML mock tabs and diagram steps interactively", async () => {
    const wrapper = mountSite();

    await wrapper.find('[data-feature-tab="history-analytics"]').trigger("click");
    expect(wrapper.find('[data-preview-kind="token-breakdown"]').exists()).toBe(true);

    await wrapper.find('[data-feature-tab="entitlements"]').trigger("click");
    expect(wrapper.find('[data-preview-kind="reset-cards"]').exists()).toBe(true);
    const resetBtn = wrapper.find(".reset-action");
    expect(resetBtn.text()).toBe("使用 1 次");
    await resetBtn.trigger("click");
    expect(resetBtn.text()).toBe("再次点击确认");

    const diagramStepButtons = wrapper.findAll('[data-diagram="dual-path"] .step-pill');
    expect(diagramStepButtons).toHaveLength(4);
    await diagramStepButtons[2]?.trigger("click");
    expect(
      wrapper.find('[data-diagram="dual-path"] .diagram-caption-title').text(),
    ).toContain("SQLite");
  });

  it("highlights matching provider tiles by capability tag and toggles dark/light theme", async () => {
    const wrapper = mountSite();

    await wrapper.find('[data-cap-filter="历史明细"]').trigger("click");
    expect(
      wrapper.findAll('[data-provider-tile="true"][data-matched="true"]'),
    ).toHaveLength(1);
    expect(
      wrapper.find('[data-provider-tile="true"][data-matched="true"]').text(),
    ).toContain("千问 Token Plan");

    const themeBtn = wrapper.find('[data-testid="theme-toggle"]');
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    await themeBtn.trigger("click");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });
});
