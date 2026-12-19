import { describe, expect, it } from "vitest";
import { publicAssetPath } from "../src/public-assets";

describe("public asset paths", () => {
  it("starts at the Vite base and normalizes relative segments", () => {
    expect(publicAssetPath("/images/./providers/../logo.png", "./")).toBe(
      "./images/logo.png",
    );
    expect(publicAssetPath("fonts\\app.woff2?v=1", "/polyquota/")).toBe(
      "/polyquota/fonts/app.woff2?v=1",
    );
  });

  it("rejects external URLs and paths escaping the public root", () => {
    expect(() => publicAssetPath("https://example.test/logo.png", "./")).toThrow(
      "must be relative",
    );
    expect(() => publicAssetPath("../secret.txt", "./")).toThrow("cannot escape");
  });
});
