import type {
  AnalyticsData,
  AnalyticsFilterSelection,
  AnalyticsGrain,
  AnalyticsWindow,
  Choice,
} from "@astra-conductor/contract/common";
import type { Account, CredentialEnvelope, UsageSnapshot } from "../models.js";

export type AnalyticsDimensionDefinition = Choice & {
  allowAll?: boolean;
  defaultOptionId?: string;
  sectionId?: string;
  viewIds?: string[];
  options:
    | Choice[]
    | ((context: { viewId?: string }, signal: AbortSignal) => Promise<Choice[]>);
};

export type AnalyticsDefinition = {
  version: string;
  timeZone: string;
  views?: Choice[];
  defaultViewId?: string;
  defaultWindowId: string;
  defaultSectionWindowIds?: Record<string, string>;
  windows: AnalyticsWindow[];
  resolveRange(
    windowId: string,
    nowMs: number,
    viewId?: string,
  ): { startMs: number; endMs: number };
  dimensions: AnalyticsDimensionDefinition[];
};

export type ResolvedAnalyticsWindow = {
  windowId: string;
  grain: AnalyticsGrain;
  startMs: number;
  endMs: number;
};

export type ResolvedAnalyticsQuery = {
  viewId?: string;
  window: ResolvedAnalyticsWindow;
  sectionWindows?: Record<string, ResolvedAnalyticsWindow>;
  timeZone: string;
  filters: AnalyticsFilterSelection[];
};

export interface UsageAnalyticsCapability {
  describe(account: Account, snapshot: UsageSnapshot | null): AnalyticsDefinition | null;
  query(
    account: Account,
    credential: CredentialEnvelope,
    query: ResolvedAnalyticsQuery,
    signal: AbortSignal,
  ): Promise<AnalyticsData>;
}
