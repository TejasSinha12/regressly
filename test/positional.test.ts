import { describe, expect, it } from "vitest";
import { extractPrompt } from "../src/code.js";

const py = (source: string) => extractPrompt(`${source}\n`, "P", "a.py");

describe(".format() with values by their place", () => {
  it("has them as vars named after the code there", () => {
    expect(py('P = "You are a {}. Be {}, {name}.".format(role, tone, name=x)')).toMatchObject({ template: "You are a {{role}}. Be {{tone}}, {{name}}.", vars: ["name", "role", "tone"] });
    expect(py('P = "Be {1}. You are a {0}, {0!r}.".format(role, user.tone)')).toMatchObject({ template: "Be {{user_tone}}. You are a {{role}}, {{role}}.", filled: { user_tone: "{user.tone}" } });
    expect(py('def P(x):\n    return """It costs {:.2f} for {}.""".format(price, "two days").strip()').template).toBe("It costs {{price}} for two days.");
  });

  it("keeps the braces the text writes twice", () => {
    expect(py('P = \'Answer {{"id": {}}} as {{}} for {name}.\'.format(order, name=n)')).toMatchObject({ template: 'Answer {"id": {{order}}} as {} for {{name}}.', vars: ["order", "name"] });
  });

  it("is not read when the call doesn't say what goes where", () => {
    expect(() => py('P = "You are a {}. Be {}.".format(*parts)')).toThrow("a string with {} in it, then .format()");
    expect(() => py('P = "You are a {}. Be {}.".format(role)')).toThrow("a string with {} in it");
  });

  it("leaves other texts alone", () => {
    expect(py('P = "Answer with {} when nothing fits."').template).toBe("Answer with {} when nothing fits.");
    expect(py('P = "Hi {name}.".format(name=x)').template).toBe("Hi {{name}}.");
  });
});
