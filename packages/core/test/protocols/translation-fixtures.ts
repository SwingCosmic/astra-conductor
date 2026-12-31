import type {
  ChatBindingFingerprint,
  ChatDecodeContext,
  ChatProtocolId,
  PortableHistoryMessage,
} from "../../src/protocols/translation/types.js";

export function makeFingerprint(protocol: ChatProtocolId): ChatBindingFingerprint {
  return {
    providerId: "prov-1",
    offeringId: "off-1",
    accountId: "acc-1",
    protocol,
    upstreamModelId: "model-x",
    bindingRevision: "rev-1",
  };
}

export function makeDecodeContext(
  protocol: ChatProtocolId,
  reasoningDisplay: ChatDecodeContext["reasoningDisplay"] = {
    thinkingEnabled: true,
    mode: "full",
  },
): ChatDecodeContext {
  return {
    protocol,
    bindingFingerprint: makeFingerprint(protocol),
    reasoningDisplay,
    callId: "call-1",
    stepIndex: 0,
    attemptIndex: 1,
  };
}

export function makeMessage(
  role: PortableHistoryMessage["role"],
  parts: PortableHistoryMessage["parts"],
): PortableHistoryMessage {
  return { role, parts };
}

export const historyWithNoise: PortableHistoryMessage[] = [
  makeMessage("user", [{ kind: "text", text: "Hello" }]),
  makeMessage("user", [{ kind: "text", text: "Follow-up" }]),
  makeMessage("assistant", [
    { kind: "reasoning", text: "private thought" },
    { kind: "tool" },
    { kind: "step-boundary" },
    { kind: "notice", text: "notice" },
    { kind: "text", text: "Answer" },
  ]),
  makeMessage("user", [{ kind: "text", text: "Next Q" }]),
];
