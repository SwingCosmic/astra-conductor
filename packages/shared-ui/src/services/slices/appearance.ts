import {
  appearanceOperations,
  type AppearancePreference,
  type IAppearanceService,
} from "@astra-conductor/contract/common";
import type { ServiceClientBase } from "../service-client-base.js";
import { defineServiceSlice } from "../mixin.js";

export const withAppearance = defineServiceSlice(
  ["appearance"],
  (Base: typeof ServiceClientBase) =>
    class AppearanceSlice extends Base {
      readonly appearance: IAppearanceService = {
        getPreference: () =>
          this.transport.request(appearanceOperations.getPreference, undefined),
        savePreference: (preference: AppearancePreference) =>
          this.transport.request(appearanceOperations.savePreference, preference),
      };
    },
);
