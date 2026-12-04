import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppearancePreference, IAppearanceService } from "@astra-conductor/contract/common";
import {
  DEFAULT_THEME_PREFERENCE,
  THEME_PRESETS,
  disposeThemeRuntime,
  getAppearanceStorageKey,
  getThemePreset,
  getThemePreview,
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
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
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
    addEventListener: vi.fn((type: string, listener: EventListenerOrEventListenerObject) => {
      if (type === "change" && typeof listener === "function") {
        listeners.add(listener as (event: MediaQueryListEvent) => void);
      }
    }),
    removeEventListener: vi.fn((type: string, listener: EventListenerOrEventListenerObject) => {
      if (type === "change" && typeof listener === "function") {
        listeners.delete(listener as (event: MediaQueryListEvent) => void);
      }
    }),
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

  it("exposes dynamic registry queries and product-aware previews for default themes only", () => {
    expect(THEME_PRESETS.map((preset) => preset.id)).toEqual([
      "default-light",
      "vscode-light-plus",
      "default-dark",
      "vscode-dark-plus",
    ]);
    expect(getThemesByScheme("light").map((preset) => preset.id)).toEqual([
      "default-light",
      "vscode-light-plus",
    ]);
    expect(getThemesByScheme("dark").map((preset) => preset.id)).toEqual([
      "default-dark",
      "vscode-dark-plus",
    ]);
    expect(isValidThemeId("default-light", "light")).toBe(true);
    expect(isValidThemeId("default-dark", "light")).toBe(false);
    expect(isValidThemeId("unknown-theme")).toBe(false);

    const defaultLight = getThemePreset("default-light")!;
    const vscodeLight = getThemePreset("vscode-light-plus")!;
    expect(getThemePreview(defaultLight, "polyquota").accent).toBe("#0d6ce8");
    expect(getThemePreview(defaultLight, "graph-agent").accent).toBe("#6554c9");
    expect(getThemePreview(vscodeLight, "polyquota").accent).toBe("#007acc");
    expect(getThemePreview(vscodeLight, "graph-agent").accent).toBe("#007acc");
  });

  it("synchronously writes root attributes on initTheme and follows system polarity when empty", () => {
    const media = createFakeMatchMedia(false);
    const storage = createMemoryStorage();

    const handle = initTheme({
      product: "polyquota",
      storage,
      matchMedia: media.matchMedia,
    });

    expect(handle.preference).toEqual(DEFAULT_THEME_PREFERENCE);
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
    expect(document.documentElement.getAttribute("data-product")).toBe("graph-agent");
    expect(document.documentElement.getAttribute("data-color-scheme")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("default-dark");
  });

  it("switches between paired lightTheme and darkTheme on system polarity changes without losing inactive preference", () => {
    const media = createFakeMatchMedia(false);
    const storage = createMemoryStorage({
      [getAppearanceStorageKey("polyquota")]: JSON.stringify({
        mode: "system",
        lightTheme: "vscode-light-plus",
        darkTheme: "vscode-dark-plus",
      }),
    });

    initTheme({ product: "polyquota", storage, matchMedia: media.matchMedia });
    const theme = useTheme();

    expect(theme.resolvedScheme.value).toBe("light");
    expect(theme.activeThemeId.value).toBe("vscode-light-plus");
    expect(document.documentElement.getAttribute("data-theme")).toBe("vscode-light-plus");

    media.setDark(true);
    expect(theme.resolvedScheme.value).toBe("dark");
    expect(theme.activeThemeId.value).toBe("vscode-dark-plus");
    expect(theme.preference.value.lightTheme).toBe("vscode-light-plus");
    expect(document.documentElement.getAttribute("data-color-scheme")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("vscode-dark-plus");

    media.setDark(false);
    expect(theme.resolvedScheme.value).toBe("light");
    expect(theme.activeThemeId.value).toBe("vscode-light-plus");
    expect(theme.preference.value.darkTheme).toBe("vscode-dark-plus");
  });

  it("falls back per-field for corrupted JSON, unknown theme IDs, and cross-scheme IDs without throwing", () => {
    expect(sanitizeThemePreference(null)).toEqual(DEFAULT_THEME_PREFERENCE);
    expect(
      sanitizeThemePreference({
        mode: "dark",
        lightTheme: "default-dark", // cross-scheme -> fallback to default-light
        darkTheme: "vscode-dark-plus", // valid -> preserved
      }),
    ).toEqual({
      mode: "dark",
      lightTheme: "default-light",
      darkTheme: "vscode-dark-plus",
    });
    expect(
      sanitizeThemePreference({
        mode: "invalid-mode",
        lightTheme: "vscode-light-plus",
        darkTheme: "non-existent-theme",
      }),
    ).toEqual({
      mode: "system",
      lightTheme: "vscode-light-plus",
      darkTheme: "default-dark",
    });

    const storage = createMemoryStorage({
      [getAppearanceStorageKey("polyquota")]: "{broken-json",
    });
    const media = createFakeMatchMedia(false);
    expect(() =>
      initTheme({ product: "polyquota", storage, matchMedia: media.matchMedia }),
    ).not.toThrow();
    expect(document.documentElement.getAttribute("data-theme")).toBe("default-light");
  });

  it("degrades silently to in-memory state when localStorage throws", () => {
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
      initTheme({ product: "polyquota", storage: restrictedStorage, matchMedia: media.matchMedia }),
    ).not.toThrow();

    setThemeMode("dark");
    expect(document.documentElement.getAttribute("data-color-scheme")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("default-dark");
  });

  it("applies WYSIWYG selection rules and resetTheme across fixed and system modes", () => {
    const media = createFakeMatchMedia(false);
    const storage = createMemoryStorage();
    const save = vi.fn(async (pref: AppearancePreference) => pref);
    const persistence: AppearancePersistenceAdapter = {
      load: vi.fn(async () => null),
      save,
    };

    initTheme({ product: "polyquota", storage, matchMedia: media.matchMedia, persistence });
    const theme = useTheme();

    // In system (currently light) mode, selecting a dark theme saves darkTheme without leaving system mode
    const systemSelect = selectTheme("vscode-dark-plus");
    expect(systemSelect).toEqual({ appliedImmediately: false, savedForScheme: "dark" });
    expect(theme.preference.value).toEqual({
      mode: "system",
      lightTheme: "default-light",
      darkTheme: "vscode-dark-plus",
    });
    expect(document.documentElement.getAttribute("data-theme")).toBe("default-light");

    // In fixed light mode, selecting a dark theme immediately switches mode to dark
    setThemeMode("light");
    const fixedSelect = selectTheme("default-dark");
    expect(fixedSelect).toEqual({ appliedImmediately: true, savedForScheme: "dark" });
    expect(theme.preference.value.mode).toBe("dark");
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
          lightTheme: "vscode-light-plus",
          darkTheme: "vscode-dark-plus",
        },
      })),
      savePreference: vi.fn(async (pref) => ({ ok: true as const, value: pref })),
    };

    const hydrated = await hydrateTheme(service);
    expect(hydrated).toEqual({
      mode: "dark",
      lightTheme: "vscode-light-plus",
      darkTheme: "vscode-dark-plus",
    });
    expect(document.documentElement.getAttribute("data-theme")).toBe("vscode-dark-plus");
    expect(JSON.parse(storage.getItem(getAppearanceStorageKey("graph-agent"))!)).toEqual(hydrated);

    // Simulate slow hydration racing against a user mutation
    let resolveLoad!: (value: AppearancePreference) => void;
    const slowAdapter: AppearancePersistenceAdapter = {
      load: () =>
        new Promise<AppearancePreference>((resolve) => {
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
    expect(document.documentElement.getAttribute("data-color-scheme")).toBe("light");
  });

  it("resolves theme state purely via resolveTheme", () => {
    expect(
      resolveTheme(
        { mode: "system", lightTheme: "default-light", darkTheme: "vscode-dark-plus" },
        "dark",
      ).themeId,
    ).toBe("vscode-dark-plus");
    expect(
      resolveTheme(
        { mode: "light", lightTheme: "vscode-light-plus", darkTheme: "default-dark" },
        "dark",
      ).themeId,
    ).toBe("vscode-light-plus");
  });
});
