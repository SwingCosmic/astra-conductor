import { plainErrorShell, readErrorType } from "../shared.js";
import type { NativeFamily } from "../types.js";

/** The Gemini family: no version header, plain error shell. */
export const geminiFamily: NativeFamily = {
  family: "gemini",
  versionHeaders: () => ({}),
  readErrorType,
  formatError: plainErrorShell,
};
