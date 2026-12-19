import { app, BrowserWindow, nativeImage } from "electron";
import {
  createOutlinedAppIconSvg,
  createSmallIconSvg,
  createStandardTrayIconSvg,
  SMALL_TRAY_SIZES,
  TRAY_ICO_SIZES,
} from "./small-icon.mjs";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const polyquotaRoot = path.resolve(scriptDir, "..");
const repositoryRoot = path.resolve(polyquotaRoot, "../..");
const sourceRoot = path.join(repositoryRoot, "docs", "common", "icon-design");
const outputRoot = path.join(polyquotaRoot, "assets", "icons");
const icoSizes = [16, 20, 24, 32, 40, 48, 64, 256];
const trayTones = ["green", "orange", "red", "unknown"];

app.disableHardwareAcceleration();
app.commandLine.appendSwitch("force-device-scale-factor", "1");

function pngDimensions(buffer) {
  if (buffer.length < 24 || buffer.toString("ascii", 1, 4) !== "PNG") {
    throw new Error("Generated icon is not a PNG image");
  }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function createDibIconImage(size, bitmap) {
  const pixelBytes = size * size * 4;
  if (bitmap.length !== pixelBytes) {
    throw new Error(`Unexpected ${size}px bitmap size: ${bitmap.length}`);
  }
  const maskStride = Math.ceil(size / 32) * 4;
  const maskBytes = maskStride * size;
  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8);
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  header.writeUInt32LE(0, 16);
  header.writeUInt32LE(pixelBytes, 20);

  const pixels = Buffer.alloc(pixelBytes);
  const mask = Buffer.alloc(maskBytes);
  for (let sourceY = 0; sourceY < size; sourceY += 1) {
    const targetY = size - sourceY - 1;
    const sourceOffset = sourceY * size * 4;
    const targetOffset = targetY * size * 4;
    for (let x = 0; x < size; x += 1) {
      const sourceIndex = sourceOffset + x * 4;
      const targetIndex = targetOffset + x * 4;
      const alpha = bitmap[sourceIndex + 3];
      if (alpha === 0) {
        mask[targetY * maskStride + Math.floor(x / 8)] |= 0x80 >> x % 8;
        continue;
      }
      if (alpha === 255) {
        bitmap.copy(pixels, targetIndex, sourceIndex, sourceIndex + 4);
        continue;
      }
      pixels[targetIndex] = Math.min(
        255,
        Math.round((bitmap[sourceIndex] * 255) / alpha),
      );
      pixels[targetIndex + 1] = Math.min(
        255,
        Math.round((bitmap[sourceIndex + 1] * 255) / alpha),
      );
      pixels[targetIndex + 2] = Math.min(
        255,
        Math.round((bitmap[sourceIndex + 2] * 255) / alpha),
      );
      pixels[targetIndex + 3] = alpha;
    }
  }
  return Buffer.concat([header, pixels, mask]);
}

function createIco(images) {
  const headerSize = 6 + images.length * 16;
  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = headerSize;
  images.forEach(({ size, buffer }, index) => {
    const entry = 6 + index * 16;
    header.writeUInt8(size === 256 ? 0 : size, entry);
    header.writeUInt8(size === 256 ? 0 : size, entry + 1);
    header.writeUInt8(0, entry + 2);
    header.writeUInt8(0, entry + 3);
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(buffer.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += buffer.length;
  });
  return Buffer.concat([header, ...images.map(({ buffer }) => buffer)]);
}

function resizeIcon(png, size) {
  const image = nativeImage.createFromBuffer(png).resize({
    width: size,
    height: size,
    quality: "best",
  });
  const outPng = image.toPNG();
  const dimensions = pngDimensions(outPng);
  if (dimensions.width !== size || dimensions.height !== size) {
    throw new Error(
      `Unexpected resized icon size: ${dimensions.width}x${dimensions.height}`,
    );
  }
  const bitmap = image.toBitmap();
  if (bitmap.length !== size * size * 4) {
    throw new Error(`Unexpected ${size}px bitmap size: ${bitmap.length}`);
  }
  return { png: outPng, bitmap };
}

async function renderSvgContent(window, svg, label, size, options = {}) {
  const height = options.height ?? size;
  const transparent = options.transparent ?? true;
  const imageUrl = `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
  const html = [
    "<!doctype html>",
    '<html><head><meta charset="utf-8"><style>',
    `html,body{margin:0;width:${size}px;height:${height}px;overflow:hidden;background:transparent}`,
    `img{display:block;width:${size}px;height:${height}px}`,
    "</style></head>",
    `<body><img src="${imageUrl}"></body></html>`,
  ].join("");
  await window.loadURL(`data:text/html;base64,${Buffer.from(html).toString("base64")}`);
  await window.webContents.executeJavaScript(
    "Promise.all([...document.images].map((image) => image.decode()))",
  );
  await delay(25);
  let image;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      image = await window.webContents.capturePage(
        { x: 0, y: 0, width: size, height },
        { stayHidden: true, stayAwake: true },
      );
      break;
    } catch (error) {
      if (attempt === 3) throw error;
      await delay(75 * attempt);
    }
  }
  if (!image) throw new Error(`Unable to render ${label} at ${size}px`);
  const png = image.toPNG();
  const dimensions = pngDimensions(png);
  if (dimensions.width !== size || dimensions.height !== height) {
    throw new Error(`Unexpected ${label} size: ${dimensions.width}x${dimensions.height}`);
  }
  const bitmap = image.toBitmap();
  let transparentPixels = 0;
  let visiblePixels = 0;
  for (let index = 3; index < bitmap.length; index += 4) {
    const alpha = bitmap[index];
    if (alpha === 0) transparentPixels += 1;
    if (alpha > 0) visiblePixels += 1;
  }
  if ((transparent && transparentPixels === 0) || visiblePixels === 0) {
    throw new Error(`${label} did not retain a transparent background`);
  }
  return { png, bitmap };
}

async function renderSvg(window, source, size, options = {}) {
  const original = await readFile(source, "utf8");
  const svg = options.small
    ? createSmallIconSvg(original, size, { polarity: options.polarity })
    : options.standardTray
      ? createStandardTrayIconSvg(original, { polarity: options.polarity })
      : options.outlined
        ? createOutlinedAppIconSvg(original, options.strokePxAt24 ?? 0.25)
        : original;
  return renderSvgContent(window, svg, path.basename(source), size, options);
}

async function generate() {
  await mkdir(outputRoot, { recursive: true });
  const window = new BrowserWindow({
    show: false,
    width: 256,
    height: 256,
    useContentSize: true,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const manifest = { sources: {}, outputs: {} };
  try {
    for (const source of [
      path.join(scriptDir, "small-icon.mjs"),
      path.join(sourceRoot, "polyquota-white.svg"),
    ]) {
      manifest.sources[path.relative(repositoryRoot, source).replaceAll("\\", "/")] =
        createHash("sha256")
          .update(await readFile(source))
          .digest("hex");
    }

    // 1. Static product app icons: polyquota.svg, polyquota.png (256px), polyquota.ico.
    const brandSource = path.join(sourceRoot, "polyquota.svg");
    const brandSourceContent = await readFile(brandSource);
    manifest.sources[path.relative(repositoryRoot, brandSource).replaceAll("\\", "/")] =
      createHash("sha256").update(brandSourceContent).digest("hex");
    await writeFile(path.join(outputRoot, "polyquota.svg"), brandSourceContent);
    manifest.outputs["polyquota.svg"] = createHash("sha256")
      .update(brandSourceContent)
      .digest("hex");
    const { png: brandMaster } = await renderSvg(window, brandSource, 256);
    await writeFile(path.join(outputRoot, "polyquota.png"), brandMaster);
    manifest.outputs["polyquota.png"] = createHash("sha256")
      .update(brandMaster)
      .digest("hex");

    const appIcoImages = [];
    for (const size of icoSizes) {
      if (size <= 32) {
        // Small .ico frames (16-32px): 0.25px @24 fine light outline over upgraded pure vector.
        const rendered = await renderSvg(window, brandSource, size, {
          outlined: true,
          strokePxAt24: 0.25,
        });
        appIcoImages.push({
          size,
          buffer: createDibIconImage(size, rendered.bitmap),
        });
      } else {
        // Large .ico frames (40-256px): pure upgraded vector directly without background or shadow.
        const rendered =
          size === 256 ? { png: brandMaster } : resizeIcon(brandMaster, size);
        appIcoImages.push({
          size,
          buffer: size === 256 ? rendered.png : createDibIconImage(size, rendered.bitmap),
        });
      }
    }
    const appIco = createIco(appIcoImages);
    await writeFile(path.join(outputRoot, "polyquota.ico"), appIco);
    manifest.outputs["polyquota.ico"] = createHash("sha256").update(appIco).digest("hex");

    // 2. Dynamic quota tray assets for the 4 runtime tones (green / orange / red / unknown):
    //    - Full-size 256px PNGs (polyquota-{tone}{,-dark}.png) for Linux tray & high-res usage.
    //    - Multi-size ICOs (tray-{tone}{,-dark}.ico) for Windows tray:
    //      16px & 24px use small-icon pixel optimization; 32px & 256px use the full-size vector.
    for (const tone of trayTones) {
      const source = path.join(sourceRoot, `polyquota-${tone}.svg`);
      const sourceContent = await readFile(source);
      manifest.sources[path.relative(repositoryRoot, source).replaceAll("\\", "/")] =
        createHash("sha256").update(sourceContent).digest("hex");

      for (const polarity of ["light", "dark"]) {
        const polaritySuffix = polarity === "dark" ? "-dark" : "";
        const { png: fullMaster } = await renderSvg(window, source, 256, {
          standardTray: true,
          polarity,
        });
        const pngName = `polyquota-${tone}${polaritySuffix}.png`;
        await writeFile(path.join(outputRoot, pngName), fullMaster);
        manifest.outputs[pngName] = createHash("sha256").update(fullMaster).digest("hex");

        const trayIcoImages = [];
        for (const size of TRAY_ICO_SIZES) {
          if (SMALL_TRAY_SIZES.includes(size)) {
            const rendered = await renderSvg(window, source, size, {
              small: true,
              polarity,
            });
            trayIcoImages.push({
              size,
              buffer: createDibIconImage(size, rendered.bitmap),
            });
          } else if (size === 256) {
            trayIcoImages.push({ size, buffer: fullMaster });
          } else {
            const rendered = resizeIcon(fullMaster, size);
            trayIcoImages.push({
              size,
              buffer: createDibIconImage(size, rendered.bitmap),
            });
          }
        }
        const trayIco = createIco(trayIcoImages);
        const icoName = `tray-${tone}${polaritySuffix}.ico`;
        await writeFile(path.join(outputRoot, icoName), trayIco);
        manifest.outputs[icoName] = createHash("sha256").update(trayIco).digest("hex");
      }
    }

    // Remove stale files from previous icon layouts so assets/icons stays minimal and exact.
    const expectedOutputs = new Set(Object.keys(manifest.outputs));
    for (const existing of await readdir(outputRoot)) {
      if (!expectedOutputs.has(existing)) {
        await rm(path.join(outputRoot, existing), { force: true });
      }
    }

    const formatArray = (key, values) => ({
      expanded: `"${key}": [\n${values.map(size => `    ${size}`).join(",\n")}\n  ]`,
      compact: `"${key}": [${values.join(", ")}]`,
    });
    const appSizesFmt = formatArray("icoSizes", icoSizes);
    const traySizesFmt = formatArray("trayIcoSizes", TRAY_ICO_SIZES);
    const manifestJson = JSON.stringify(
      { icoSizes, trayIcoSizes: TRAY_ICO_SIZES, ...manifest },
      null,
      2,
    )
      .replace(appSizesFmt.expanded, appSizesFmt.compact)
      .replace(traySizesFmt.expanded, traySizesFmt.compact);
    const fixtureRoot = path.join(polyquotaRoot, "test", "fixtures");
    await mkdir(fixtureRoot, { recursive: true });
    await writeFile(path.join(fixtureRoot, "icons-manifest.json"), `${manifestJson}\n`);
  } finally {
    window.destroy();
  }
}

app
  .whenReady()
  .then(generate)
  .then(() => {
    console.log(`Generated PolyQuota icons in ${outputRoot}`);
    app.quit();
  })
  .catch(error => {
    console.error(error instanceof Error ? (error.stack ?? error.message) : error);
    app.exit(1);
  });
