import { describe, expect, it } from "vitest";
import { parseCheck, runCheck } from "../src/checks.js";

const run = (check: string, text: string) => runCheck(parseCheck({ [check]: true }, "t"), text);

describe("no-placeholders", () => {
  it("finds what is left to fill in", () => {
    expect(run("no-placeholders", "Dear [Customer Name],\nYour order {{order_id}} ships on <insert date>.\n\nBest,\n[Your Name]\n[Your Name]")).toEqual({
      check: "no-placeholders",
      pass: false,
      reason: "answer still has [Customer Name], {{order_id}}, <insert date> (and 1 more) to fill in",
    });
    for (const text of ["Hi {first_name}!", "Costs ${price}", "Signed: ________", "Lorem ipsum dolor"]) expect([text, run("no-placeholders", text).pass]).toEqual([text, false]);
  });

  it("leaves brackets with a meaning alone", () => {
    for (const text of ["As said [1], it [sic] works.", "See [your account](https://acme.com/me)", "{\"a\": 1}", "a < b and c > d", "snake__case", "<b>Hi</b> you"]) {
      expect([text, run("no-placeholders", text).pass]).toEqual([text, true]);
    }
    expect(() => parseCheck({ "no-placeholders": "yes" }, "t")).toThrow('"no-placeholders" takes true');
  });
});

describe("no-emoji", () => {
  it("names those it finds, each once", () => {
    expect(run("no-emoji", "Done! 🎉🎉 Thanks 👍🏽 ❤️ 🇮🇳 1️⃣ 👨‍👩‍👧 ✅")).toEqual({ check: "no-emoji", pass: false, reason: "answer has 🎉 👍🏽 ❤️ 🇮🇳 1️⃣ and 2 more" });
    expect(run("no-emoji", "I ❤ it").pass).toBe(false);
  });

  it("leaves signs of plain text alone", () => {
    expect(run("no-emoji", "© 2027 Acme™, 1 → 2, ✓ done, #1, 5*, café, नमस्ते, :-)").pass).toBe(true);
  });
});
