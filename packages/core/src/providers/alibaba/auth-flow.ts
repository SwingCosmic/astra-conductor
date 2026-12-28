import { AppError } from "../../errors.js";
import type { AuthMethod } from "../../models.js";
import type { AuthStartOptions, ProviderAuthFlow } from "../../auth/types.js";
import type { StoragePort } from "../../ports.js";
import {
  aliyunReauthorizeDisabledReason,
  type AliyunDeviceAuthorization,
  type AliyunTokenPlanAdapter,
  type AliyunTokenPlanProvisioner,
} from "./adapter.js";
import { QIANWEN_CLI_IDENTITY } from "./qianwen-device-flow.js";
import {
  ALIYUN_QIANWEN_CLI_IDENTITY_OPTION_KEY,
  ALIYUN_TOKEN_PLAN_SUBSCRIPTION_OFFERING_ID,
} from "./subscription.js";

interface AliyunTokenPlanAuthFlowDeps {
  adapter: Pick<
    AliyunTokenPlanAdapter,
    "requestDeviceAuthorization" | "finishDeviceAuthorization" | "clearConsoleToken"
  >;
  provisioner: Pick<AliyunTokenPlanProvisioner, "save" | "saveTargetedReauthorize">;
  storage: Pick<StoragePort, "accounts">;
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
      const target = options.target;
      const account = target ? deps.storage.accounts.get(target.accountId) : null;
      if (target) {
        if (
          !account ||
          account.stableIdentity !== target.stableIdentity ||
          account.provider !== "alibaba" ||
          account.offeringId !== offeringId ||
          account.authMethod !== method
        )
          throw new AppError("stale-binding", "目标账号信息已变更，请重新读取后再试");
        const reason = aliyunReauthorizeDisabledReason(account);
        if (reason) throw new AppError("validation", reason);
      }
      const controller = new AbortController();
      const hasExplicitCliIdentity =
        options.options !== undefined &&
        Object.hasOwn(options.options, ALIYUN_QIANWEN_CLI_IDENTITY_OPTION_KEY);
      const cliIdentity = hasExplicitCliIdentity
        ? options.options?.[ALIYUN_QIANWEN_CLI_IDENTITY_OPTION_KEY] === true
        : account?.publicMetadata.clientIdentity === QIANWEN_CLI_IDENTITY;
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
            .then(async provisioning => {
              controller.signal.throwIfAborted();
              const saved = target
                ? await deps.provisioner.saveTargetedReauthorize(provisioning, target)
                : await deps.provisioner.save(provisioning);
              deps.adapter.clearConsoleToken();
              return saved;
            }),
        cancel: () => controller.abort(),
      };
    },
  };
}
