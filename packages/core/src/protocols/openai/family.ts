import { plainErrorShell, readErrorType } from "../shared.js";
import type { NativeFamily } from "../types.js";

/** The OpenAI family: no version header, plain error shell. */
export const openAiFamily: NativeFamily = {
  family: "openai",
  versionHeaders: () => ({}),
  readErrorType,
  formatError: plainErrorShell,
};
