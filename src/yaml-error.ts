import type { YAMLParseError } from "yaml";

/** What to do about the slips people make most, by the words the YAML reader uses for them. */
const HINTS: [words: RegExp, hint: string][] = [
  // { path: items[0].sku }
  [/Unexpected flow-(?:seq|map)-start/, 'a "[" or "{" inside { ... } or [ ... ] starts a new list or map; put quotes around that text, e.g. path: "items[0].sku"'],
  // prompt: Note: be kind
  [/Nested mappings are not allowed in compact mappings/, 'a ": " inside a text starts a new key; put quotes around the text'],
  // prompt: !important: be kind
  [/Unresolved tag/, 'a "!" at the start of a text has a meaning in YAML; put quotes around the text'],
  // two files in one
  [/multiple documents/, "a test file is one document: move what comes after the --- to a file of its own"],
  // contains: twice in one check, or a case copied without its dash
  [/Map keys must be unique/, "the key is there twice; remove one, or start a new list item with a dash"],
  // not-contains: *bold*
  [/Unresolved alias|Aliased anchor not found/, 'a "*" at the start of a text has a meaning in YAML; put quotes around the text'],
  [/Plain value cannot start with/, "put quotes around the text"],
  // prompt: |You are kind
  [/Block scalar header includes extra characters/, 'after a "|" or ">", the text starts on the next line, indented'],
  // prompt: "Hi" there
  [/Unexpected scalar at node end/, "quotes must go around the whole text, or around none of it"],
  // regex: "\\d+"
  [/Invalid escape sequence/, "use single quotes, or none: in double quotes a backslash must be written twice"],
  [/Tabs are not allowed as indentation/, "indent with spaces"],
  [/without - indicator|All mapping items must start at the same column|Implicit keys need to be on a single line|Implicit map keys need to be followed by map values/, "check that the line starts at the same column as its neighbours, and that its key ends with a colon"],
];

/**
 * Where a quote or bracket that is never closed was opened. The reader only notices at the end of the file, or at the next
 * quote, which can be many lines further down.
 */
function openedAt(what: string, lines: string[]): { line: number; what: string } | undefined {
  const quote = /Missing closing (["'])/.exec(what)?.[1];
  const count = (line: string, chars: string) => [...line.replace(/\\./g, "")].filter((c) => chars.includes(c)).length;
  if (quote) {
    const n = lines.findIndex((line) => !/^\s*#/.test(line) && count(line, quote) % 2 === 1);
    return n < 0 ? undefined : { line: n + 1, what: `a ${quote} is never closed` };
  }
  if (!/^Flow (?:sequence|map)/.test(what)) return undefined;
  const [open, close] = what.startsWith("Flow map") ? "{}" : "[]";
  const bare = lines.map((line) => line.replace(/"(?:[^"\\]|\\.)*"|'[^']*'|(?:^|\s)#.*/g, ""));
  const n = bare.findIndex((line) => count(line, open) > count(line, close));
  return n < 0 ? undefined : { line: n + 1, what: `a ${open} is never closed` };
}

/** A YAML mistake in words a person can act on: what is wrong, the line it is on with its neighbours, and often how to fix it. */
export function yamlProblem(error: unknown, text: string): string {
  const { message, linePos } = error as YAMLParseError;
  const said = message
    .split("\n")[0]
    .replace(/ at line \d+, column \d+:?$/, "")
    .replace(/^Source contains multiple documents.*/, "the file has multiple documents");
  const lines = text.split(/\r?\n/);
  const opened = openedAt(said, lines);
  const what = opened?.what ?? said;
  const hint = HINTS.find(([words]) => words.test(what))?.[1];
  const at = opened?.line ?? linePos?.[0].line;
  if (!at) return hint ? `${what} (${hint})` : what;
  const shown = [at - 2, at - 1, at].filter((n) => n >= 1 && lines[n - 1]?.trim());
  const width = String(at).length;
  const cut = (line: string) => (line.length > 110 ? `${line.slice(0, 109)}…` : line);
  return `${what}, at line ${at}${hint ? ` (${hint})` : ""}\n${shown.map((n) => `\n${n === at ? ">" : " "} ${String(n).padStart(width)} | ${cut(lines[n - 1])}`).join("")}\n`;
}
