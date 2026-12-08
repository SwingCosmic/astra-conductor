import { AppError } from "../../errors.js";
import type { AuthMethod } from "../../models.js";
import type { AuthFlowStart, AuthStartOptions, ProviderAuthFlow } from "../../auth/types.js";
import type { KimiAccountProvisioner, KimiAdapter, KimiDeviceAuthorization } from "./adapter.js";
import { KIMI_CLI_IDENTITY_OPTION_KEY } from "./descriptor.js";
import { kimiRegionForOffering } from "./regions.js";

interface KimiAuthFlowDeps {
  adapter: Pick<
    KimiAdapter,
    "createProvisioning" | "requestDeviceAuthorization" | "finishDeviceAuthorization"
  >;
  provisioner: Pick<KimiAccountProvisioner, "save">;
}

const SUPPORTED_METHODS: readonly AuthMethod[] = ["api-key", "device-code"];

export function createKimiAuthFlow(deps: KimiAuthFlowDeps): ProviderAuthFlow {
  async function startDeviceLogin(offeringId: string, options: AuthStartOptions) {
    const controller = new AbortController();
    const cliIdentity = options.options?.[KIMI_CLI_IDENTITY_OPTION_KEY] === true;
    const authorization: KimiDeviceAuthorization = await deps.adapter.requestDeviceAuthorization(
      offeringId,
      cliIdentity,
    );
    return {
      status: "pending" as const,
      interaction: "device-code" as const,
      expiresAt: new Date(authorization.expiresAtMs).toISOString(),
      userCode: authorization.userCode,
      verificationUri: authorization.verificationUriComplete,
      finish: () =>
        deps.adapter
          .finishDeviceAuthorization(authorization, controller.signal)
          .then((provisioning) => {
            controller.signal.throwIfAborted();
            return deps.provisioner.save(provisioning);
          }),
      cancel: () => controller.abort(),
    };
  }

  return {
    provider: "moonshot",
    supportedMethods: SUPPORTED_METHODS,
    async start(offeringId: string, method: AuthMethod, options: AuthStartOptions) {
      switch (method) {
        case "api-key": {
          kimiRegionForOffering(offeringId);
          const provisioning = await deps.adapter.createProvisioning(
            options.apiKey ?? "",
            offeringId,
          );
          return {
            status: "completed" as const,
            account: await deps.provisioner.save(provisioning),
          };
        }
        case "device-code":
          kimiRegionForOffering(offeringId);
          return startDeviceLogin(offeringId, options);
        default:
          throw new AppError("validation", `Kimi Code 不支持接入方式：${method}`);
      }
    },
  };
}
