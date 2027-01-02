import { ref, watchEffect } from "vue";

export type ThemeMode = "dark" | "light";

const STORAGE_KEY = "astra-website-theme";

function readInitialTheme(): ThemeMode {
  if (typeof window === "undefined") {
    return "dark";
  }
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved === "light" || saved === "dark") {
      return saved;
    }
  } catch {
    // Ignore restricted storage environments.
  }
  return "dark";
}

const theme = ref<ThemeMode>(readInitialTheme());

export function useTheme() {
  watchEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.setAttribute("data-theme", theme.value);
    }
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(STORAGE_KEY, theme.value);
      } catch {
        // Ignore storage write errors.
      }
    }
  });

  function toggleTheme(): void {
    theme.value = theme.value === "dark" ? "light" : "dark";
  }

  function setTheme(mode: ThemeMode): void {
    theme.value = mode;
  }

  return {
    theme,
    toggleTheme,
    setTheme,
  };
}
