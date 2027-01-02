import { AppError } from "@astra-conductor/core/internal";
import { estimateTextTokens } from "./budget.js";
import { matches, type PromptFacts } from "./condition.js";
import type { PromptBundleRevision } from "./loader.js";
import type { PromptOmittedBlock } from "./snapshot.js";
import { renderTemplate, type PromptVariables } from "./template.js";

export interface CompositionInput {
  facts: PromptFacts;
  variables: PromptVariables;
  localTools: ReadonlySet<string>;
}

type Unit = PromptBundleRevision["units"][number];

export interface PromptBlock {
  blockId: string;
  slotId: string;
  sourceRef: string;
  revisionId: string;
  kind: Unit["kind"];
  segment: Unit["segment"];
  required: boolean;
  priority: number;
  text: string;
  estimatedTokens: number;
}

export interface PromptComposition {
  recipeId: PromptBundleRevision["recipeId"];
  revision: string;
  blocks: PromptBlock[];
  omitted: PromptOmittedBlock[];
}

export class PromptComposer {
  constructor(private readonly bundle: PromptBundleRevision) {}

  compose({ facts, variables, localTools }: CompositionInput): PromptComposition {
    const blocks: PromptBlock[] = [];
    const omitted: PromptOmittedBlock[] = [];
    for (const unit of this.bundle.units) {
      if (unit.injectWhen && !matches(unit.injectWhen, facts)) {
        omitted.push({ blockId: unit.id, reason: "condition" });
        continue;
      }
      // Never satisfy local tool guidance with a vendor tool of the same name.
      if (unit.requiresTools?.some(name => !localTools.has(name))) {
        omitted.push({ blockId: unit.id, reason: "missing-local-tool" });
        continue;
      }
      if (unit.requiredVars.some(key => variables[key] == null))
        throw new AppError("service-unavailable", "缺少提示词所需的宿主信息");
      const text = renderTemplate(unit.nodes, variables);
      if (!text) {
        if (unit.required)
          throw new AppError("service-unavailable", "缺少必需的提示词内容");
        omitted.push({ blockId: unit.id, reason: "empty" });
        continue;
      }
      blocks.push({
        blockId: unit.id,
        slotId: unit.slotId,
        sourceRef: unit.templatePath,
        revisionId: unit.revision,
        kind: unit.kind,
        segment: unit.segment,
        required: unit.required,
        priority: unit.priority,
        text,
        estimatedTokens: estimateTextTokens(text),
      });
    }
    return {
      recipeId: this.bundle.recipeId,
      revision: this.bundle.revision,
      blocks,
      omitted,
    };
  }
}

/** Core owns protocol-specific encoding. Only rendered text enters the system slot. */
export class PromptCompiler {
  compile(composition: PromptComposition) {
    const segment = (name: Unit["segment"]) =>
      composition.blocks
        .filter(block => block.segment === name)
        .map(block => block.text)
        .join("\n\n");
    const stablePrefix = segment("stable");
    const systemPrompt = [stablePrefix, segment("task"), segment("dynamic")]
      .filter(Boolean)
      .join("\n\n");
    return { systemPrompt, stablePrefix, composition };
  }
}
