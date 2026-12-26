export type {
  AnalyticsData,
  AnalyticsEntry,
  AnalyticsFilterSelection,
  AnalyticsGrain,
  AnalyticsSection,
  AnalyticsSectionLayout,
  AnalyticsSelection,
  AnalyticsTimeAxis,
  AnalyticsWindow,
  Bucket,
  BucketState,
  CategoryAnnotation,
  CategoryBreakdownPanel,
  CategoryItem,
  CategoryMetricPanel,
  ChartType,
  Choice,
  Dimension,
  EmptyPanel,
  Panel,
  PanelAnnotation,
  Series,
  SeriesSegment,
  SummaryDeltaPolarity,
  SummaryMetric,
  SummaryMetricDelta,
  SummaryScope,
  TimeBreakdownPanel,
  TimeTrendPanel,
  UnavailablePanel,
  Unit,
  UnitKind,
  UsageAnalyticsRequest,
  UsageAnalyticsResult,
} from "../models";

import type {
  CategoryBreakdownPanel,
  CategoryMetricPanel,
  TimeBreakdownPanel,
  TimeTrendPanel,
} from "../models";

export type DataPanel =
  | TimeBreakdownPanel
  | TimeTrendPanel
  | CategoryBreakdownPanel
  | CategoryMetricPanel;

export type TimePanel = TimeBreakdownPanel | TimeTrendPanel;

export type CategoryPanel = CategoryBreakdownPanel | CategoryMetricPanel;

export type TooltipAnchor = {
  /** 相对于图表舞台容器左边缘的像素坐标 */
  x: number;
  /** 相对于图表舞台容器顶边缘的像素坐标 */
  y: number;
};
