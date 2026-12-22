import type { ProviderContribution } from "./registry.js";
import type { ServiceResolver } from "../services/registry.js";
import {
  PROVIDER_CONTRIBUTION_EXTRAS,
  type ProviderContributionExtras,
  type ProviderOfferingModelPolicy,
} from "./model-policy.js";
import type { ProviderDescriptor } from "./types.js";
import { openAiDescriptor } from "./openai/descriptor.js";
import { codexModelPolicy, openAiApiKeyModelPolicy } from "./openai/model-policy.js";
import { createOpenAiProvider } from "./openai/bundle.js";
import { zaiDescriptor } from "./zai/descriptor.js";
import {
  bigmodelCodingPlanModelPolicy,
  zaiCodingPlanModelPolicy,
} from "./zai/model-policy.js";
import { createZaiProvider } from "./zai/bundle.js";
import { xAiDescriptor } from "./xai/descriptor.js";
import { grokBuildModelPolicy } from "./xai/model-policy.js";
import { createXAiProvider } from "./xai/bundle.js";
import { googleDescriptor } from "./google/descriptor.js";
import { antigravityModelPolicy, geminiModelPolicy } from "./google/model-policy.js";
import { createGoogleProvider } from "./google/bundle.js";
import { anthropicDescriptor } from "./anthropic/descriptor.js";
import { claudeModelPolicy } from "./anthropic/model-policy.js";
import { createAnthropicProvider } from "./anthropic/bundle.js";
import { opencodeDescriptor } from "./opencode/descriptor.js";
import { openCodeGoModelPolicy } from "./opencode/model-policy.js";
import { createOpencodeProvider } from "./opencode/bundle.js";
import { githubDescriptor } from "./github/descriptor.js";
import { createGithubProvider } from "./github/bundle.js";
import { moonshotDescriptor } from "./moonshot/descriptor.js";
import {
  kimiApiKeyModelPolicy,
  kimiCodeCnModelPolicy,
  kimiCodeGlobalModelPolicy,
} from "./moonshot/model-policy.js";
import { createMoonshotProvider } from "./moonshot/bundle.js";
import {
  compatibleKeyDescriptor,
  compatibleKeyId,
} from "./compatible-api-key/descriptor.js";
import { openRouterDescriptor, openRouterModelPolicy } from "./openrouter/index.js";
import { deepSeekDescriptor, deepSeekModelPolicy } from "./deepseek/index.js";
import {
  alibabaDescriptor,
  aliyunApiKeyModelPolicy,
  aliyunCodingPlanModelPolicy,
  aliyunTokenPlanModelPolicy,
  aliyunTokenPlanSubscriptionModelPolicy,
  createAlibabaProvider,
} from "./alibaba/index.js";
import { genericModelPolicy } from "./custom-templates/generic.js";
import { newApiModelPolicy } from "./new-api/model-policy.js";

const compatibleKeyModelPolicy: ProviderOfferingModelPolicy = {
  ...genericModelPolicy,
  offeringId: compatibleKeyId,
};

interface BuiltInProviderSpec {
  readonly descriptor: ProviderDescriptor;
  readonly modelPolicies: readonly ProviderOfferingModelPolicy[];
  readonly create?: (services: ServiceResolver) => ProviderContribution;
}

/**
 * Single authoritative registry of built-in providers and custom provider
 * templates. `catalog.ts` derives `providerCatalog`, `providerIds`,
 * and `authMethods` directly from this list.
 */
const builtInProviderSpecs: readonly BuiltInProviderSpec[] = [
  {
    descriptor: openAiDescriptor,
    modelPolicies: [codexModelPolicy, openAiApiKeyModelPolicy],
    create: createOpenAiProvider,
  },
  {
    descriptor: zaiDescriptor,
    modelPolicies: [bigmodelCodingPlanModelPolicy, zaiCodingPlanModelPolicy],
    create: createZaiProvider,
  },
  {
    descriptor: xAiDescriptor,
    modelPolicies: [grokBuildModelPolicy],
    create: createXAiProvider,
  },
  {
    descriptor: googleDescriptor,
    modelPolicies: [antigravityModelPolicy, geminiModelPolicy],
    create: createGoogleProvider,
  },
  {
    descriptor: anthropicDescriptor,
    modelPolicies: [claudeModelPolicy],
    create: createAnthropicProvider,
  },
  {
    descriptor: opencodeDescriptor,
    modelPolicies: [openCodeGoModelPolicy],
    create: createOpencodeProvider,
  },
  {
    descriptor: githubDescriptor,
    modelPolicies: [],
    create: createGithubProvider,
  },
  {
    descriptor: moonshotDescriptor,
    modelPolicies: [
      kimiCodeCnModelPolicy,
      kimiCodeGlobalModelPolicy,
      kimiApiKeyModelPolicy,
    ],
    create: createMoonshotProvider,
  },
  {
    descriptor: compatibleKeyDescriptor,
    modelPolicies: [compatibleKeyModelPolicy],
  },
  {
    descriptor: deepSeekDescriptor,
    modelPolicies: [deepSeekModelPolicy],
  },
  { descriptor: openRouterDescriptor, modelPolicies: [openRouterModelPolicy] },
  {
    descriptor: alibabaDescriptor,
    modelPolicies: [
      aliyunApiKeyModelPolicy,
      aliyunTokenPlanModelPolicy,
      aliyunCodingPlanModelPolicy,
      aliyunTokenPlanSubscriptionModelPolicy,
    ],
    create: createAlibabaProvider,
  },
];

export const builtInProviderDescriptors: readonly ProviderDescriptor[] =
  builtInProviderSpecs.map(spec => spec.descriptor);

export const builtInProviderModelPolicies: ReadonlyMap<
  string,
  ProviderOfferingModelPolicy
> = new Map(
  builtInProviderSpecs.flatMap(spec =>
    spec.modelPolicies.map(
      policy => [`${spec.descriptor.provider}\0${policy.offeringId}`, policy] as const,
    ),
  ),
);

export const customTemplatePolicies: Readonly<
  Record<"generic" | "new-api", ProviderOfferingModelPolicy>
> = {
  generic: genericModelPolicy,
  "new-api": newApiModelPolicy,
};

export type ProviderContributionList = ProviderContribution[] & {
  [PROVIDER_CONTRIBUTION_EXTRAS]?: ProviderContributionExtras;
};

/**
 * Collects all built-in provider contributions together with custom template
 * policies for `ProviderRegistry`.
 */
export function createProviderContributions(
  services: ServiceResolver,
): ProviderContribution[] {
  const list: ProviderContributionList = builtInProviderSpecs.map(spec => {
    if (spec.create) {
      const contribution = spec.create(services);
      return spec.modelPolicies.length && !contribution.modelPolicies
        ? { ...contribution, modelPolicies: spec.modelPolicies }
        : contribution;
    }
    return {
      descriptor: spec.descriptor,
      ...(spec.modelPolicies.length ? { modelPolicies: spec.modelPolicies } : {}),
    };
  });
  Object.defineProperty(list, PROVIDER_CONTRIBUTION_EXTRAS, {
    value: {
      templatePolicies: customTemplatePolicies,
    } satisfies ProviderContributionExtras,
    enumerable: false,
  });
  return list;
}
