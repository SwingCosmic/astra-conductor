import {
  computed,
  readonly,
  ref,
  type ComputedRef,
  type DeepReadonly,
  type Ref,
} from "vue";
import type {
  AppearancePreference,
  IAppearanceService,
} from "@astra-conductor/contract/common";
import {
  DEFAULT_DARK_THEME_ID,
  DEFAULT_LIGHT_THEME_ID,
  DEFAULT_THEME_PREFERENCE,
  THEME_PRESETS,
  getThemePreset,
  getThemesByScheme,
  isValidThemeId,
  loadThemeStyle,
  type ColorMode,
  type DarkThemeId,
  type LightThemeId,
  type ProductThemeScope,
  type ResolvedColorScheme,
  type ThemeId,
  type ThemePreference,
  type ThemePresetMeta,
} from "./registry.js";

const DARK_MEDIA_QUERY = "(prefers-color-scheme: dark)";
const COLOR_MODES: readonly ColorMode[] = ["system", "light", "dark"];

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export interface AppearancePersistenceAdapter {
  load(): Promise<AppearancePreference | null | undefined>;
  save(preference: AppearancePreference): Promise<AppearancePreference | void>;
}

export interface InitThemeOptions {
  product: ProductThemeScope;
  storage?: StorageLike | null;
  matchMedia?: ((query: string) => MediaQueryList) | null;
  root?: HTMLElement | null;
  persistence?: AppearancePersistenceAdapter | IAppearanceService | null;
}

export interface ResolvedThemeState {
  scheme: ResolvedColorScheme;
  themeId: ThemeId;
  preset: ThemePresetMeta;
}

export interface InitThemeHandle {
  readonly preference: ThemePreference;
  readonly resolved: ResolvedThemeState;
  dispose(): void;
}

export interface SelectThemeResult {
  appliedImmediately: boolean;
  savedForScheme: ResolvedColorScheme | null;
}

export interface ThemeComposable {
  readonly product: DeepReadonly<Ref<ProductThemeScope>>;
  readonly preference: DeepReadonly<Ref<ThemePreference>>;
  readonly systemScheme: DeepReadonly<Ref<ResolvedColorScheme>>;
  readonly resolvedScheme: ComputedRef<ResolvedColorScheme>;
  readonly activeThemeId: ComputedRef<ThemeId>;
  readonly activePreset: ComputedRef<ThemePresetMeta>;
  readonly lightThemes: readonly ThemePresetMeta[];
  readonly darkThemes: readonly ThemePresetMeta[];
  readonly allThemes: readonly ThemePresetMeta[];
  setMode(mode: ColorMode): void;
  setLightTheme(themeId: LightThemeId): void;
  setDarkTheme(themeId: DarkThemeId): void;
  selectTheme(themeId: ThemeId): SelectThemeResult;
  setPreference(next: Partial<ThemePreference>): void;
  resetTheme(): void;
  hydrateTheme(
    adapter?: AppearancePersistenceAdapter | IAppearanceService,
  ): Promise<ThemePreference>;
}

const productRef = ref<ProductThemeScope>("polyquota");
const preferenceRef = ref<ThemePreference>({ ...DEFAULT_THEME_PREFERENCE });
const systemSchemeRef = ref<ResolvedColorScheme>("light");

const resolvedState = computed<ResolvedThemeState>(() =>
  resolveTheme(preferenceRef.value, systemSchemeRef.value),
);
const resolvedSchemeRef = computed<ResolvedColorScheme>(() => resolvedState.value.scheme);
const activeThemeIdRef = computed<ThemeId>(() => resolvedState.value.themeId);
const activePresetRef = computed<ThemePresetMeta>(() => resolvedState.value.preset);

let activeStorage: StorageLike | null = null;
let activeRoot: HTMLElement | null = null;
let activePersistence: AppearancePersistenceAdapter | null = null;
let cleanupMediaListener: (() => void) | null = null;
let mutationEpoch = 0;

export function getAppearanceStorageKey(product: ProductThemeScope): string {
  return product === "graph-agent"
    ? "graphagent.appearance.v1"
    : "polyquota.appearance.v1";
}

export function sanitizeThemePreference(raw: unknown): ThemePreference {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_THEME_PREFERENCE };
  }
  const record = raw as Record<string, unknown>;
  const mode =
    typeof record.mode === "string" && COLOR_MODES.includes(record.mode as ColorMode)
      ? (record.mode as ColorMode)
      : DEFAULT_THEME_PREFERENCE.mode;
  const lightTheme =
    typeof record.lightTheme === "string" && isValidThemeId(record.lightTheme, "light")
      ? (record.lightTheme as LightThemeId)
      : DEFAULT_LIGHT_THEME_ID;
  const darkTheme =
    typeof record.darkTheme === "string" && isValidThemeId(record.darkTheme, "dark")
      ? (record.darkTheme as DarkThemeId)
      : DEFAULT_DARK_THEME_ID;
  return { mode, lightTheme, darkTheme };
}

export function resolveTheme(
  preference: ThemePreference,
  systemScheme: ResolvedColorScheme,
): ResolvedThemeState {
  const sanitized = sanitizeThemePreference(preference);
  const scheme: ResolvedColorScheme =
    sanitized.mode === "system" ? systemScheme : sanitized.mode;
  const themeId: ThemeId = scheme === "dark" ? sanitized.darkTheme : sanitized.lightTheme;
  const fallbackId: ThemeId =
    scheme === "dark" ? DEFAULT_DARK_THEME_ID : DEFAULT_LIGHT_THEME_ID;
  const preset = getThemePreset(themeId) ?? getThemePreset(fallbackId)!;
  return {
    scheme,
    themeId: preset.id,
    preset,
  };
}

function isAppearanceService(
  value: AppearancePersistenceAdapter | IAppearanceService,
): value is IAppearanceService {
  return "getPreference" in value && "savePreference" in value;
}

export function createAppearancePersistenceAdapter(
  service: IAppearanceService,
): AppearancePersistenceAdapter {
  return {
    async load() {
      const result = await service.getPreference();
      return result.ok ? result.value : null;
    },
    async save(preference) {
      const result = await service.savePreference(preference);
      return result.ok ? result.value : undefined;
    },
  };
}

function normalizePersistenceAdapter(
  adapter: AppearancePersistenceAdapter | IAppearanceService | null | undefined,
): AppearancePersistenceAdapter | null {
  if (!adapter) return null;
  return isAppearanceService(adapter)
    ? createAppearancePersistenceAdapter(adapter)
    : adapter;
}

function resolveDefaultStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function resolveDefaultRoot(): HTMLElement | null {
  return typeof document !== "undefined" ? document.documentElement : null;
}

function resolveDefaultMatchMedia(): ((query: string) => MediaQueryList) | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function")
    return null;
  return window.matchMedia.bind(window);
}

function readMirroredPreference(
  storage: StorageLike | null,
  product: ProductThemeScope,
): ThemePreference {
  if (!storage) return { ...DEFAULT_THEME_PREFERENCE };
  try {
    const raw = storage.getItem(getAppearanceStorageKey(product));
    if (!raw) return { ...DEFAULT_THEME_PREFERENCE };
    return sanitizeThemePreference(JSON.parse(raw) as unknown);
  } catch {
    return { ...DEFAULT_THEME_PREFERENCE };
  }
}

function writeMirroredPreference(
  storage: StorageLike | null,
  product: ProductThemeScope,
  preference: ThemePreference,
): void {
  if (!storage) return;
  try {
    storage.setItem(getAppearanceStorageKey(product), JSON.stringify(preference));
  } catch {
    // Restricted storage degrades silently to in-memory state.
  }
}

let applicationEpoch = 0;
let themeReady = Promise.resolve();
export function whenThemeReady(): Promise<void> {
  return themeReady;
}

function applyThemeToRoot(): ResolvedThemeState {
  const resolved = resolveTheme(preferenceRef.value, systemSchemeRef.value);
  const root = activeRoot ?? resolveDefaultRoot();
  const epoch = ++applicationEpoch;
  if (root) {
    themeReady = loadThemeStyle(resolved.themeId)
      .then(() => {
        if (epoch !== applicationEpoch) return;
        root.setAttribute("data-product", productRef.value);
        root.setAttribute("data-color-scheme", resolved.scheme);
        root.setAttribute("data-theme", resolved.themeId);
      })
      .catch((error: unknown) =>
        console.error("Unable to load theme", resolved.themeId, error),
      );
  }
  return resolved;
}

function persistPreference(preference: ThemePreference): void {
  writeMirroredPreference(activeStorage, productRef.value, preference);
  if (!activePersistence) return;
  void activePersistence.save({ ...preference }).catch(() => undefined);
}

function commitPreference(next: ThemePreference, persist = true): void {
  mutationEpoch += 1;
  preferenceRef.value = sanitizeThemePreference(next);
  applyThemeToRoot();
  if (persist) {
    persistPreference(preferenceRef.value);
  } else {
    writeMirroredPreference(activeStorage, productRef.value, preferenceRef.value);
  }
}

export function initTheme(options: InitThemeOptions): InitThemeHandle {
  cleanupMediaListener?.();
  cleanupMediaListener = null;

  productRef.value = options.product;
  activeStorage =
    options.storage === undefined ? resolveDefaultStorage() : options.storage;
  activeRoot = options.root === undefined ? resolveDefaultRoot() : options.root;
  if (options.persistence !== undefined) {
    activePersistence = normalizePersistenceAdapter(options.persistence);
  }

  const matchMediaFn =
    options.matchMedia === undefined ? resolveDefaultMatchMedia() : options.matchMedia;
  if (matchMediaFn) {
    const mediaQuery = matchMediaFn(DARK_MEDIA_QUERY);
    systemSchemeRef.value = mediaQuery.matches ? "dark" : "light";
    const onChange = (event: MediaQueryListEvent) => {
      systemSchemeRef.value = event.matches ? "dark" : "light";
      applyThemeToRoot();
    };
    if (typeof mediaQuery.addEventListener === "function") {
      mediaQuery.addEventListener("change", onChange);
      cleanupMediaListener = () => {
        mediaQuery.removeEventListener("change", onChange);
      };
    } else if (typeof mediaQuery.addListener === "function") {
      mediaQuery.addListener(onChange);
      cleanupMediaListener = () => {
        mediaQuery.removeListener(onChange);
      };
    }
  } else {
    systemSchemeRef.value = "light";
  }

  preferenceRef.value = readMirroredPreference(activeStorage, options.product);
  applyThemeToRoot();

  return {
    get preference() {
      return { ...preferenceRef.value };
    },
    get resolved() {
      return resolveTheme(preferenceRef.value, systemSchemeRef.value);
    },
    dispose() {
      applicationEpoch++;
      cleanupMediaListener?.();
      cleanupMediaListener = null;
    },
  };
}

export async function hydrateTheme(
  adapter?: AppearancePersistenceAdapter | IAppearanceService,
): Promise<ThemePreference> {
  if (adapter !== undefined) {
    activePersistence = normalizePersistenceAdapter(adapter);
  }
  const persistence = activePersistence;
  if (!persistence) return { ...preferenceRef.value };

  const epochAtStart = mutationEpoch;
  try {
    const loaded = await persistence.load();
    if (loaded === null || loaded === undefined) {
      return { ...preferenceRef.value };
    }
    if (mutationEpoch !== epochAtStart) {
      // Preserve a newer user mutation made while backend hydration was in flight.
      return { ...preferenceRef.value };
    }
    preferenceRef.value = sanitizeThemePreference(loaded);
    applyThemeToRoot();
    writeMirroredPreference(activeStorage, productRef.value, preferenceRef.value);
    return { ...preferenceRef.value };
  } catch {
    return { ...preferenceRef.value };
  }
}

export function setThemePreference(next: Partial<ThemePreference>): void {
  commitPreference(
    sanitizeThemePreference({
      ...preferenceRef.value,
      ...next,
    }),
  );
}

export function setThemeMode(mode: ColorMode): void {
  setThemePreference({ mode });
}

export function setLightTheme(themeId: LightThemeId): void {
  if (!isValidThemeId(themeId, "light")) return;
  setThemePreference({ lightTheme: themeId });
}

export function setDarkTheme(themeId: DarkThemeId): void {
  if (!isValidThemeId(themeId, "dark")) return;
  setThemePreference({ darkTheme: themeId });
}

export function selectTheme(themeId: ThemeId): SelectThemeResult {
  const preset = getThemePreset(themeId);
  if (!preset) {
    return { appliedImmediately: false, savedForScheme: null };
  }
  const current = preferenceRef.value;
  if (preset.scheme === "light") {
    const nextMode: ColorMode = current.mode === "system" ? "system" : "light";
    commitPreference({
      ...current,
      mode: nextMode,
      lightTheme: preset.id as LightThemeId,
    });
  } else {
    const nextMode: ColorMode = current.mode === "system" ? "system" : "dark";
    commitPreference({
      ...current,
      mode: nextMode,
      darkTheme: preset.id as DarkThemeId,
    });
  }
  return {
    appliedImmediately: resolvedState.value.scheme === preset.scheme,
    savedForScheme: preset.scheme,
  };
}

export function resetTheme(): void {
  commitPreference({ ...DEFAULT_THEME_PREFERENCE });
}

export function disposeThemeRuntime(): void {
  applicationEpoch++;
  cleanupMediaListener?.();
  cleanupMediaListener = null;
  activeStorage = null;
  activeRoot = null;
  activePersistence = null;
  mutationEpoch = 0;
  productRef.value = "polyquota";
  preferenceRef.value = { ...DEFAULT_THEME_PREFERENCE };
  systemSchemeRef.value = "light";
}

export function useTheme(): ThemeComposable {
  return {
    product: readonly(productRef),
    preference: readonly(preferenceRef),
    systemScheme: readonly(systemSchemeRef),
    resolvedScheme: resolvedSchemeRef,
    activeThemeId: activeThemeIdRef,
    activePreset: activePresetRef,
    lightThemes: getThemesByScheme("light"),
    darkThemes: getThemesByScheme("dark"),
    allThemes: THEME_PRESETS,
    setMode: setThemeMode,
    setLightTheme,
    setDarkTheme,
    selectTheme,
    setPreference: setThemePreference,
    resetTheme,
    hydrateTheme,
  };
}
