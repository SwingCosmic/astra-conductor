import {
  customProviderOperations as customOps,
  newApiOperations,
  type INewApiService,
  type ICustomProviderService,
  type CommandContext,
  type ServiceResult,
  type IGraphAgentService,
} from "@astra-conductor/contract/graph-agent";
import {
  FetchServiceTransport,
  ServiceClientBase,
  mixin,
  withAppearance,
  withCredentialManagement,
  withProviderManagement,
  withStartupUpgrade,
} from "@astra-conductor/shared-ui/services";
import { withGraphChat } from "./graph-chat.js";
import { withGraphModels } from "./model-management.js";
import { inject, type InjectionKey } from "vue";

export const graphServiceKey: InjectionKey<IGraphAgentService> =
  Symbol("graphAgentService");

/** 取组件树中注入的 GraphAgent 服务；未提供时立即报错，而不是带着 undefined 继续渲染。 */
export function useGraphService(): IGraphAgentService {
  const service = inject(graphServiceKey);
  if (!service) throw new Error("GraphAgent service was not provided");
  return service;
}

const GraphAgentServiceBase = mixin(
  ServiceClientBase,
  withAppearance,
  withProviderManagement,
  withCredentialManagement,
  withStartupUpgrade,
  withGraphModels,
  withGraphChat,
);
export class HttpGraphAgentService
  extends GraphAgentServiceBase
  implements IGraphAgentService
{
  readonly newApi: INewApiService = {
    listOfferingKeys: (input, signal) =>
      this.transport.request(newApiOperations.listOfferingKeys, input, { signal }),
    createAccountWithKey: (input, signal) =>
      this.transport.request(newApiOperations.createAccountWithKey, input, { signal }),
    getUsage: (input, signal) =>
      this.transport.request(newApiOperations.getUsage, input, { signal }),
    listKeys: (input, signal) =>
      this.transport.request(newApiOperations.listKeys, input, { signal }),
    selectKey: (input, signal) =>
      this.transport.request(newApiOperations.selectKey, input, { signal }),
  };
  private customContext: CommandContext | null = null;
  private async customWrite<T>(
    run: (ctx: CommandContext) => Promise<ServiceResult<T>>,
  ): Promise<ServiceResult<T>> {
    if (!this.customContext)
      return {
        ok: false,
        error: { code: "stale-context", message: "请先读取供应商目录", retryable: true },
      };
    return run(this.customContext);
  }
  readonly customProviders: ICustomProviderService = {
    list: async () => {
      const result = await this.providers.getSnapshot();
      if (!result.ok) return result;
      this.customContext = {
        instanceId: result.value.instanceId,
        contextId: result.value.backend.contextId,
      };
      return this.transport.request(customOps.list, undefined);
    },
    configureForAccount: input =>
      this.customWrite(ctx =>
        this.transport.request(customOps.configureForAccount, { ...input, ...ctx }),
      ),
    references: providerId =>
      this.transport.request(customOps.references, { providerId }),
    listSiteModels: (input, signal) =>
      this.transport.request(customOps.listSiteModels, input, { signal }),
    create: draft =>
      this.customWrite(ctx =>
        this.transport.request(customOps.create, { ...draft, ...ctx }),
      ),
    edit: (providerId, draft) =>
      this.customWrite(ctx =>
        this.transport.request(customOps.edit, { providerId, ...draft, ...ctx }),
      ),
    remove: (providerId, expectedRevision) =>
      this.customWrite(ctx =>
        this.transport.request(customOps.remove, {
          providerId,
          expectedRevision,
          ...ctx,
        }),
      ),
    bindAccount: binding =>
      this.customWrite(ctx =>
        this.transport.request(customOps.bindAccount, { ...binding, ...ctx }),
      ),
  };
}

export function createGraphAgentService(
  baseUrl = window.location.origin,
): HttpGraphAgentService {
  return new HttpGraphAgentService(new FetchServiceTransport({ baseUrl }));
}
