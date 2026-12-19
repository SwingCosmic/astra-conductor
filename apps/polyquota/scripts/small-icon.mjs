export const SMALL_TRAY_SIZES = [16, 24];
export const TRAY_ICO_SIZES = [16, 24, 32, 256];

const DARK_BAR_COLOR_MAP = {
  "#168C4B": "#34D399",
  "#D97908": "#FBBF24",
  "#DA304B": "#F87171",
  "#6E7C8A": "#94A3B8",
  "#FFFFFF": "#263042",
};

// Geometry is expressed in output pixels, so margins do not shrink with the icon.
// Small-icon pixel optimization applies strictly to 16-24px; 32px+ uses the standard vector.
export function createSmallIconSvg(source, size, options = {}) {
  if (!Number.isInteger(size) || size < 16 || size > 24) {
    throw new RangeError("Small icons support integer sizes from 16 to 24 pixels");
  }
  const polarity = options.polarity === "dark" ? "dark" : "light";
  const lightColor = source.match(/stroke="(#[A-Fa-f0-9]+)"/)[1];
  const rawColors = [...source.matchAll(/<rect[^>]+fill="(#[A-Fa-f0-9]+)"/g)].map(
    match => match[1],
  );
  const color = polarity === "dark" ? "#7CB0FF" : lightColor;
  const isDefaultAllWhite =
    rawColors.length > 0 && rawColors.every(fill => fill.toUpperCase() === "#FFFFFF");
  const colors =
    polarity === "dark"
      ? rawColors.map(fill => {
          const upper = fill.toUpperCase();
          if (isDefaultAllWhite) return "#FFFFFF";
          return DARK_BAR_COLOR_MAP[upper] ?? fill;
        })
      : rawColors;
  const scale = size / 64;
  const side = Math.round(size / 2);
  const x = Math.floor((size - side) / 2);
  const y = Math.round(34.679 * scale - side / 2);
  // The one-pixel outer shell is the border; fills touch its inner edge with no padding.
  const barHeight = (side - 2) / 3;
  const bars = [0, 1, 2].map(index => ({
    x: x + 1,
    y: y + 1 + index * barHeight,
    width: side - 2,
    height: barHeight,
  }));
  // Merge adjacent equal colors into one shape to avoid antialias seams.
  const runs = [];
  for (const [index, fill] of colors.entries()) {
    const previous = runs.at(-1);
    if (previous?.fill === fill) {
      previous.height += barHeight;
    } else {
      runs.push({ ...bars[index], fill });
    }
  }
  const rect = (bar, fill) =>
    `<rect x="${bar.x}" y="${bar.y}" width="${bar.width}" height="${bar.height}" fill="${fill}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <defs><mask id="card"><rect width="${size}" height="${size}" fill="white"/>${colors.length ? "" : rect({ ...bars[0], height: side - 2 }, "black")}</mask></defs>
  <g mask="url(#card)">
  <g fill="none" stroke="${color}" stroke-width="1" stroke-linecap="round">
    <circle cx="${size / 2}" cy="${34.679 * scale}" r="${25.992 * scale}"/>
    <path d="M${size / 2} ${8.687 * scale}V${34.679 * scale}M${9.4907 * scale} ${47.675 * scale} ${size / 2} ${34.679 * scale}M${54.5093 * scale} ${47.675 * scale} ${size / 2} ${34.679 * scale}"/>
  </g>
  <g fill="${color}">
    <circle cx="${size / 2}" cy="${8.687 * scale}" r="${5.2 * scale}"/>
    <circle cx="${9.4907 * scale}" cy="${47.675 * scale}" r="${5.2 * scale}"/>
    <circle cx="${54.5093 * scale}" cy="${47.675 * scale}" r="${5.2 * scale}"/>
    <rect x="${x}" y="${y}" width="${side}" height="${side}" rx="1" fill="${color}" data-border-width="1"/>
  </g>
  </g>
${colors.length ? runs.map(bar => rect(bar, bar.fill)).join("\n  ") : ""}
</svg>\n`;
}

// Standard tray variant for sizes outside small-icon optimization (e.g. 32px at 200% DPI).
// Preserves the full upgraded pure vector geometry and adapts only colors for dark taskbars.
export function createStandardTrayIconSvg(source, options = {}) {
  const polarity = options.polarity === "dark" ? "dark" : "light";
  if (polarity === "light") {
    return source;
  }
  const lightColor = source.match(/stroke="(#[A-Fa-f0-9]+)"/)[1];
  const rawColors = [...source.matchAll(/<rect[^>]+fill="(#[A-Fa-f0-9]+)"/g)].map(
    match => match[1],
  );
  const isDefaultAllWhite =
    rawColors.length > 0 && rawColors.every(fill => fill.toUpperCase() === "#FFFFFF");

  let adapted = source.replaceAll(lightColor, "#7CB0FF");
  if (!isDefaultAllWhite) {
    adapted = adapted.replace(/<path fill="#FFFFFF"/g, '<path fill="#141923"');
    adapted = adapted.replace(
      /<rect([^>]+)fill="(#[A-Fa-f0-9]+)"/g,
      (_match, attrs, fill) => {
        const mapped = DARK_BAR_COLOR_MAP[fill.toUpperCase()] ?? fill;
        return `<rect${attrs}fill="${mapped}"`;
      },
    );
  }
  return adapted;
}

// 0.25px @24px anti-aliased light-tinted outline underlay for small .ico frames (16-32px).
export function createOutlinedAppIconSvg(source, strokePxAt24 = 0.25) {
  const color = source.match(/stroke="(#[A-Fa-f0-9]+)"/)?.[1] ?? "#2F7CF6";
  const halo = "#D1E2FD";
  const h = (strokePxAt24 * 64) / 24;
  const scale = h > 0.01 ? Math.max(0.92, 1 - h / 32) : 1;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 64 64">
  <g transform="translate(32 32) scale(${scale.toFixed(3)}) translate(-32 -32)">
    <g opacity="0.9">
      <g fill="none" stroke="${halo}" stroke-width="${(2.8 + h * 2).toFixed(2)}" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="32" cy="34.6" r="26.6"/>
        <path d="M32 8V21.4M8.9637 47.9 20.48 41.25M55.0363 47.9 43.52 41.25"/>
      </g>
      <g fill="${halo}">
        <circle cx="32" cy="8" r="${(6.2 + h).toFixed(2)}"/>
        <circle cx="8.9637" cy="47.9" r="${(6.2 + h).toFixed(2)}"/>
        <circle cx="55.0363" cy="47.9" r="${(6.2 + h).toFixed(2)}"/>
      </g>
      <rect x="${(18.8 - h).toFixed(2)}" y="${(21.4 - h).toFixed(2)}" width="${(26.4 + h * 2).toFixed(2)}" height="${(26.4 + h * 2).toFixed(2)}" rx="${(5.2 + h * 0.85).toFixed(2)}" fill="${halo}"/>
    </g>
    <g fill="none" stroke="${color}" stroke-width="2.8" stroke-linecap="round">
      <circle cx="32" cy="34.6" r="26.6"/>
      <path d="M32 8V21.4M8.9637 47.9 20.48 41.25M55.0363 47.9 43.52 41.25"/>
    </g>
    <g fill="${color}">
      <circle cx="32" cy="8" r="6.2"/>
      <circle cx="8.9637" cy="47.9" r="6.2"/>
      <circle cx="55.0363" cy="47.9" r="6.2"/>
    </g>
    <g>
      <path fill="${color}" d="M24 21.4H40Q45.2 21.4 45.2 26.6V42.6Q45.2 47.8 40 47.8H24Q18.8 47.8 18.8 42.6V26.6Q18.8 21.4 24 21.4Z"/>
      <path fill="none" stroke="${color}" stroke-width="1.6" d="M24 21.4H40Q45.2 21.4 45.2 26.6V42.6Q45.2 47.8 40 47.8H24Q18.8 47.8 18.8 42.6V26.6Q18.8 21.4 24 21.4Z"/>
      <rect x="22.7" y="25.45" width="18.6" height="4.1" rx="1" fill="#FFFFFF"/>
      <rect x="22.7" y="32.55" width="18.6" height="4.1" rx="1" fill="#FFFFFF"/>
      <rect x="22.7" y="39.65" width="18.6" height="4.1" rx="1" fill="#FFFFFF"/>
    </g>
  </g>
</svg>\n`;
}
