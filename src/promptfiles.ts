import { type Include, JinjaError, jinjaVars } from "./jinja.js";
import { placeholders } from "./suite.js";

/**
 * Prompts an app keeps in files of their own: prompts/system.md, triage.prompt, answer.md.jinja. 21 of 46 real apps do
 * that for some or all of their prompts. A test points at one with prompt: { file: ... }, without a name.
 */

const TEXT_FILE = /\.(?:md|txt|prompt|jinja2?|j2|mustache|hbs|tmpl)$/i;
/** Files about the project, and rules for coding agents: they sit in a prompts folder too, and are no prompts of the app. */
const ABOUT = /^(?:readme|changelog|contributing|license|notice|security|agents|claude|skill|todo|index)\b/i;
const FOLDER = /^(?:.*[-_])?prompts?(?:[-_]templates?)?$/i;
const NAME = /prompt|^(?:.*[-_. ])?(?:system|instructions?|persona)(?:[-_]message)?$/i;

/** Is this the path of a file that holds one prompt? `path` is relative to the folder that is searched. */
export function isPromptFile(path: string): boolean {
  const parts = path.split(/[\\/]/);
  const file = parts.pop()!;
  if (!TEXT_FILE.test(file) || ABOUT.test(file)) return false;
  // docs/prompts.md is a page about prompts
  const stem = file.slice(0, file.indexOf(".", 1));
  return parts.some((p) => FOLDER.test(p)) || (NAME.test(stem) && !parts.some((p) => /^docs?$/i.test(p)));
}

export interface PromptFile {
  vars: string[];
  /** Placeholders of Python's .format(), {topic}: vars of a test that says format: true. */
  single?: string[];
  /** A Jinja template: a test says jinja: true. */
  jinja?: true;
  unreadable?: string;
}

/** What a test can do with the text of a prompt file. `at` is its path, and `include` reads the files it includes. */
export function readPromptFile(text: string, include?: Include, at?: string): PromptFile {
  const vars = [...new Set(placeholders(text))];
  // {% if x %}, {{#each items}}: a template with parts that come and go
  if (/\{%-?\s*\w/.test(text)) {
    try {
      return { vars: jinjaVars(text, include, at), jinja: true };
    } catch (error) {
      if (!(error instanceof JinjaError)) throw error;
      return { vars, unreadable: error.message };
    }
  }
  const block = /\{\{\s*[#^>]\s*(\w+)[^}]*\}\}/.exec(text);
  if (block) return { vars, unreadable: `a template with ${block[0].length > 40 ? block[0].slice(0, 37) + "..." : block[0]}, which only the app fills in` };
  const single = [...new Set([...text.matchAll(/(?<![{$\\])\{([A-Za-z_]\w*)\}(?!\})/g)].map((m) => m[1]))];
  return { vars, ...(single.length ? { single } : {}) };
}
