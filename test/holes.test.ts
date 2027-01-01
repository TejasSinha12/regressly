import { describe, expect, it } from "vitest";
import { extractPrompt } from "../src/code.js";

const py = (source: string) => extractPrompt(`P = ${source}\n`, "P", "a.py");
const ts = (source: string) => extractPrompt(`const P = ${source};\n`, "P", "a.ts");

describe("code inside a placeholder", () => {
  it("ends at its own brace in Python, not at one inside it", () => {
    const rules = py(`f"Rules:\\n{', '.join(f'- {r}' for r in rules)}\\nBe kind."`);
    expect(rules.template).toBe("Rules:\n{{join_f_for_r_in_rules}}\nBe kind.");
    expect(rules.filled).toEqual({ join_f_for_r_in_rules: "{', '.join(f'- {r}' for r in rules)}" });
    expect(py(`f"""Order: {json.dumps({'id': order})}, {totals.get("a", {})} ok."""`).template).toBe("Order: {{json_dumps_order}}, {{totals_get}} ok.");
    expect(py(`f"Name: {name:>{width}}, {price:,.2f} ok."`).template).toBe("Name: {{name}}, {{price}} ok.");
  });

  it("ends at its own brace in JS, not at one in a text", () => {
    expect(ts('`Rules: ${rules.map((r) => `- ${r} }`).join("}")} ok.`').template).toMatch(/^Rules: \{\{\w+\}\} ok\.$/);
  });

  it("is the text itself when it holds nothing else", () => {
    expect(ts('`Answer as ${"```"}json, ${\'at most\'} ${3} lines.`')).toMatchObject({ template: "Answer as ```json, at most 3 lines.", vars: [] });
    expect(py(`f"Answer as {'\`\`\`'}json with {'{'}id{'}'}."`)).toMatchObject({ template: "Answer as ```json with {id}.", vars: [] });
    expect(ts('`Hi ${"a" + name}.`').vars).toHaveLength(1);
  });

  it("may use the quotes of its own f-string, as Python 3.12 allows", () => {
    expect(py(`f"Order {order["id"]} for {", ".join(names)}. Be kind."`).template).toBe("Order {{order}} for {{join_names}}. Be kind.");
    expect(py(`f"As {{"id": {id}}}."`).template).toBe("As {");
  });

  it("is read in a template string of Python 3.14", () => {
    expect(py(`t"You talk to {name}. Be kind."`)).toMatchObject({ template: "You talk to {{name}}. Be kind.", vars: ["name"] });
  });
});
