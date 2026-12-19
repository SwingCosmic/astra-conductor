import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const polyquotaRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repositoryRoot = path.resolve(polyquotaRoot, "../..");
const sourceRoot = path.join(repositoryRoot, "docs", "common", "icon-design");
const iconRoot = path.join(polyquotaRoot, "assets", "icons");

interface IconManifest {
  icoSizes: number[];
  trayIcoSizes: number[];
  sources: Record<string, string>;
  outputs: Record<string, string>;
}

function sha256(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

function pngDimensions(filename: string): { width: number; height: number } {
  const png = readFileSync(path.join(iconRoot, filename));
  expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

function assertIcoSizes(filename: string, expectedSizes: readonly number[]): void {
  const ico = readFileSync(path.join(iconRoot, filename));
  expect(ico.readUInt16LE(0)).toBe(0);
  expect(ico.readUInt16LE(2)).toBe(1);
  const imageCount = ico.readUInt16LE(4);
  expect(imageCount).toBe(expectedSizes.length);
  const sizes = Array.from({ length: imageCount }, (_, index) => {
    const encoded = ico.readUInt8(6 + index * 16);
    return encoded === 0 ? 256 : encoded;
  });
  expect(sizes).toEqual(expectedSizes);
  for (let index = 0; index < imageCount; index += 1) {
    const size = sizes[index];
    const entry = 6 + index * 16;
    const length = ico.readUInt32LE(entry + 8);
    const offset = ico.readUInt32LE(entry + 12);
    const image = ico.subarray(offset, offset + length);
    if (size === 256) {
      expect(image.subarray(0, 8)).toEqual(
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      );
    } else {
      expect(image.readUInt32LE(0)).toBe(40);
      expect(image.readInt32LE(4)).toBe(size);
      expect(image.readInt32LE(8)).toBe(size * 2);
      expect(image.readUInt16LE(14)).toBe(32);
    }
  }
}

describe("PolyQuota icon assets", () => {
  it("keeps generated assets synchronized with the final SVG sources", () => {
    const manifest = JSON.parse(
      readFileSync(
        path.join(polyquotaRoot, "test", "fixtures", "icons-manifest.json"),
        "utf8",
      ),
    ) as IconManifest;
    expect(readdirSync(iconRoot).sort()).toEqual(Object.keys(manifest.outputs).sort());
    expect(manifest.icoSizes).toEqual([16, 20, 24, 32, 40, 48, 64, 256]);
    expect(manifest.trayIcoSizes).toEqual([16, 24, 32, 256]);
    for (const [relativeSource, expectedHash] of Object.entries(manifest.sources)) {
      expect(sha256(readFileSync(path.join(repositoryRoot, relativeSource)))).toBe(
        expectedHash,
      );
    }
    for (const [filename, expectedHash] of Object.entries(manifest.outputs)) {
      expect(sha256(readFileSync(path.join(iconRoot, filename)))).toBe(expectedHash);
    }
  });

  it("packages minimal Windows ICOs and Linux full-size PNGs without loose tray PNG bloat", () => {
    assertIcoSizes("polyquota.ico", [16, 20, 24, 32, 40, 48, 64, 256]);
    expect(pngDimensions("polyquota.png")).toEqual({ width: 256, height: 256 });

    for (const tone of ["green", "orange", "red", "unknown"]) {
      for (const polaritySuffix of ["", "-dark"]) {
        assertIcoSizes(`tray-${tone}${polaritySuffix}.ico`, [16, 24, 32, 256]);
        expect(pngDimensions(`polyquota-${tone}${polaritySuffix}.png`)).toEqual({
          width: 256,
          height: 256,
        });
      }
    }

    const files = readdirSync(iconRoot);
    expect(files.filter(file => /^tray-.*\.png$/i.test(file))).toEqual([]);
  });

  it("wires the generated assets into Electron and electron-builder", () => {
    const main = readFileSync(
      path.join(polyquotaRoot, "src/platform/electron/main.ts"),
      "utf8",
    );
    const builder = readFileSync(
      path.join(polyquotaRoot, "electron-builder.yml"),
      "utf8",
    );
    const packager = readFileSync(
      path.join(polyquotaRoot, "scripts", "package.mjs"),
      "utf8",
    );
    expect(main).toMatch(
      /icon:\s*loadProductIcon\(\s*process\.platform === "win32" \? "polyquota\.ico" : "polyquota\.png",?\s*\)/,
    );
    const generator = readFileSync(
      path.join(polyquotaRoot, "scripts", "generate-icons-electron.mjs"),
      "utf8",
    );
    expect(generator).toContain("SMALL_TRAY_SIZES.includes(size)");
    expect(generator).toContain("standardTray: true");
    expect(generator).toContain("outlined: true");
    expect(generator).toContain("resizeIcon(brandMaster, size)");
    expect(main).toContain("loadTrayStatusIcon");
    expect(main).toContain("resolveSystemTrayPolarity");
    expect(main).toContain('nativeTheme.on("updated", handleNativeThemeUpdated)');
    const chrome = readFileSync(
      path.join(polyquotaRoot, "src/platform/electron/quota-chrome.ts"),
      "utf8",
    );
    expect(chrome).toContain("shouldUseDarkColorsForSystemIntegratedUI");
    expect(chrome).toContain("tray-${tone}${polaritySegment}.ico");
    expect(chrome).toContain("polyquota-${tone}${polaritySegment}.png");
    expect(main).not.toContain("data:image/svg+xml");
    expect(builder).toContain("icon: assets/icons/polyquota.ico");
    expect(builder).toContain("installerIcon: assets/icons/polyquota.ico");
    expect(builder).toContain("uninstallerIcon: assets/icons/polyquota.ico");
    expect(builder).toContain("from: assets/icons");
    expect(packager).toContain('path.join(releaseRoot, "win-unpacked")');
    expect(packager).toContain(
      "await rm(unpackedOutput, { recursive: true, force: true })",
    );
  });

  it("uses small-icon pixel optimization for 16/24px and standard vector geometry for 32/256px", async () => {
    const {
      createSmallIconSvg,
      createStandardTrayIconSvg,
      SMALL_TRAY_SIZES,
      TRAY_ICO_SIZES,
    } = (await import(path.join(polyquotaRoot, "scripts", "small-icon.mjs"))) as {
      SMALL_TRAY_SIZES: number[];
      TRAY_ICO_SIZES: number[];
      createSmallIconSvg: (
        source: string,
        size: number,
        options?: { polarity?: string },
      ) => string;
      createStandardTrayIconSvg: (
        source: string,
        options?: { polarity?: string },
      ) => string;
    };
    expect(SMALL_TRAY_SIZES).toEqual([16, 24]);
    expect(TRAY_ICO_SIZES).toEqual([16, 24, 32, 256]);
    const polyquotaSource = readFileSync(path.join(sourceRoot, "polyquota.svg"), "utf8");
    expect(() => createSmallIconSvg(polyquotaSource, 32)).toThrow(RangeError);

    const lightStates = [
      ["green", ["#168C4B", "#168C4B", "#168C4B"]],
      ["orange", ["#FFFFFF", "#D97908", "#D97908"]],
      ["red", ["#FFFFFF", "#FFFFFF", "#DA304B"]],
      ["unknown", ["#6E7C8A", "#6E7C8A", "#6E7C8A"]],
    ] as const;
    const darkStates = [
      ["green", ["#34D399", "#34D399", "#34D399"]],
      ["orange", ["#263042", "#FBBF24", "#FBBF24"]],
      ["red", ["#263042", "#263042", "#F87171"]],
      ["unknown", ["#94A3B8", "#94A3B8", "#94A3B8"]],
    ] as const;

    for (const [polarity, states, expectedFrameColor] of [
      ["light", lightStates, "#2F7CF6"],
      ["dark", darkStates, "#7CB0FF"],
    ] as const) {
      for (const [tone, colors] of states) {
        const masterSvg = readFileSync(
          path.join(sourceRoot, `polyquota-${tone}.svg`),
          "utf8",
        );
        for (const size of SMALL_TRAY_SIZES) {
          const svg = createSmallIconSvg(masterSvg, size, { polarity });
          expect(svg).toContain('stroke-width="1"');
          const rects = [
            ...svg.matchAll(
              /<rect x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"([^>]*)\/>/g,
            ),
          ];
          const [outer, ...bars] = rects.map(match => ({
            x: Number(match[1]),
            y: Number(match[2]),
            width: Number(match[3]),
            height: Number(match[4]),
            attributes: match[5],
          }));
          const runs: { color: string; count: number }[] = [];
          for (const color of colors) {
            const previous = runs.at(-1);
            if (previous?.color === color) previous.count += 1;
            else runs.push({ color, count: 1 });
          }
          expect(bars).toHaveLength(runs.length);
          expect(outer.attributes).toContain(`fill="${expectedFrameColor}"`);
          expect(outer.attributes).toContain('data-border-width="1"');

          bars.forEach((bar, index) => {
            expect(bar.x - outer.x).toBe(1);
            expect(outer.width - bar.width).toBe(2);
            expect(bar.height).toBeGreaterThanOrEqual(1);
            expect(bar.attributes).not.toContain("rx=");
            expect(bar.attributes).toContain(`fill="${runs[index].color}"`);
            expect(bar.height).toBeCloseTo(((outer.height - 2) * runs[index].count) / 3);
            if (index > 0) {
              expect(bar.y - bars[index - 1].y - bars[index - 1].height).toBeCloseTo(0);
            }
          });
          expect(bars[0].y - outer.y).toBe(1);
          expect(
            outer.y + outer.height - bars.at(-1)!.y - bars.at(-1)!.height,
          ).toBeCloseTo(1);
        }

        // Larger sizes (32px+ in ICO and Linux 256px PNG) use the standard upgraded vector directly.
        const standardSvg = createStandardTrayIconSvg(masterSvg, { polarity });
        expect(standardSvg).toContain('viewBox="0 0 64 64"');
        expect(standardSvg).toContain(`stroke="${expectedFrameColor}"`);
        expect(standardSvg).toContain('stroke-width="2.8"');
        expect(standardSvg).not.toContain('data-border-width="1"');
        const barFills = [
          ...standardSvg.matchAll(/<rect[^>]+fill="(#[A-Fa-f0-9]+)"/g),
        ].map(match => match[1]);
        expect(barFills).toEqual(colors);
      }
    }

    // Product family review sheet stays synchronized with the upgraded palette and 16-24px small scope.
    const reviewSvg = readFileSync(
      path.join(sourceRoot, "product-family-review.svg"),
      "utf8",
    );
    expect(reviewSvg).toContain("#2F7CF6");
    expect(reviewSvg).toContain("#9366FF");
    expect(reviewSvg).not.toContain("#164BDD");
    expect(reviewSvg).not.toContain("#6423D9");
    expect(reviewSvg).toContain('id="polyquotaSmall16"');
    expect(reviewSvg).toContain('id="polyquotaSmall20"');
    expect(reviewSvg).toContain('id="polyquotaSmall24"');
    expect(reviewSvg).not.toContain("Small32");
    expect(reviewSvg).toContain(
      'href="#polyquota" x="324" y="982" width="32" height="32"',
    );
    expect(reviewSvg).toContain(
      'href="#polyquotaWhite" x="850" y="982" width="32" height="32"',
    );
  });
});
