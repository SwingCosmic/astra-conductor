import {
  detectFirstDayOfWeek,
  getCalendarDayParts,
  getRotatedWeekdayLabels,
  ymdFromCalendarDayIndex,
} from "./format";
import type { AnalyticsTimeAxis, Bucket } from "./types";

export interface NiceScale {
  min: number;
  max: number;
  ticks: number[];
}

function niceStep(range: number, targetTicks: number): number {
  const rough = range / Math.max(1, targetTicks);
  if (rough <= 0 || !Number.isFinite(rough)) return 1;
  const exponent = Math.floor(Math.log10(rough));
  const power = 10 ** exponent;
  const fraction = rough / power;
  let niceFraction: number;
  if (fraction <= 1) niceFraction = 1;
  else if (fraction <= 2) niceFraction = 2;
  else if (fraction <= 2.5) niceFraction = 2.5;
  else if (fraction <= 5) niceFraction = 5;
  else niceFraction = 10;
  return niceFraction * power;
}

/** 计算整齐的 Y 轴刻度范围；非负数据始终锚定 0 基线。 */
export function computeNiceScale(
  values: readonly number[],
  options: { targetTicks?: number; forceZeroBase?: boolean } = {},
): NiceScale {
  const targetTicks = options.targetTicks ?? 4;
  const finite = values.filter(v => Number.isFinite(v));
  if (finite.length === 0) {
    return { min: 0, max: 1, ticks: [0, 0.5, 1] };
  }
  let rawMin = Math.min(...finite);
  let rawMax = Math.max(...finite);
  if (options.forceZeroBase !== false && rawMin >= 0) {
    rawMin = 0;
  }
  if (rawMin === rawMax) {
    if (rawMax === 0) return { min: 0, max: 1, ticks: [0, 0.5, 1] };
    if (rawMax > 0) {
      rawMin = 0;
      rawMax = rawMax * 1.2;
    } else {
      rawMax = 0;
      rawMin = rawMin * 1.2;
    }
  }
  const step = niceStep(rawMax - rawMin, targetTicks);
  const min = Math.floor(rawMin / step) * step;
  const max = Math.ceil(rawMax / step) * step;
  const ticks: number[] = [];
  const count = Math.min(10, Math.round((max - min) / step));
  for (let i = 0; i <= count; i += 1) {
    const val = min + i * step;
    ticks.push(Math.abs(val) < 1e-12 ? 0 : Number(val.toPrecision(10)));
  }
  return { min, max, ticks };
}

/** 稀疏选取 X 轴刻度下标（6–10 个标签，始终包含首尾）。 */
export function selectXAxisTickIndices(bucketCount: number, maxTicks = 8): number[] {
  if (bucketCount <= 0) return [];
  if (bucketCount <= maxTicks) {
    return Array.from({ length: bucketCount }, (_, i) => i);
  }
  const clampedMax = Math.max(2, Math.min(10, maxTicks));
  const step = (bucketCount - 1) / (clampedMax - 1);
  const indices: number[] = [];
  for (let i = 0; i < clampedMax; i += 1) {
    const idx = i === clampedMax - 1 ? bucketCount - 1 : Math.round(i * step);
    if (indices[indices.length - 1] !== idx) indices.push(idx);
  }
  return indices;
}

/** 密集桶（>120）单一透明指针层按水平坐标反算 `bucketIndex`。 */
export function hitTestBucketIndex(
  pointerX: number,
  plotLeft: number,
  plotWidth: number,
  bucketCount: number,
): number | null {
  if (bucketCount <= 0 || plotWidth <= 0) return null;
  const ratio = (pointerX - plotLeft) / plotWidth;
  if (ratio < 0 || ratio > 1) {
    return Math.max(0, Math.min(bucketCount - 1, Math.floor(ratio * bucketCount)));
  }
  return Math.min(bucketCount - 1, Math.floor(ratio * bucketCount));
}

export interface LinePlotPoint {
  index: number;
  x: number;
  y: number | null;
  state: Bucket["state"];
}

export interface LinePathOutput {
  /** 实线路径段（连续有效点，不含末段 partial） */
  solidPaths: string[];
  /** 虚线路径段（连接至 partial 末桶的线段） */
  dashedPaths: string[];
  /** 左右均缺测的孤立有效单点 */
  isolatedPoints: { index: number; x: number; y: number; partial: boolean }[];
}

function fmt(n: number): string {
  return Number.isFinite(n) ? Number(n.toFixed(2)).toString() : "0";
}

function buildPolylinePath(pts: readonly { x: number; y: number }[]): string {
  return pts.map((p, idx) => `${idx === 0 ? "M" : "L"}${fmt(p.x)},${fmt(p.y)}`).join(" ");
}

/**
 * Fritsch-Carlson 单调三次 Hermite 插值路径：
 * 每个区间严格单调，因此非负指标绝不会在零基线附近出现负向过冲。
 */
export function buildMonotoneCubicPath(pts: readonly { x: number; y: number }[]): string {
  const n = pts.length;
  if (n === 0) return "";
  if (n === 1) return `M${fmt(pts[0]!.x)},${fmt(pts[0]!.y)}`;
  if (n === 2) return buildPolylinePath(pts);

  const dx: number[] = new Array(n - 1);
  const dy: number[] = new Array(n - 1);
  const slope: number[] = new Array(n - 1);
  for (let i = 0; i < n - 1; i += 1) {
    dx[i] = pts[i + 1]!.x - pts[i]!.x;
    dy[i] = pts[i + 1]!.y - pts[i]!.y;
    slope[i] = dx[i]! === 0 ? 0 : dy[i]! / dx[i]!;
  }

  const m: number[] = new Array(n);
  m[0] = slope[0]!;
  m[n - 1] = slope[n - 2]!;
  for (let i = 1; i < n - 1; i += 1) {
    const sPrev = slope[i - 1]!;
    const sNext = slope[i]!;
    if (sPrev === 0 || sNext === 0 || sPrev * sNext <= 0) {
      m[i] = 0;
    } else {
      m[i] = (sPrev + sNext) / 2;
    }
  }

  for (let i = 0; i < n - 1; i += 1) {
    const s = slope[i]!;
    if (s === 0) {
      m[i] = 0;
      m[i + 1] = 0;
    } else {
      const a = m[i]! / s;
      const b = m[i + 1]! / s;
      const hypot = Math.hypot(a, b);
      if (hypot > 3) {
        const tau = 3 / hypot;
        m[i] = tau * a * s;
        m[i + 1] = tau * b * s;
      }
    }
  }

  const commands: string[] = [`M${fmt(pts[0]!.x)},${fmt(pts[0]!.y)}`];
  for (let i = 0; i < n - 1; i += 1) {
    const p0 = pts[i]!;
    const p1 = pts[i + 1]!;
    const h = dx[i]!;
    const yMin = Math.min(p0.y, p1.y);
    const yMax = Math.max(p0.y, p1.y);
    const cp1x = p0.x + h / 3;
    const cp1y = Math.max(yMin, Math.min(yMax, p0.y + (m[i]! * h) / 3));
    const cp2x = p1.x - h / 3;
    const cp2y = Math.max(yMin, Math.min(yMax, p1.y - (m[i + 1]! * h) / 3));
    commands.push(
      `C${fmt(cp1x)},${fmt(cp1y)} ${fmt(cp2x)},${fmt(cp2y)} ${fmt(p1.x)},${fmt(p1.y)}`,
    );
  }
  return commands.join(" ");
}

/**
 * 构建折线图路径集合：
 * - 遇到 null / missing 断开；
 * - 孤立有效单点记录为圆点；
 * - 末桶为 partial 时，连接至该桶的最后一段单独输出为虚线；
 * - 超过 denseThreshold (120) 桶自动切换直线段。
 */
export function buildLineSeriesPaths(
  points: readonly LinePlotPoint[],
  denseThreshold = 120,
): LinePathOutput {
  const solidPaths: string[] = [];
  const dashedPaths: string[] = [];
  const isolatedPoints: { index: number; x: number; y: number; partial: boolean }[] = [];
  const useLinear = points.length > denseThreshold;

  const runs: { index: number; x: number; y: number; state: Bucket["state"] }[][] = [];
  let current: { index: number; x: number; y: number; state: Bucket["state"] }[] = [];

  for (const pt of points) {
    if (pt.state === "missing" || pt.y === null || !Number.isFinite(pt.y)) {
      if (current.length > 0) {
        runs.push(current);
        current = [];
      }
      continue;
    }
    current.push({ index: pt.index, x: pt.x, y: pt.y, state: pt.state });
  }
  if (current.length > 0) runs.push(current);

  const makePath = (pts: readonly { x: number; y: number }[]) =>
    useLinear ? buildPolylinePath(pts) : buildMonotoneCubicPath(pts);

  for (const run of runs) {
    if (run.length === 1) {
      const only = run[0]!;
      isolatedPoints.push({
        index: only.index,
        x: only.x,
        y: only.y,
        partial: only.state === "partial",
      });
      continue;
    }

    const last = run[run.length - 1]!;
    if (last.state === "partial") {
      const solidRun = run.slice(0, -1);
      if (solidRun.length >= 2) {
        solidPaths.push(makePath(solidRun));
      }
      const prev = run[run.length - 2]!;
      dashedPaths.push(buildPolylinePath([prev, last]));
    } else {
      solidPaths.push(makePath(run));
    }
  }

  return { solidPaths, dashedPaths, isolatedPoints };
}

export interface PieInputItem {
  id: string;
  label: string;
  value: number | null;
  color: string;
}

export interface PieSlice {
  id: string;
  label: string;
  value: number;
  share: number;
  color: string;
  path: string;
  isOther: boolean;
  mergedIds: string[];
}

export interface PieListItem {
  id: string;
  label: string;
  value: number | null;
  share: number | null;
  color: string;
  sliceId: string | null;
}

export interface PieLayout {
  total: number;
  isEmpty: boolean;
  slices: PieSlice[];
  listItems: PieListItem[];
}

function polarToCartesian(cx: number, cy: number, r: number, angleRad: number) {
  return {
    x: cx + r * Math.cos(angleRad),
    y: cy + r * Math.sin(angleRad),
  };
}

/** 生成环形扇区 SVG 路径；处理单扇区 100% 满圆避免 SVG 退化。 */
export function describeDonutArc(
  cx: number,
  cy: number,
  outerR: number,
  innerR: number,
  startAngle: number,
  endAngle: number,
): string {
  const sweep = endAngle - startAngle;
  if (!Number.isFinite(sweep) || sweep <= 0) return "";

  if (sweep >= Math.PI * 2 - 1e-5) {
    const mid = startAngle + Math.PI;
    const oStart = polarToCartesian(cx, cy, outerR, startAngle);
    const oMid = polarToCartesian(cx, cy, outerR, mid);
    const iStart = polarToCartesian(cx, cy, innerR, startAngle);
    const iMid = polarToCartesian(cx, cy, innerR, mid);
    return [
      `M${fmt(oStart.x)},${fmt(oStart.y)}`,
      `A${fmt(outerR)},${fmt(outerR)} 0 1 1 ${fmt(oMid.x)},${fmt(oMid.y)}`,
      `A${fmt(outerR)},${fmt(outerR)} 0 1 1 ${fmt(oStart.x)},${fmt(oStart.y)}`,
      `M${fmt(iStart.x)},${fmt(iStart.y)}`,
      `A${fmt(innerR)},${fmt(innerR)} 0 1 0 ${fmt(iMid.x)},${fmt(iMid.y)}`,
      `A${fmt(innerR)},${fmt(innerR)} 0 1 0 ${fmt(iStart.x)},${fmt(iStart.y)}`,
      "Z",
    ].join(" ");
  }

  const largeArc = sweep > Math.PI ? 1 : 0;
  const oStart = polarToCartesian(cx, cy, outerR, startAngle);
  const oEnd = polarToCartesian(cx, cy, outerR, endAngle);
  const iEnd = polarToCartesian(cx, cy, innerR, endAngle);
  const iStart = polarToCartesian(cx, cy, innerR, startAngle);

  return [
    `M${fmt(oStart.x)},${fmt(oStart.y)}`,
    `A${fmt(outerR)},${fmt(outerR)} 0 ${largeArc} 1 ${fmt(oEnd.x)},${fmt(oEnd.y)}`,
    `L${fmt(iEnd.x)},${fmt(iEnd.y)}`,
    `A${fmt(innerR)},${fmt(innerR)} 0 ${largeArc} 0 ${fmt(iStart.x)},${fmt(iStart.y)}`,
    "Z",
  ].join(" ");
}

/**
 * 环形图布局：
 * - 总量为 0 或无正值项时返回 `isEmpty: true`（中性空环轨，无 NaN）；
 * - 非零分项超过 8 项时，第 8 项之后且单占比 < 1% 的长尾在环图中合并为「其他」，
 *   列表与可读表格仍保留全部原始分项。
 */
export function computePieLayout(
  items: readonly PieInputItem[],
  options: { cx?: number; cy?: number; outerR?: number; innerR?: number } = {},
): PieLayout {
  const cx = options.cx ?? 90;
  const cy = options.cy ?? 90;
  const outerR = options.outerR ?? 76;
  const innerR = options.innerR ?? 48;

  let total = 0;
  const positive: (PieInputItem & { value: number })[] = [];
  for (const item of items) {
    if (item.value !== null && Number.isFinite(item.value) && item.value > 0) {
      total += item.value;
      positive.push({ ...item, value: item.value });
    }
  }

  // 列表按数值降序排列（缺失项置末），保留全部原始分项
  const sortedList = [...items].sort((a, b) => {
    const av = a.value !== null && Number.isFinite(a.value) ? a.value : -Infinity;
    const bv = b.value !== null && Number.isFinite(b.value) ? b.value : -Infinity;
    return bv - av;
  });

  if (total <= 0 || positive.length === 0) {
    return {
      total: 0,
      isEmpty: true,
      slices: [],
      listItems: sortedList.map(item => ({
        id: item.id,
        label: item.label,
        value: item.value,
        share: null,
        color: item.color,
        sliceId: null,
      })),
    };
  }

  positive.sort((a, b) => b.value - a.value);

  type RawSlice = {
    id: string;
    label: string;
    value: number;
    color: string;
    isOther: boolean;
    mergedIds: string[];
  };

  const rawSlices: RawSlice[] = [];
  const mergedIds: string[] = [];
  let otherValue = 0;

  for (let i = 0; i < positive.length; i += 1) {
    const item = positive[i]!;
    const share = item.value / total;
    if (positive.length > 8 && i >= 8 && share < 0.01) {
      otherValue += item.value;
      mergedIds.push(item.id);
    } else {
      rawSlices.push({
        id: item.id,
        label: item.label,
        value: item.value,
        color: item.color,
        isOther: false,
        mergedIds: [item.id],
      });
    }
  }

  if (otherValue > 0 && mergedIds.length > 0) {
    rawSlices.push({
      id: "__other__",
      label: "其他",
      value: otherValue,
      color: "var(--status-neutral)",
      isOther: true,
      mergedIds,
    });
  }

  const itemToSliceId = new Map<string, string>();
  for (const slice of rawSlices) {
    for (const id of slice.mergedIds) itemToSliceId.set(id, slice.id);
  }

  let angle = -Math.PI / 2;
  const slices: PieSlice[] = rawSlices.map(raw => {
    const share = raw.value / total;
    const endAngle = angle + share * Math.PI * 2;
    const path = describeDonutArc(cx, cy, outerR, innerR, angle, endAngle);
    angle = endAngle;
    return {
      ...raw,
      share,
      path,
    };
  });

  const listItems: PieListItem[] = sortedList.map(item => ({
    id: item.id,
    label: item.label,
    value: item.value,
    share:
      item.value !== null && Number.isFinite(item.value) && total > 0
        ? item.value / total
        : null,
    color: item.color,
    sliceId: itemToSliceId.get(item.id) ?? null,
  }));

  return {
    total,
    isEmpty: false,
    slices,
    listItems,
  };
}

export type HeatmapLevel = 0 | 1 | 2 | 3 | 4;

export interface HeatmapThresholds {
  /** 唯一正值 <= 4 时按离散值直接映射；否则用 P25/P50/P75 阈值 */
  mode: "empty" | "discrete" | "quantile";
  p25?: number;
  p50?: number;
  p75?: number;
  discreteValues?: number[];
}

function sortedQuantile(sorted: readonly number[], q: number): number {
  const n = sorted.length;
  if (n === 0) return 0;
  if (n === 1) return sorted[0]!;
  const pos = (n - 1) * q;
  const lower = Math.floor(pos);
  const upper = Math.ceil(pos);
  const weight = pos - lower;
  return sorted[lower]! * (1 - weight) + sorted[upper]! * weight;
}

/**
 * 五档热度色阶量化（L0 为确认 0，L1..L4 映射正值集合 V+）：
 * - 唯一正值 <= 4 时升序直接映射 L1..Lk；
 * - 否则按 V+ 的 P25 / P50 / P75 分位数划分 L1..L4。
 */
export function computeHeatmapThresholds(
  values: readonly (number | null)[],
): HeatmapThresholds {
  const positive = values
    .filter((v): v is number => v !== null && Number.isFinite(v) && v > 0)
    .sort((a, b) => a - b);

  if (positive.length === 0) {
    return { mode: "empty" };
  }
  const unique = Array.from(new Set(positive));
  if (unique.length <= 4) {
    return { mode: "discrete", discreteValues: unique };
  }
  return {
    mode: "quantile",
    p25: sortedQuantile(positive, 0.25),
    p50: sortedQuantile(positive, 0.5),
    p75: sortedQuantile(positive, 0.75),
  };
}

export function classifyHeatmapLevel(
  value: number | null,
  thresholds: HeatmapThresholds,
): HeatmapLevel | null {
  if (value === null || !Number.isFinite(value)) return null;
  if (value <= 0) return 0;
  if (thresholds.mode === "empty") return 0;
  if (thresholds.mode === "discrete" && thresholds.discreteValues) {
    const idx = thresholds.discreteValues.indexOf(value);
    return Math.min(4, Math.max(1, idx + 1)) as HeatmapLevel;
  }
  if (value <= (thresholds.p25 ?? 0)) return 1;
  if (value <= (thresholds.p50 ?? 0)) return 2;
  if (value <= (thresholds.p75 ?? 0)) return 3;
  return 4;
}

export interface HeatmapCell {
  col: number;
  /** 0..6，对应从 firstDayOfWeek 开始的第 row 天 */
  row: number;
  dayIndex: number;
  dateKey: string;
  year: number;
  month: number;
  day: number;
  inRange: boolean;
  bucketIndex: number | null;
  state: "out-of-range" | "closed" | "partial" | "missing";
  value: number | null;
  level: HeatmapLevel | null;
}

export interface HeatmapMonthLabel {
  col: number;
  text: string;
}

export interface CalendarHeatmapMatrix {
  weekCount: number;
  spanDays: number;
  isShortSpan: boolean;
  /** 一周起始日：0 = Sun, 1 = Mon, ..., 6 = Sat */
  firstDayOfWeek: number;
  /** 从 firstDayOfWeek 开始旋转的 7 行 3 字母英文星期缩写 */
  weekdayLabels: string[];
  /** columns[col][row]（始终为完整的 7 行 × weekCount 周列矩形矩阵） */
  columns: HeatmapCell[][];
  monthLabels: HeatmapMonthLabel[];
  thresholds: HeatmapThresholds;
  hasMissing: boolean;
  hasPartial: boolean;
  firstInteractiveBucket: number | null;
  lastInteractiveBucket: number | null;
}

/**
 * 构建 7 行 × 周列的按日日历热力图矩形矩阵：
 * - 每格严格对应 `timeZone` 下 1 个自然日；
 * - 按 `firstDayOfWeek`（默认浏览器 locale 起始日）对齐周列并输出 7 行英文星期缩写；
 * - 首尾不完整周的范围外格保留完整 7 格占位（`out-of-range`，不可交互）；
 * - 短跨度（<= 45 天）与长跨度（如 52 周）通过 `isShortSpan` 区分排布策略。
 */
export function computeCalendarHeatmap(
  axis: AnalyticsTimeAxis,
  values: readonly (number | null)[],
  timeZone: string,
  firstDayOfWeek = detectFirstDayOfWeek(),
): CalendarHeatmapMatrix {
  const normalizedFirstDay = ((Math.trunc(firstDayOfWeek) % 7) + 7) % 7;
  const weekdayLabels = getRotatedWeekdayLabels(normalizedFirstDay);
  const thresholds = computeHeatmapThresholds(values);
  if (axis.buckets.length === 0) {
    return {
      weekCount: 0,
      spanDays: 0,
      isShortSpan: true,
      firstDayOfWeek: normalizedFirstDay,
      weekdayLabels,
      columns: [],
      monthLabels: [],
      thresholds,
      hasMissing: false,
      hasPartial: false,
      firstInteractiveBucket: null,
      lastInteractiveBucket: null,
    };
  }

  const bucketByDayIndex = new Map<
    number,
    { bucketIndex: number; bucket: Bucket; value: number | null }
  >();
  let minDayIndex = Infinity;
  let maxDayIndex = -Infinity;

  for (let i = 0; i < axis.buckets.length; i += 1) {
    const bucket = axis.buckets[i]!;
    const dayParts = getCalendarDayParts(bucket.startMs, timeZone);
    if (dayParts.dayIndex < minDayIndex) minDayIndex = dayParts.dayIndex;
    if (dayParts.dayIndex > maxDayIndex) maxDayIndex = dayParts.dayIndex;
    bucketByDayIndex.set(dayParts.dayIndex, {
      bucketIndex: i,
      bucket,
      value: values[i] ?? null,
    });
  }

  const minMeta = ymdFromCalendarDayIndex(minDayIndex);
  const maxMeta = ymdFromCalendarDayIndex(maxDayIndex);
  const minRowOffset = (minMeta.jsWeekday - normalizedFirstDay + 7) % 7;
  const maxRowOffset = (maxMeta.jsWeekday - normalizedFirstDay + 7) % 7;
  const gridStart = minDayIndex - minRowOffset;
  const gridEnd = maxDayIndex + (6 - maxRowOffset);
  const weekCount = Math.floor((gridEnd - gridStart) / 7) + 1;
  const spanDays = maxDayIndex - minDayIndex + 1;

  const columns: HeatmapCell[][] = [];
  const monthLabels: HeatmapMonthLabel[] = [];
  let hasMissing = false;
  let hasPartial = false;
  let firstInteractiveBucket: number | null = null;
  let lastInteractiveBucket: number | null = null;
  let lastLabeledMonthKey = "";
  let prevYear: number | null = null;

  for (let col = 0; col < weekCount; col += 1) {
    const column: HeatmapCell[] = [];
    let monthCandidate: { year: number; month: number; isFirstOfMonth: boolean } | null =
      null;

    for (let row = 0; row < 7; row += 1) {
      const dayIndex = gridStart + col * 7 + row;
      const meta = ymdFromCalendarDayIndex(dayIndex);
      const inRange = dayIndex >= minDayIndex && dayIndex <= maxDayIndex;

      if (!inRange) {
        column.push({
          col,
          row,
          dayIndex,
          dateKey: meta.key,
          year: meta.year,
          month: meta.month,
          day: meta.day,
          inRange: false,
          bucketIndex: null,
          state: "out-of-range",
          value: null,
          level: null,
        });
        continue;
      }

      if (meta.day === 1) {
        monthCandidate = { year: meta.year, month: meta.month, isFirstOfMonth: true };
      } else if (col === 0 && monthCandidate === null) {
        monthCandidate = { year: meta.year, month: meta.month, isFirstOfMonth: false };
      }

      const entry = bucketByDayIndex.get(dayIndex);
      if (!entry) {
        hasMissing = true;
        column.push({
          col,
          row,
          dayIndex,
          dateKey: meta.key,
          year: meta.year,
          month: meta.month,
          day: meta.day,
          inRange: true,
          bucketIndex: null,
          state: "missing",
          value: null,
          level: null,
        });
        continue;
      }

      const isMissing =
        entry.bucket.state === "missing" ||
        entry.value === null ||
        !Number.isFinite(entry.value);
      const state: HeatmapCell["state"] = isMissing
        ? "missing"
        : entry.bucket.state === "partial"
          ? "partial"
          : "closed";
      if (state === "missing") hasMissing = true;
      if (state === "partial") hasPartial = true;

      if (firstInteractiveBucket === null) firstInteractiveBucket = entry.bucketIndex;
      lastInteractiveBucket = entry.bucketIndex;

      column.push({
        col,
        row,
        dayIndex,
        dateKey: meta.key,
        year: meta.year,
        month: meta.month,
        day: meta.day,
        inRange: true,
        bucketIndex: entry.bucketIndex,
        state,
        value: isMissing ? null : entry.value,
        level: isMissing ? null : classifyHeatmapLevel(entry.value, thresholds),
      });
    }

    if (monthCandidate) {
      const mKey = `${monthCandidate.year}-${monthCandidate.month}`;
      if (mKey !== lastLabeledMonthKey) {
        const showYear =
          prevYear !== null &&
          monthCandidate.year !== prevYear &&
          monthCandidate.month === 1;
        monthLabels.push({
          col,
          text: showYear
            ? `${monthCandidate.year}/${monthCandidate.month}月`
            : `${monthCandidate.month}月`,
        });
        lastLabeledMonthKey = mKey;
        prevYear = monthCandidate.year;
      }
    }

    columns.push(column);
  }

  return {
    weekCount,
    spanDays,
    isShortSpan: spanDays <= 45,
    firstDayOfWeek: normalizedFirstDay,
    weekdayLabels,
    columns,
    monthLabels,
    thresholds,
    hasMissing,
    hasPartial,
    firstInteractiveBucket,
    lastInteractiveBucket,
  };
}
