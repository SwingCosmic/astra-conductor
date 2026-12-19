import {
  DEFAULT_APPEARANCE_PREFERENCE,
  parseAppearancePreference,
  type AppearanceColorMode,
  type AppearancePreference,
} from "@astra-conductor/contract/common";
import type { SettingsRepository } from "./ports.js";

export const APPEARANCE_SETTING_KEY = "appearance";

const validModes: readonly AppearanceColorMode[] = ["system", "light", "dark"];
const themeSlugPattern = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function normalizeStoredAppearancePreference(
  value: unknown,
): AppearancePreference {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ...DEFAULT_APPEARANCE_PREFERENCE };
  }
  const record = value as Record<string, unknown>;
  const mode =
    typeof record.mode === "string" &&
    validModes.includes(record.mode as AppearanceColorMode)
      ? (record.mode as AppearanceColorMode)
      : DEFAULT_APPEARANCE_PREFERENCE.mode;
  const lightTheme =
    typeof record.lightTheme === "string" && themeSlugPattern.test(record.lightTheme)
      ? record.lightTheme
      : DEFAULT_APPEARANCE_PREFERENCE.lightTheme;
  const darkTheme =
    typeof record.darkTheme === "string" && themeSlugPattern.test(record.darkTheme)
      ? record.darkTheme
      : DEFAULT_APPEARANCE_PREFERENCE.darkTheme;
  return { mode, lightTheme, darkTheme };
}

export function readAppearancePreference(
  settings: SettingsRepository,
): AppearancePreference {
  return normalizeStoredAppearancePreference(settings.get(APPEARANCE_SETTING_KEY));
}

export interface AppearanceServiceOptions {
  settings: SettingsRepository;
  now?: () => Date;
  onChanged?: (preference: AppearancePreference) => void;
}

export class AppearanceService {
  private readonly settings: SettingsRepository;
  private readonly now: () => Date;
  private readonly listeners = new Set<(preference: AppearancePreference) => void>();

  constructor(options: AppearanceServiceOptions) {
    this.settings = options.settings;
    this.now = options.now ?? (() => new Date());
    if (options.onChanged) this.listeners.add(options.onChanged);
  }

  getPreference(): AppearancePreference {
    return readAppearancePreference(this.settings);
  }

  savePreference(input: unknown): AppearancePreference {
    const preference = parseAppearancePreference(input);
    this.settings.save(
      APPEARANCE_SETTING_KEY,
      {
        mode: preference.mode,
        lightTheme: preference.lightTheme,
        darkTheme: preference.darkTheme,
      },
      this.now().toISOString(),
    );
    for (const listener of this.listeners) {
      listener({ ...preference });
    }
    return { ...preference };
  }

  onChanged(listener: (preference: AppearancePreference) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
