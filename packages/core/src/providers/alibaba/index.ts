export { alibabaDescriptor } from "./descriptor.js";
export { createAlibabaProvider } from "./bundle.js";
export {
  aliyunApiKeyModelPolicy,
  aliyunApiKeyRouteConfig,
  aliyunCodingPlanModelPolicy,
  aliyunCodingPlanRouteConfig,
  aliyunTokenPlanModelPolicy,
  aliyunTokenPlanRouteConfig,
  createAliyunModelPolicies,
  createAliyunRouteConfigs,
} from "./model-policy.js";
export {
  aliyunAddressIconKey,
  aliyunProtocolBasePath,
  aliyunProtocolVersion,
  aliyunRegionsConfig,
  buildAliyunRouteConfig,
  isOfficialAliyunHost,
  isValidWorkspaceHost,
  parseAliyunRegionsConfig,
  resolveAliyunRouteMatch,
  type AliyunDiscoveryKind,
  type AliyunOfferingRegionsEntry,
  type AliyunOfferingRouteEntry,
  type AliyunProfileEntry,
  type AliyunRegionEntry,
  type AliyunRegionsConfig,
  type AliyunResolvedRoute,
} from "./regions.js";
export {
  ALIYUN_CODING_PLAN_MODELS,
  ALIYUN_TOKEN_PLAN_MODELS,
  aliyunCodingPlanStaticModels,
  aliyunTokenPlanStaticModels,
  lookupAliyunStaticModelFacts,
  toDiscoveredStaticModels,
  type AliyunStaticModelEntry,
  type AliyunTokenPlanEdition,
} from "./static-catalog.js";
