import {
  polyQuotaOperations,
  type ResetCreditRedemption,
  type UsageAnalyticsRequest,
} from "@astra-conductor/contract/polyquota";
import {
  defineServiceSlice,
  type ServiceClientBase,
} from "@astra-conductor/shared-ui/services";
export const withUsage = defineServiceSlice(
  [
    "refreshAccount",
    "refreshAll",
    "redeemResetCredit",
    "getUsagePlanDetail",
    "queryUsageAnalytics",
  ],
  (Base: typeof ServiceClientBase) =>
    class extends Base {
      refreshAccount(accountId: string) {
        return this.transport.request(polyQuotaOperations.refreshAccount, { accountId });
      }
      refreshAll() {
        return this.transport.request(polyQuotaOperations.refreshAll, undefined);
      }
      redeemResetCredit(accountId: string, redemption: ResetCreditRedemption) {
        return this.transport.request(polyQuotaOperations.redeemResetCredit, {
          accountId,
          redemption,
        });
      }
      getUsagePlanDetail(accountId: string) {
        return this.transport.request(polyQuotaOperations.getUsagePlanDetail, {
          accountId,
        });
      }
      queryUsageAnalytics(request: UsageAnalyticsRequest, signal?: AbortSignal) {
        return this.transport.request(
          polyQuotaOperations.queryUsageAnalytics,
          request,
          signal ? { signal } : {},
        );
      }
    },
);
