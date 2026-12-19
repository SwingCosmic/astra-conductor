import { app, BrowserWindow } from "electron";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

// Keep the approved pure vector SVG unchanged; rasterize it with the bundled Chromium renderer.
const source = new URL(
  "../../../docs/common/icon-design/graphagent.svg",
  import.meta.url,
);
const output = new URL("../assets/icons/", import.meta.url);
const sizes = [16, 20, 24, 32, 40, 48, 64, 256];

// 0.25px @24px anti-aliased light-tinted outline underlay for small .ico frames (16-32px).
function createOutlinedSmallSvg(pureSvgText, strokePxAt24 = 0.25) {
  const color = pureSvgText.match(/stroke="(#[A-Fa-f0-9]+)"/)?.[1] ?? "#9366FF";
  const halo = "#E7DDFF";
  const h = (strokePxAt24 * 64) / 24;
  const scale = h > 0.01 ? Math.max(0.92, 1 - h / 32) : 1;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 64 64">
  <g transform="translate(32 32) scale(${scale.toFixed(3)}) translate(-32 -32)">
    <g opacity="0.9">
      <g fill="none" stroke="${halo}" stroke-width="${(3 + h * 2).toFixed(2)}" stroke-linecap="round" stroke-linejoin="round">
        <path d="M44.75 56.02 8.63 39.53 35.26 7.98 55.37 30.86 50.06 43.44"/>
      </g>
      <g fill="${halo}">
        <circle cx="35.26" cy="7.98" r="${(6.2 + h).toFixed(2)}"/>
        <circle cx="55.37" cy="30.86" r="${(6.2 + h).toFixed(2)}"/>
        <circle cx="44.75" cy="56.02" r="${(6.2 + h).toFixed(2)}"/>
        <circle cx="8.63" cy="39.53" r="${(6.2 + h).toFixed(2)}"/>
        <path stroke="${halo}" stroke-width="${(h * 1.9).toFixed(2)}" stroke-linejoin="round" d="M36 23.1C37.15 28.95 40.65 32.45 46.5 33.6C40.65 34.75 37.15 38.25 36 44.1C34.85 38.25 31.35 34.75 25.5 33.6C31.35 32.45 34.85 28.95 36 23.1Z"/>
      </g>
    </g>
    <g fill="none" stroke="${color}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
      <path d="M44.75 56.02 8.63 39.53 35.26 7.98 55.37 30.86 50.06 43.44"/>
    </g>
    <g fill="${color}">
      <circle cx="35.26" cy="7.98" r="6.2"/>
      <circle cx="55.37" cy="30.86" r="6.2"/>
      <circle cx="44.75" cy="56.02" r="6.2"/>
      <circle cx="8.63" cy="39.53" r="6.2"/>
      <path d="M36 23.1C37.15 28.95 40.65 32.45 46.5 33.6C40.65 34.75 37.15 38.25 36 44.1C34.85 38.25 31.35 34.75 25.5 33.6C31.35 32.45 34.85 28.95 36 23.1Z"/>
    </g>
  </g>
</svg>\n`;
}

function createDib(size, rgba) {
  const pixelBytes = size * size * 4;
  const maskStride = Math.ceil(size / 32) * 4;
  const dib = Buffer.alloc(40 + pixelBytes + maskStride * size);
  dib.writeUInt32LE(40, 0);
  dib.writeInt32LE(size, 4);
  dib.writeInt32LE(size * 2, 8);
  dib.writeUInt16LE(1, 12);
  dib.writeUInt16LE(32, 14);
  dib.writeUInt32LE(pixelBytes, 20);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const from = (y * size + x) * 4;
      const bottomY = size - y - 1;
      const to = 40 + (bottomY * size + x) * 4;
      dib[to] = rgba[from + 2];
      dib[to + 1] = rgba[from + 1];
      dib[to + 2] = rgba[from];
      dib[to + 3] = rgba[from + 3];
      if (rgba[from + 3] === 0) {
        dib[40 + pixelBytes + bottomY * maskStride + Math.floor(x / 8)] |= 0x80 >> x % 8;
      }
    }
  }
  return dib;
}

async function generate() {
  const svg = await readFile(source);
  const outlinedSvg = Buffer.from(
    createOutlinedSmallSvg(svg.toString("utf8"), 0.25),
    "utf8",
  );
  await mkdir(output, { recursive: true });
  const window = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  try {
    await window.loadURL("data:text/html,<html></html>");
    const rendered = await window.webContents.executeJavaScript(`(async () => {
      const pureImage = new Image();
      pureImage.src = ${JSON.stringify(`data:image/svg+xml;base64,${svg.toString("base64")}`)};
      const smallImage = new Image();
      smallImage.src = ${JSON.stringify(`data:image/svg+xml;base64,${outlinedSvg.toString("base64")}`)};
      await Promise.all([pureImage.decode(), smallImage.decode()]);
      return ${JSON.stringify(sizes)}.map(size => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = size;
        const context = canvas.getContext("2d");
        context.drawImage(size <= 32 ? smallImage : pureImage, 0, 0, size, size);
        return {
          size,
          png: canvas.toDataURL("image/png").split(",")[1],
          rgba: Array.from(context.getImageData(0, 0, size, size).data),
        };
      });
    })()`);
    const header = Buffer.alloc(6 + sizes.length * 16);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(sizes.length, 4);
    const images = [];
    let offset = header.length;
    for (const [index, { size, png, rgba }] of rendered.entries()) {
      if (!rgba.some((value, i) => i % 4 === 3 && value > 0)) {
        throw new Error(`Empty ${size}px icon`);
      }
      const data = size === 256 ? Buffer.from(png, "base64") : createDib(size, rgba);
      const entry = 6 + index * 16;
      header[entry] = header[entry + 1] = size === 256 ? 0 : size;
      header.writeUInt16LE(1, entry + 4);
      header.writeUInt16LE(32, entry + 6);
      header.writeUInt32LE(data.length, entry + 8);
      header.writeUInt32LE(offset, entry + 12);
      images.push(data);
      offset += data.length;
      if (size === 256) await writeFile(new URL("graphagent.png", output), data);
    }
    await writeFile(
      new URL("graphagent.ico", output),
      Buffer.concat([header, ...images]),
    );
    await writeFile(new URL("graphagent.svg", output), svg);
    console.log(`Generated GraphAgent icons in ${fileURLToPath(output)}`);
  } finally {
    window.destroy();
  }
}

app.disableHardwareAcceleration();
app
  .whenReady()
  .then(generate)
  .then(() => app.quit())
  .catch(error => {
    console.error(error);
    app.exit(1);
  });
