import { describe, expect, it } from "vitest";
import { extractPrompt } from "../src/code.js";

const py = (source: string, name = "Bot.prompt") => extractPrompt(source, name, "a.py");
const bot = 'class Bot:\n    ROLE = "You are a baker."\n\n    def prompt(self, x):\n        return f"{self.ROLE} About {x}."\n';

describe("a text of the class a prompt is in", () => {
  it("is filled in from self, cls and this", () => {
    expect(py(bot)).toMatchObject({ template: "You are a baker. About {{x}}.", vars: ["x"], inlined: ["Bot.ROLE"] });
    expect(py(bot.replace("self.ROLE", "cls.ROLE").replace("def prompt(self", "@classmethod\n    def prompt(cls")).template).toBe("You are a baker. About {{x}}.");
    const ts = 'export class Bot {\n  private readonly role = "You are a baker.";\n\n  prompt(x: string) {\n    return `${this.role} About ${x}.`;\n  }\n}\n';
    expect(extractPrompt(ts, "Bot.prompt", "a.ts").template).toBe("You are a baker. About {{x}}.");
  });

  it("is left to the test when it may be another one when the app runs", () => {
    for (const more of ['\n    def strict(self):\n        self.ROLE = "You are strict."\n', '\n\nclass Cook(Bot):\n    ROLE = "You are a cook."\n'])
      expect(py(bot + more)).toMatchObject({ template: "{{self_ROLE}} About {{x}}.", filled: { self_ROLE: "{self.ROLE}" } });
    // a value of another class, or one that isn't a text
    expect(py(bot.replace('"You are a baker."', "load()")).vars).toEqual(["self_ROLE", "x"]);
    expect(py('class Other:\n    ROLE = "x"\n\n\n' + bot.replace('    ROLE = "You are a baker."\n', "")).vars).toEqual(["self_ROLE", "x"]);
  });
});
