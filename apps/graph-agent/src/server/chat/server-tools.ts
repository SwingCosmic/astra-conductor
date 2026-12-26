import type { ModelRequestPreviewServerTools } from "@astra-conductor/contract/graph-agent";
import {
  filterLocalToolsByServerTools,
  type LocalToolCandidate,
} from "../models/server-tool-filter.js";

// The mode limits host dispatch only. Automatic vendor tools may also exist outside this list.
export function resolveChatTools<T extends LocalToolCandidate>(
  configured: ModelRequestPreviewServerTools,
  encoded: readonly string[],
  localTools: readonly T[],
  requiredLocalName?: string,
) {
  const effective = new Set(encoded);
  const excluded = [...configured.excluded];
  const matched = configured.matched.filter(tool => {
    if (effective.has(tool.name)) return true;
    let reason = "当前绑定没有适用的原生工具声明";
    if (tool.name === "web_extractor" || tool.name === "web_fetch") {
      reason = "网页读取需同时启用联网搜索，并满足当前型号的思考要求";
    } else if (
      tool.name === "code_interpreter" &&
      configured.protocol === "openai-chat"
    ) {
      reason = "当前端点的代码解释器需开启思考并使用流式输出";
    } else if (
      tool.name === "code_interpreter" &&
      configured.protocol === "openai-responses"
    ) {
      reason = "当前绑定的代码解释器需要开启思考";
    }
    excluded.push({ ...tool, code: "adapter-unavailable", reason });
    return false;
  });
  const filtered = filterLocalToolsByServerTools(matched, localTools, requiredLocalName);
  return { serverTools: { ...configured, matched, excluded }, localTools: filtered };
}
