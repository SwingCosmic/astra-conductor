import type {
  ChatDecodeContext,
  ChatProtocolTranslator,
  ChatProtocolStreamDecoder,
  NormalizedStopReason,
} from "./types.js";
import { createStopReasonNormalizer } from "./stop-reason.js";

export interface DecoderContext extends ChatDecodeContext {
  normalizeStopReason: ChatProtocolTranslator["normalizeStopReason"];
}

export interface TranslatorDefinition
  extends Pick<
    ChatProtocolTranslator,
    "protocol" | "encodeRequest" | "extractSystemPrompt"
  > {
  readonly stopReasons: Readonly<Record<string, NormalizedStopReason>>;
  createStreamDecoder(context: DecoderContext): ChatProtocolStreamDecoder;
}

/** Compatible gateways may emit another endpoint's finish reason. */
export function createTranslators(
  definitions: readonly TranslatorDefinition[],
): ChatProtocolTranslator[] {
  const normalizeStopReason = createStopReasonNormalizer(
    definitions.map(d => d.stopReasons),
  );
  return definitions.map(
    ({ protocol, encodeRequest, extractSystemPrompt, createStreamDecoder }) => {
      const createDecoder = (context: ChatDecodeContext) =>
        createStreamDecoder({ ...context, normalizeStopReason });
      return {
        protocol,
        encodeRequest,
        extractSystemPrompt,
        normalizeStopReason,
        createStreamDecoder: createDecoder,
        decodeJsonResponse(context, payload) {
          const decoder = createDecoder(context);
          const events = decoder.pushJsonResponse(payload);
          const final = decoder.finish(false);
          return { events: [...events, ...final.events], summary: final.summary };
        },
      };
    },
  );
}
