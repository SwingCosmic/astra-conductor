import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { temporaryDirectory, cipher, fixture } from "../helpers/graph-server.js";

describe("appearance preferences", () => {
  it("persists appearance preferences in app-settings.json across restarts", async () => {
    const directory = await temporaryDirectory();
    const first = await fixture(directory, cipher());
    const initial = await first.app.request("/api/v1/appearance");
    expect(initial.status).toBe(200);
    expect(await initial.json()).toEqual({
      ok: true,
      value: { mode: "system", lightTheme: "default-light", darkTheme: "default-dark" },
    });

    const saved = await first.app.request("/api/v1/appearance", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode: "light",
        lightTheme: "vscode-light-plus",
        darkTheme: "vscode-dark-plus",
      }),
    });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({
      ok: true,
      value: {
        mode: "light",
        lightTheme: "vscode-light-plus",
        darkTheme: "vscode-dark-plus",
      },
    });

    const rawSettings = JSON.parse(
      await readFile(path.join(directory, "app-settings.json"), "utf8"),
    );
    expect(rawSettings.settings).toContainEqual([
      "appearance",
      {
        mode: "light",
        lightTheme: "vscode-light-plus",
        darkTheme: "vscode-dark-plus",
      },
    ]);

    await first.services.stop();
    const second = await fixture(directory, cipher());
    const reloaded = await second.app.request("/api/v1/appearance");
    expect(reloaded.status).toBe(200);
    expect(await reloaded.json()).toEqual({
      ok: true,
      value: {
        mode: "light",
        lightTheme: "vscode-light-plus",
        darkTheme: "vscode-dark-plus",
      },
    });
  });
});
