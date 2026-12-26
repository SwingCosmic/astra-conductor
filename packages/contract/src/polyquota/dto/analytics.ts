import type {
  ActionAvailability,
  AnalyticsData,
  AnalyticsSelection,
  AnalyticsWindow,
  Choice,
  Dimension,
} from "../../common/index.js";
import { parseAnalyticsSelection } from "../../common/dto/analytics.js";
import { exact, fail, object, parseAccountId } from "../../common/validation/request.js";

export type AnalyticsEntry = {
  binding: string;
  availability: Exclude<ActionAvailability, { state: "hidden" }>;
};

export type UsageAnalyticsRequest = {
  accountId: string;
  binding: string;
  selection: AnalyticsSelection | null;
};

export type UsageAnalyticsQueryBody = Omit<UsageAnalyticsRequest, "accountId">;

export type UsageAnalyticsResult = AnalyticsData & {
  accountId: string;
  binding: string;
  fetchedAt: string;
  timeZone: string;
  selection: AnalyticsSelection;
  views?: Choice[];
  windows: AnalyticsWindow[];
  dimensions: Dimension[];
};

const analyticsBindingPattern = /^[a-zA-Z0-9._:-]{1,128}$/;

export function parseAnalyticsBinding(value: unknown, path = "binding"): string {
  if (typeof value !== "string" || !analyticsBindingPattern.test(value)) {
    return fail(path);
  }
  return value;
}

export function parseUsageAnalyticsQueryBody(value: unknown): UsageAnalyticsQueryBody {
  const record = object(value, "usageAnalyticsQuery");
  exact(record, ["binding", "selection"], "usageAnalyticsQuery");
  const binding = parseAnalyticsBinding(record.binding, "usageAnalyticsQuery.binding");
  const selection =
    record.selection === null
      ? null
      : parseAnalyticsSelection(record.selection, "usageAnalyticsQuery.selection");
  return { binding, selection };
}

export function parseUsageAnalyticsRequest(value: unknown): UsageAnalyticsRequest {
  const record = object(value, "usageAnalyticsRequest");
  exact(record, ["accountId", "binding", "selection"], "usageAnalyticsRequest");
  const accountId = parseAccountId(record.accountId);
  const binding = parseAnalyticsBinding(record.binding, "usageAnalyticsRequest.binding");
  const selection =
    record.selection === null
      ? null
      : parseAnalyticsSelection(record.selection, "usageAnalyticsRequest.selection");
  return { accountId, binding, selection };
}
