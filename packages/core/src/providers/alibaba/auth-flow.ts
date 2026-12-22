import { AppError } from "../../errors.js";
import type { AuthMethod } from "../../models.js";
import type {
  AuthFlowStart,
  AuthStartOptions,
  ProviderAuthFlow,
} from "../../auth/types.js";
import type {
  AliyunTokenPlanAdapter,
  AliyunTokenPlanProvisioner,
  AliyunDeviceAuthorization,
} from "./adapter.js";
import {
  ALIYUN_QIANWEN_CLI_IDENTITY_OPTION_KEY,
  ALIYUN_TOKEN_PLAN_SUBSCRIPTION_OFFERING_ID,
} from "./subscription.js";

interface AliyunTokenPlanAuthFlowDeps {
  adapter: Pick<
    AliyunTokenPlanAdapter,
    "requestDeviceAuthorization" | "finishDeviceAuthorization"
  >;
  provisioner: Pick<AliyunTokenPlanProvisioner, "save">;
}

const SUPPORTED_METHODS: readonly AuthMethod[] = ["device-code"];

export function createAliyunTokenPlanAuthFlow(
  deps: AliyunTokenPlanAuthFlowDeps,
): ProviderAuthFlow {
  return {
    provider: "alibaba",
    supportedMethods: SUPPORTED_METHODS,
    async start(offeringId: string, method: AuthMethod, options: AuthStartOptions) {
      if (offeringId !== ALIYUN_TOKEN_PLAN_SUBSCRIPTION_OFFERING_ID) {
        throw new AppError("validation", `Token Plan 订阅不提供接入点：${offeringId}`);
      }
      if (method !== "device-code") {
        throw new AppError("validation", `Token Plan 订阅不支持接入方式：${method}`);
      }
      const controller = new AbortController();
      const cliIdentity =
        options.options?.[ALIYUN_QIANWEN_CLI_IDENTITY_OPTION_KEY] === true;
      const authorization: AliyunDeviceAuthorization =
        await deps.adapter.requestDeviceAuthorization(offeringId, cliIdentity);
      return {
        status: "pending" as const,
        interaction: "device-code" as const,
        expiresAt: new Date(authorization.expiresAtMs).toISOString(),
        // 千问的验证链接自带授权信息，没有需要手工输入的用户码。
        verificationUri: authorization.verificationUrl,
        finish: () =>
          deps.adapter
            .finishDeviceAuthorization(authorization, controller.signal)
            .then(provisioning => {
              controller.signal.throwIfAborted();
              return deps.provisioner.save(provisioning);
            }),
        cancel: () => controller.abort(),
      };
    },
  };
}
