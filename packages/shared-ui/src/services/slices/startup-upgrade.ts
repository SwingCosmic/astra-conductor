import {
  startupUpgradeEventChannel,
  startupUpgradeOperations,
  type IStartupUpgradeService,
} from "@astra-conductor/contract/common";
import type { ServiceClientBase } from "../service-client-base.js";
import { defineServiceSlice } from "../mixin.js";

export const withStartupUpgrade = defineServiceSlice(
  ["startupUpgrade"],
  (Base: typeof ServiceClientBase) =>
    class StartupUpgradeSlice extends Base {
      readonly startupUpgrade: IStartupUpgradeService = {
        getStatus: () =>
          this.transport.request(startupUpgradeOperations.getStatus, undefined),
        retry: () => this.transport.request(startupUpgradeOperations.retry, undefined),
        exit: () => this.transport.request(startupUpgradeOperations.exit, undefined),
        subscribe: listener =>
          this.transport.subscribe(startupUpgradeEventChannel, listener),
      };
    },
);
