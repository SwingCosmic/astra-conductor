import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { DEFAULT_APPEARANCE_PREFERENCE } from "@astra-conductor/contract/common";
import {
  APPEARANCE_SETTING_KEY,
  AppearanceService,
  MemoryStorage,
  SelectedBusinessStorage,
} from "../src/internal.js";
import { createAppearanceRoutes, installCommonMiddleware } from "../src/http/index.js";

function createTestApp(service: AppearanceService): Hono {
  const app = new Hono();
  installCommonMiddleware(app);
  app.route("/", createAppearanceRoutes(service));
  return app;
}

describe("appearance preference persistence and HTTP routes", () => {
  it("reads default preference, persists saves to profile settings across restarts, and notifies listeners", async () => {
    const profileStorage = new MemoryStorage();
    const sharedStorage = new MemoryStorage();
    const business = new SelectedBusinessStorage(profileStorage, () => sharedStorage);
    // Switch active business storage to shared to prove appearance always lives in profile settings.
    business.selectShared({ vaultDirectory: "C:/shared", clientId: "client-1" });

    const onChanged = vi.fn();
    const service = new AppearanceService({
      settings: business.settings,
      now: () => new Date("2026-12-04T00:00:00.000Z"),
      onChanged,
    });
    const app = createTestApp(service);

    const initial = await app.request("/api/v1/appearance");
    expect(initial.status).toBe(200);
    expect(await initial.json()).toEqual({
      ok: true,
      value: DEFAULT_APPEARANCE_PREFERENCE,
    });

    const saved = await app.request("/api/v1/appearance", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "dark",
        lightTheme: "vscode-light-plus",
        darkTheme: "vscode-dark-plus",
      }),
    });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({
      ok: true,
      value: {
        mode: "dark",
        lightTheme: "vscode-light-plus",
        darkTheme: "vscode-dark-plus",
      },
    });
    expect(onChanged).toHaveBeenCalledWith({
      mode: "dark",
      lightTheme: "vscode-light-plus",
      darkTheme: "vscode-dark-plus",
    });

    // Stored in profile storage, not the shared vault projection
    expect(profileStorage.settings.get(APPEARANCE_SETTING_KEY)).toEqual({
      mode: "dark",
      lightTheme: "vscode-light-plus",
      darkTheme: "vscode-dark-plus",
    });
    expect(sharedStorage.settings.get(APPEARANCE_SETTING_KEY)).toBeNull();

    // Recreating service on same profile storage preserves saved preference (restart durability)
    const restarted = new AppearanceService({ settings: profileStorage.settings });
    expect(restarted.getPreference()).toEqual({
      mode: "dark",
      lightTheme: "vscode-light-plus",
      darkTheme: "vscode-dark-plus",
    });
  });

  it("rejects malformed payloads with 400 validation error and tolerates corrupted stored records on read", async () => {
    const storage = new MemoryStorage();
    const service = new AppearanceService({ settings: storage.settings });
    const app = createTestApp(service);

    for (const payload of [
      { mode: "auto", lightTheme: "default-light", darkTheme: "default-dark" },
      { mode: "light", lightTheme: "Invalid_Theme", darkTheme: "default-dark" },
      { mode: "dark", lightTheme: "default-light", darkTheme: "" },
      {
        mode: "dark",
        lightTheme: "default-light",
        darkTheme: "default-dark",
        extra: true,
      },
    ]) {
      const response = await app.request("/api/v1/appearance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        ok: false,
        error: { code: "validation" },
      });
    }

    // Corrupted partial stored value falls back per-field without throwing
    storage.settings.save(APPEARANCE_SETTING_KEY, {
      mode: "broken",
      lightTheme: "vscode-light-plus",
      darkTheme: "BAD THEME!",
    });
    const recovered = await app.request("/api/v1/appearance");
    expect(recovered.status).toBe(200);
    expect(await recovered.json()).toEqual({
      ok: true,
      value: {
        mode: "system",
        lightTheme: "vscode-light-plus",
        darkTheme: "default-dark",
      },
    });
  });
});
