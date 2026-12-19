import { expect, it } from "vitest";
import { hasAsciiControl, hasC0Control } from "../src/common/index.js";

it("distinguishes C0 controls from DEL without rejecting non-ASCII text", () => {
  for (let code = 0; code <= 0xff; code++) {
    const value = `前${String.fromCharCode(code)}后`;
    expect(hasC0Control(value)).toBe(code < 32);
    expect(hasAsciiControl(value)).toBe(code < 32 || code === 127);
  }
});
