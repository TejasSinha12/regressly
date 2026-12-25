import { describe, expect, it } from "vitest";
import { closest } from "../src/typo.js";

describe("the name a misspelled one was meant to be", () => {
  it("counts two swapped letters as one mistake", () => {
    expect(closest("tset", ["test", "scan"])).toBe("test");
    expect(closest("exepct", ["expect", "cases"])).toBe("expect");
  });

  it("doesn't guess when nothing is close", () => {
    expect(closest("temp", ["test", "scan"])).toBeUndefined();
    expect(closest("max_tokens", ["max-tokens"])).toBe("max-tokens");
  });
});
