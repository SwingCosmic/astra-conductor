import { whenThemeReady } from "../src/theme/runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AppearancePreference,
  IAppearanceService,
} from "@astra-conductor/contract/common";
import {
  DEFAULT_THEME_PREFERENCE,
  THEME_PRESETS,
  disposeThemeRuntime,
  getAppearanceStorageKey,
  getThemePreset,
  getThemePreview,
  getThemeColors,
  getThemesByScheme,
  hydrateTheme,
  initTheme,
  isValidThemeId,
  resetTheme,
  resolveTheme,
  sanitizeThemePreference,
  selectTheme,
  setThemeMode,
  useTheme,
  type AppearancePersistenceAdapter,
  type StorageLike,
} from "../src/index";

function createMemoryStorage(initial: Record<string, string> = {}): StorageLike {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: key => {
      data.delete(key);
    },
  };
}

function createFakeMatchMedia(initialDark: boolean) {
  let matches = initialDark;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  const mediaQuery = {
    media: "(prefers-color-scheme: dark)",
    get matches() {
      return matches;
    },
    onchange: null,
    addEventListener: vi.fn(
      (type: string, listener: EventListenerOrEventListenerObject) => {
        if (type === "change" && typeof listener === "function") {
          listeners.add(listener as (event: MediaQueryListEvent) => void);
        }
      },
    ),
    removeEventListener: vi.fn(
      (type: string, listener: EventListenerOrEventListenerObject) => {
        if (type === "change" && typeof listener === "function") {
          listeners.delete(listener as (event: MediaQueryListEvent) => void);
        }
      },
    ),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  } as unknown as MediaQueryList;

  return {
    matchMedia: vi.fn(() => mediaQuery),
    mediaQuery,
    listenerCount: () => listeners.size,
    setDark(nextDark: boolean) {
      matches = nextDark;
      const event = { matches: nextDark, media: mediaQuery.media } as MediaQueryListEvent;
      for (const listener of [...listeners]) {
        listener(event);
      }
    },
  };
}

describe("theme registry & runtime", () => {
  beforeEach(() => {
    disposeThemeRuntime();
    document.documentElement.removeAttribute("data-product");
    document.documentElement.removeAttribute("data-color-scheme");
    document.documentElement.removeAttribute("data-theme");
  });

  afterEach(() => {
    disposeThemeRuntime();
  });

  it("exposes dynamic registry queries and product-aware previews for default themes only", async () => {
    expect(THEME_PRESETS.map(preset => preset.id)).toEqual([
      "default-light",
      "github-light",
      "one-light",
      "ayu-light",
      "vitesse-paper",
      "sakura-pink",
      "default-dark",
      "vscode-dark-2026",
      "catppuccin-mocha",
      "solarized-dark",
      "everforest-dark",
      "rose-pine-dark",
    ]);
    expect(getThemesByScheme("light").map(preset => preset.id)).toEqual([
      "default-light",
      "github-light",
      "one-light",
      "ayu-light",
      "vitesse-paper",
      "sakura-pink",
    ]);
    expect(getThemesByScheme("dark").map(preset => preset.id)).toEqual([
      "default-dark",
      "vscode-dark-2026",
      "catppuccin-mocha",
      "solarized-dark",
      "everforest-dark",
      "rose-pine-dark",
    ]);
    expect(isValidThemeId("default-light", "light")).toBe(true);
    expect(isValidThemeId("vitesse-paper", "light")).toBe(true);
    expect(isValidThemeId("sakura-pink", "light")).toBe(true);
    expect(isValidThemeId("vscode-dark-2026", "dark")).toBe(true);
    expect(isValidThemeId("everforest-dark", "dark")).toBe(true);
    expect(isValidThemeId("rose-pine-dark", "dark")).toBe(true);
    expect(isValidThemeId("default-dark", "light")).toBe(false);
    expect(isValidThemeId("solarized-dark", "light")).toBe(false);
    expect(isValidThemeId("vscode-light-plus")).toBe(false);
    expect(isValidThemeId("unknown-theme")).toBe(false);

    const colors = getThemeColors("default-light", "graph-agent");
    expect(colors["brand-accent"]).toBe("#6554c9");
    expect(colors["status-success"]).toMatch(/^#[a-f0-9]{6}$/i);
    expect(colors).not.toHaveProperty("--brand-accent");
    const defaultLight = getThemePreset("default-light")!;
    const githubLight = getThemePreset("github-light")!;
    const vscodeDark2026 = getThemePreset("vscode-dark-2026")!;
    const sakuraPink = getThemePreset("sakura-pink")!;
    expect(getThemePreview(defaultLight, "polyquota").accent).toBe("#0d6ce8");
    expect(getThemePreview(defaultLight, "graph-agent").accent).toBe("#6554c9");
    expect(getThemePreview(githubLight, "polyquota").accent).toBe("#1a7f37");
    expect(getThemePreview(githubLight, "graph-agent").accent).toBe("#1a7f37");
    expect(getThemePreview(vscodeDark2026, "polyquota").accent).toBe("#297aa0");
    expect(getThemePreview(vscodeDark2026, "graph-agent")).toEqual(
      getThemePreview(vscodeDark2026, "polyquota"),
    );
    expect(getThemePreview(sakuraPink, "polyquota")).toEqual(
      getThemePreview(sakuraPink, "graph-agent"),
    );
  });

  it("writes root attributes on initTheme and follows system polarity when empty", async () => {
    const media = createFakeMatchMedia(false);
    const storage = createMemoryStorage();

    const handle = initTheme({
      product: "polyquota",
      storage,
      matchMedia: media.matchMedia,
    });

    expect(handle.preference).toEqual(DEFAULT_THEME_PREFERENCE);
    await whenThemeReady();
    expect(document.documentElement.getAttribute("data-product")).toBe("polyquota");
    expect(document.documentElement.getAttribute("data-color-scheme")).toBe("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("default-light");

    // Re-init cleans up old listener and switches cleanly to dark system preference
    const darkMedia = createFakeMatchMedia(true);
    initTheme({
      product: "graph-agent",
      storage: createMemoryStorage(),
      matchMedia: darkMedia.matchMedia,
    });
    expect(media.listenerCount()).toBe(0);
    expect(darkMedia.listenerCount()).toBe(1);
    await whenThemeReady();
    expect(document.documentElement.getAttribute("data-product")).toBe("graph-agent");
    expect(document.documentElement.getAttribute("data-color-scheme")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("default-dark");
  });

  it("switches between paired lightTheme and darkTheme on system polarity changes without losing inactive preference", async () => {
    const media = createFakeMatchMedia(false);
    const storage = createMemoryStorage({
      [getAppearanceStorageKey("polyquota")]: JSON.stringify({
        mode: "system",
        lightTheme: "vitesse-paper",
        darkTheme: "vscode-dark-2026",
      }),
    });

    initTheme({ product: "polyquota", storage, matchMedia: media.matchMedia });
    const theme = useTheme();

    expect(theme.resolvedScheme.value).toBe("light");
    expect(theme.activeThemeId.value).toBe("vitesse-paper");
    await whenThemeReady();
    expect(document.documentElement.getAttribute("data-theme")).toBe("vitesse-paper");

    media.setDark(true);
    expect(theme.resolvedScheme.value).toBe("dark");
    expect(theme.activeThemeId.value).toBe("vscode-dark-2026");
    expect(theme.preference.value.lightTheme).toBe("vitesse-paper");
    await whenThemeReady();
    expect(document.documentElement.getAttribute("data-color-scheme")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("vscode-dark-2026");

    media.setDark(false);
    expect(theme.resolvedScheme.value).toBe("light");
    expect(theme.activeThemeId.value).toBe("vitesse-paper");
    expect(theme.preference.value.darkTheme).toBe("vscode-dark-2026");
  });

  it("falls back per-field for corrupted JSON, unknown theme IDs, and cross-scheme IDs without throwing", async () => {
    expect(sanitizeThemePreference(null)).toEqual(DEFAULT_THEME_PREFERENCE);
    expect(
      sanitizeThemePreference({
        mode: "dark",
        lightTheme: "default-dark", // cross-scheme -> fallback to default-light
        darkTheme: "vscode-dark-2026", // valid -> preserved
      }),
    ).toEqual({
      mode: "dark",
      lightTheme: "default-light",
      darkTheme: "vscode-dark-2026",
    });
    expect(
      sanitizeThemePreference({
        mode: "invalid-mode",
        lightTheme: "github-light",
        darkTheme: "non-existent-theme",
      }),
    ).toEqual({
      mode: "system",
      lightTheme: "github-light",
      darkTheme: "default-dark",
    });

    const storage = createMemoryStorage({
      [getAppearanceStorageKey("polyquota")]: "{broken-json",
    });
    const media = createFakeMatchMedia(false);
    expect(() =>
      initTheme({ product: "polyquota", storage, matchMedia: media.matchMedia }),
    ).not.toThrow();
    await whenThemeReady();
    expect(document.documentElement.getAttribute("data-theme")).toBe("default-light");
  });

  it("degrades silently to in-memory state when localStorage throws", async () => {
    const restrictedStorage: StorageLike = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {
        throw new Error("SecurityError");
      },
    };
    const media = createFakeMatchMedia(false);
    expect(() =>
      initTheme({
        product: "polyquota",
        storage: restrictedStorage,
        matchMedia: media.matchMedia,
      }),
    ).not.toThrow();

    setThemeMode("dark");
    await whenThemeReady();
    expect(document.documentElement.getAttribute("data-color-scheme")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("default-dark");
  });

  it("applies WYSIWYG selection rules and resetTheme across fixed and system modes", async () => {
    const media = createFakeMatchMedia(false);
    const storage = createMemoryStorage();
    const save = vi.fn(async (pref: AppearancePreference) => pref);
    const persistence: AppearancePersistenceAdapter = {
      load: vi.fn(async () => null),
      save,
    };

    initTheme({
      product: "polyquota",
      storage,
      matchMedia: media.matchMedia,
      persistence,
    });
    const theme = useTheme();

    // In system (currently light) mode, selecting a dark theme saves darkTheme without leaving system mode
    const systemSelect = selectTheme("vscode-dark-2026");
    expect(systemSelect).toEqual({ appliedImmediately: false, savedForScheme: "dark" });
    expect(theme.preference.value).toEqual({
      mode: "system",
      lightTheme: "default-light",
      darkTheme: "vscode-dark-2026",
    });
    await whenThemeReady();
    expect(document.documentElement.getAttribute("data-theme")).toBe("default-light");

    // In fixed light mode, selecting a dark theme immediately switches mode to dark
    setThemeMode("light");
    const fixedSelect = selectTheme("default-dark");
    expect(fixedSelect).toEqual({ appliedImmediately: true, savedForScheme: "dark" });
    expect(theme.preference.value.mode).toBe("dark");
    await whenThemeReady();
    expect(document.documentElement.getAttribute("data-color-scheme")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("default-dark");

    // Reset restores defaults and writes through to mirror + persistence
    resetTheme();
    expect(theme.preference.value).toEqual(DEFAULT_THEME_PREFERENCE);
    expect(JSON.parse(storage.getItem(getAppearanceStorageKey("polyquota"))!)).toEqual(
      DEFAULT_THEME_PREFERENCE,
    );
    expect(save).toHaveBeenLastCalledWith(DEFAULT_THEME_PREFERENCE);
  });

  it("hydrates from backend IAppearanceService and guards against overwriting newer user edits", async () => {
    const media = createFakeMatchMedia(false);
    const storage = createMemoryStorage();
    initTheme({ product: "graph-agent", storage, matchMedia: media.matchMedia });

    const service: IAppearanceService = {
      getPreference: vi.fn(async () => ({
        ok: true as const,
        value: {
          mode: "dark" as const,
          lightTheme: "sakura-pink",
          darkTheme: "everforest-dark",
        },
      })),
      savePreference: vi.fn(async pref => ({ ok: true as const, value: pref })),
    };

    const hydrated = await hydrateTheme(service);
    expect(hydrated).toEqual({
      mode: "dark",
      lightTheme: "sakura-pink",
      darkTheme: "everforest-dark",
    });
    await whenThemeReady();
    expect(document.documentElement.getAttribute("data-theme")).toBe("everforest-dark");
    expect(JSON.parse(storage.getItem(getAppearanceStorageKey("graph-agent"))!)).toEqual(
      hydrated,
    );

    // Simulate slow hydration racing against a user mutation
    let resolveLoad!: (value: AppearancePreference) => void;
    const slowAdapter: AppearancePersistenceAdapter = {
      load: () =>
        new Promise<AppearancePreference>(resolve => {
          resolveLoad = resolve;
        }),
      save: vi.fn(async () => undefined),
    };
    const pendingHydrate = hydrateTheme(slowAdapter);
    setThemeMode("light");
    resolveLoad({
      mode: "dark",
      lightTheme: "default-light",
      darkTheme: "default-dark",
    });
    const afterRace = await pendingHydrate;
    expect(afterRace.mode).toBe("light");
    await whenThemeReady();
    expect(document.documentElement.getAttribute("data-color-scheme")).toBe("light");
  });

  it("resolves theme state purely via resolveTheme", async () => {
    expect(
      resolveTheme(
        { mode: "system", lightTheme: "default-light", darkTheme: "rose-pine-dark" },
        "dark",
      ).themeId,
    ).toBe("rose-pine-dark");
    expect(
      resolveTheme(
        { mode: "light", lightTheme: "ayu-light", darkTheme: "default-dark" },
        "dark",
      ).themeId,
    ).toBe("ayu-light");
  });
});
