export type AppearanceColorMode = "system" | "light" | "dark";

export interface AppearancePreference {
  mode: AppearanceColorMode;
  lightTheme: string;
  darkTheme: string;
}

export const DEFAULT_APPEARANCE_PREFERENCE: Readonly<AppearancePreference> =
  Object.freeze({
    mode: "system",
    lightTheme: "default-light",
    darkTheme: "default-dark",
  });
