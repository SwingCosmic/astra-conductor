import { whenThemeReady } from "../src/theme/runtime";
import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AppShell,
  THEME_PRESETS,
  ThemeQuickSwitch,
  ThemeSettingsPanel,
  disposeThemeRuntime,
  initTheme,
  isIconName,
  setDarkTheme,
  setLightTheme,
  type AppearancePersistenceAdapter,
  type ThemePresetMeta,
} from "../src/index";

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  };
}

function createMatchMedia(initialDark: boolean) {
  let matches = initialDark;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  const mediaQuery = {
    get matches() {
      return matches;
    },
    media: "(prefers-color-scheme: dark)",
    onchange: null,
    addEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
      if (typeof listener === "function")
        listeners.add(listener as (e: MediaQueryListEvent) => void);
    },
    removeEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
      if (typeof listener === "function")
        listeners.delete(listener as (e: MediaQueryListEvent) => void);
    },
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => true,
  } as unknown as MediaQueryList;

  return {
    matchMedia: () => mediaQuery,
    setDark(next: boolean) {
      matches = next;
      const event = { matches: next, media: mediaQuery.media } as MediaQueryListEvent;
      for (const listener of listeners) listener(event);
    },
  };
}

afterEach(() => {
  disposeThemeRuntime();
  document.documentElement.removeAttribute("data-product");
  document.documentElement.removeAttribute("data-color-scheme");
  document.documentElement.removeAttribute("data-theme");
});

describe("ThemeSettingsPanel & ThemeQuickSwitch", () => {
  it("registers sun, moon, and sun-moon icons and renders theme lists dynamically from registry", async () => {
    expect(isIconName("sun")).toBe(true);
    expect(isIconName("moon")).toBe(true);
    expect(isIconName("sun-moon")).toBe(true);

    const media = createMatchMedia(false);
    initTheme({
      product: "polyquota",
      storage: createMemoryStorage(),
      matchMedia: media.matchMedia,
    });

    const panel = mount(ThemeSettingsPanel);
    const modeRadios = panel.get('[aria-label="外观模式"]').findAll('[role="radio"]');
    expect(modeRadios).toHaveLength(3);
    for (const radio of modeRadios) {
      expect(radio.find("svg.app-icon").exists()).toBe(true);
    }

    const lightGroup = panel.get('[role="radiogroup"][aria-label="浅色主题"]');
    const darkGroup = panel.get('[role="radiogroup"][aria-label="深色主题"]');
    expect(
      lightGroup.findAll('[role="radio"]').map((el) => el.attributes("data-theme-id")),
    ).toEqual([
      "default-light",
      "github-light",
      "one-light",
      "ayu-light",
      "vitesse-paper",
      "sakura-pink",
    ]);
    expect(darkGroup.findAll('[role="radio"]').map((el) => el.attributes("data-theme-id"))).toEqual(
      [
        "default-dark",
        "vscode-dark-2026",
        "catppuccin-mocha",
        "solarized-dark",
        "everforest-dark",
        "rose-pine-dark",
      ],
    );

    const customPresets: readonly ThemePresetMeta[] = [
      ...THEME_PRESETS,
      {
        id: "nord-light" as ThemePresetMeta["id"],
        family: "one",
        label: "Nord Light",
        description: "自定义扩展浅色主题",
        scheme: "light",
        shikiThemeId: "nord",
        usesProductBrand: false,
        preview: {
          canvas: "#eceff4",
          surface: "#f8f9fb",
          accent: "#5e81ac",
          selected: "#d8dee9",
          text: "#2e3440",
        },
      },
    ];
    await panel.setProps({ presets: customPresets });
    expect(
      lightGroup.findAll('[role="radio"]').map((el) => el.attributes("data-theme-id")),
    ).toEqual([
      "default-light",
      "github-light",
      "one-light",
      "ayu-light",
      "vitesse-paper",
      "sakura-pink",
      "nord-light",
    ]);

    await panel.setProps({
      presets: THEME_PRESETS.filter((item) => item.id !== "github-light"),
    });
    expect(
      lightGroup.findAll('[role="radio"]').map((el) => el.attributes("data-theme-id")),
    ).toEqual(["default-light", "one-light", "ayu-light", "vitesse-paper", "sakura-pink"]);
    panel.unmount();
  });

  it("uses product-scoped preview accents for default themes and fixed accents for upstream themes", () => {
    const media = createMatchMedia(false);
    initTheme({
      product: "graph-agent",
      storage: createMemoryStorage(),
      matchMedia: media.matchMedia,
    });

    const panel = mount(ThemeSettingsPanel);
    const defaultLightChips = panel
      .get('[data-theme-id="default-light"]')
      .findAll(".theme-swatch-chip");
    const githubLightChips = panel
      .get('[data-theme-id="github-light"]')
      .findAll(".theme-swatch-chip");

    expect(defaultLightChips[1]?.attributes("style")).toContain("#6554c9");
    expect(githubLightChips[1]?.attributes("style")).toContain("#1a7f37");
    panel.unmount();
  });

  it("follows WYSIWYG switching rules, system pairing notice, reset, and persistence callbacks", async () => {
    const media = createMatchMedia(false);
    const save = vi.fn(async () => undefined);
    const persistence: AppearancePersistenceAdapter = {
      load: vi.fn(async () => null),
      save,
    };
    initTheme({
      product: "polyquota",
      storage: createMemoryStorage(),
      matchMedia: media.matchMedia,
      persistence,
    });

    const panel = mount(ThemeSettingsPanel);

    // In system mode (currently light), clicking a dark theme only updates darkTheme pairing and shows notice
    await panel.get('[data-theme-id="vscode-dark-2026"]').trigger("click");
    await whenThemeReady();
    expect(document.documentElement.getAttribute("data-color-scheme")).toBe("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("default-light");
    expect(panel.get('[role="status"]').text()).toBe("已保存为深色主题，系统切换后生效");
    expect(save).toHaveBeenLastCalledWith({
      mode: "system",
      lightTheme: "default-light",
      darkTheme: "vscode-dark-2026",
    });

    // Switch to fixed light mode -> notice clears, clicking a dark theme switches immediately to dark
    const modeRadios = panel.get('[aria-label="外观模式"]').findAll('[role="radio"]');
    await modeRadios[1]!.trigger("click"); // "浅色"
    expect(panel.find('[role="status"]').exists()).toBe(false);

    await panel.get('[data-theme-id="vscode-dark-2026"]').trigger("click");
    await whenThemeReady();
    expect(document.documentElement.getAttribute("data-color-scheme")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("vscode-dark-2026");
    expect(save).toHaveBeenLastCalledWith({
      mode: "dark",
      lightTheme: "default-light",
      darkTheme: "vscode-dark-2026",
    });

    // Keyboard navigation in light radiogroup selects next theme
    const lightDefault = panel.get('[data-theme-id="default-light"]');
    await lightDefault.trigger("keydown", { key: "ArrowRight" });
    await whenThemeReady();
    expect(document.documentElement.getAttribute("data-color-scheme")).toBe("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("github-light");

    // Reset restores system + default-light / default-dark
    await panel.get(".theme-panel-footer button").trigger("click");
    await whenThemeReady();
    expect(document.documentElement.getAttribute("data-color-scheme")).toBe("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("default-light");
    expect(save).toHaveBeenLastCalledWith({
      mode: "system",
      lightTheme: "default-light",
      darkTheme: "default-dark",
    });

    panel.unmount();
  });

  it("shows mode icon+name on ThemeQuickSwitch, switches modes only, shows active theme, and navigates to settings", async () => {
    const media = createMatchMedia(false);
    const save = vi.fn(async () => undefined);
    initTheme({
      product: "graph-agent",
      storage: createMemoryStorage(),
      matchMedia: media.matchMedia,
      persistence: { load: async () => null, save },
    });
    setLightTheme("sakura-pink");

    const wrapper = mount(ThemeQuickSwitch, { attachTo: document.body });
    const trigger = wrapper.get(".theme-quick-trigger");

    // Outer trigger displays mode icon + mode name (not theme name)
    expect(trigger.find("svg.app-icon").exists()).toBe(true);
    expect(trigger.get(".theme-quick-label").text()).toBe("跟随系统");

    // Open with ArrowDown
    await trigger.trigger("keydown", { key: "ArrowDown" });
    const popover = wrapper.get(".theme-quick-popover");
    const modeItems = popover.findAll('[role="menuitemradio"]');
    expect(modeItems.map((el) => el.attributes("data-mode"))).toEqual(["system", "light", "dark"]);
    expect(popover.get(".theme-quick-current-name").text()).toBe("Sakura Pink");

    // ArrowDown twice -> dark mode, Enter applies dark mode
    await popover.trigger("keydown", { key: "ArrowDown" });
    await popover.trigger("keydown", { key: "ArrowDown" });
    await modeItems[2]!.trigger("keydown", { key: "Enter" });
    await whenThemeReady();
    expect(document.documentElement.getAttribute("data-color-scheme")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("default-dark");
    expect(trigger.get(".theme-quick-label").text()).toBe("深色");
    expect(popover.get(".theme-quick-current-name").text()).toBe("Default Dark");
    expect(save).toHaveBeenLastCalledWith({
      mode: "dark",
      lightTheme: "sakura-pink",
      darkTheme: "default-dark",
    });

    // Switching to an extended dark theme syncs current theme label automatically
    setDarkTheme("vscode-dark-2026");
    await wrapper.vm.$nextTick();
    await whenThemeReady();
    expect(document.documentElement.getAttribute("data-theme")).toBe("vscode-dark-2026");
    expect(popover.get(".theme-quick-current-name").text()).toBe("VS Code Dark 2026");

    // Escape closes popover and restores focus to trigger
    await popover.trigger("keydown", { key: "Escape" });
    expect(wrapper.find(".theme-quick-popover").exists()).toBe(false);
    expect(document.activeElement).toBe(trigger.element);

    // Reopen and click "更换主题" -> closes popover and emits openThemeSettings
    await trigger.trigger("click");
    await wrapper.get(".theme-quick-change-btn").trigger("click");
    expect(wrapper.find(".theme-quick-popover").exists()).toBe(false);
    expect(wrapper.emitted("openThemeSettings")).toHaveLength(1);

    // Reopen and close via clicking outside
    await trigger.trigger("click");
    expect(wrapper.find(".theme-quick-popover").exists()).toBe(true);
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await wrapper.vm.$nextTick();
    expect(wrapper.find(".theme-quick-popover").exists()).toBe(false);

    wrapper.unmount();
  });

  it("mounts ThemeQuickSwitch in AppShell sidebar footer and forwards openThemeSettings for both products", async () => {
    const pq = mount(AppShell, {
      props: {
        brand: { name: "PolyQuota", icon: "pq.png", version: "0.6.3", product: "polyquota" },
        activeId: "usage",
        navigation: [{ id: "usage", label: "用量", icon: "usage" }],
      },
    });
    expect(pq.find(".sidebar-footer .theme-quick-trigger").exists()).toBe(true);
    expect(pq.find(".sidebar-footer .version").text()).toBe("v0.6.3");
    await pq.get(".theme-quick-trigger").trigger("click");
    await pq.get(".theme-quick-change-btn").trigger("click");
    expect(pq.emitted("openThemeSettings")).toHaveLength(1);
    pq.unmount();

    const ga = mount(AppShell, {
      props: {
        brand: { name: "GraphAgent", icon: "ga.png", version: "0.2.3", theme: "purple" },
        activeId: "chat",
        navigation: [{ id: "chat", label: "测试对话", icon: "chat" }],
      },
    });
    expect(ga.find(".sidebar-footer .theme-quick-trigger").exists()).toBe(true);
    expect(ga.find(".sidebar-footer .version").text()).toBe("v0.2.3");
    await ga.get(".theme-quick-trigger").trigger("click");
    await ga.get(".theme-quick-change-btn").trigger("click");
    expect(ga.emitted("openThemeSettings")).toHaveLength(1);
    ga.unmount();
  });
});
