import { AppError } from "../errors.js";
import type {
  ProtocolRequestContext,
  ProtocolRequestDraft,
  ProviderOfferingModelPolicy,
  RequestPlan,
} from "./model-policy.js";

export interface ServerToolIntent {
  readonly name: string;
  readonly activation: "automatic" | "declaration";
}

// Pin client-supplied fields only. The provider can independently supply other tools.
const controlledFields = [
  "tools",
  "tool_choice",
  "toolChoice",
  "parallel_tool_calls",
  "max_tool_calls",
  "functions",
  "function_call",
  "toolConfig",
  "tool_config",
  "mcp_servers",
  "web_search_options",
  "webSearchOptions",
  "enable_search",
  "enable_code_interpreter",
  "search_options",
  "plugins",
];

export function resolveServerTools(
  intents: readonly ServerToolIntent[],
  policy: ProviderOfferingModelPolicy | undefined,
  context: ProtocolRequestContext,
) {
  if (!context.plan.chat) throw new AppError("validation", "当前协议不支持对话工具");
  const declarations = new Set<string>();
  const effective = new Set<string>();
  for (const tool of intents) {
    if (tool.activation === "automatic") effective.add(tool.name);
    else declarations.add(tool.name);
  }
  for (const name of effective) declarations.delete(name);
  const encoded = declarations.size
    ? policy?.encodeServerTools?.(declarations, context)
    : undefined;
  for (const name of encoded?.names ?? []) {
    if (!declarations.has(name))
      throw new AppError("validation", "工具声明超出本次授权范围");
    effective.add(name);
  }

  return {
    names: Object.freeze([...effective]),
    fields: encoded?.fields,
    chat: context.plan.chat,
  };
}

export function bindServerTools(
  tools: ReturnType<typeof resolveServerTools>,
  plan: RequestPlan,
  draft: ProtocolRequestDraft,
): { plan: RequestPlan; draft: ProtocolRequestDraft } {
  const forbidden = new Set(plan.constraints.forbiddenFields);
  const fields =
    typeof tools.fields === "function" ? tools.fields(draft) : (tools.fields ?? {});
  for (const key of controlledFields) {
    if (Object.hasOwn(draft.body, key)) {
      throw new AppError("validation", "请求扩展不能修改本轮工具或工具选择约束");
    }
    if (!Object.hasOwn(fields, key)) forbidden.add(key);
  }
  return {
    plan: {
      ...plan,
      chat: { ...tools.chat, serverTools: tools.names },
      constraints: {
        ...plan.constraints,
        requiredFields: { ...plan.constraints.requiredFields, ...fields },
        forbiddenFields: [...forbidden],
      },
    },
    draft: { ...draft, body: { ...draft.body, ...fields } },
  };
}
