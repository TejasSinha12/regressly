/** The Markdown models use without being asked, which shows as stray signs in an SMS, an email, a plain text field or a voice. */
const SIGNS: [kind: string, sign: RegExp][] = [
  ["a heading", /^ {0,3}#{1,6}[ \t]+\S.*$/m],
  // 2 ** 3 and __init__ are not bold
  ["bold text", /\*\*(?=[^\s*])[^*\n]+\*\*|(?<![\p{L}\p{N}_])__(?=[^\s_])[^_\n]*[ \t][^_\n]*__(?![\p{L}\p{N}_])/u],
  ["italic text", /(?<![*\p{L}\p{N}\\])\*(?=[^\s*])[^*\n]*[^\s*]\*(?![*\p{L}\p{N}])/u],
  // only around several words: _name_ may be a placeholder
  ["italic text", /(?<![\p{L}\p{N}_\\])_(?=[^\s_])[^_\n]*[ \t][^_\n]*(?<=\S)_(?![\p{L}\p{N}_])/u],
  ["struck-out text", /~~(?=[^\s~])[^~\n]+~~/],
  ["a list", /^[ \t]*[-*+][ \t]+\S.*$/m],
  ["code", /```.*|`[^`\n]+`/],
  ["a link", /\[[^\]\n]+\]\([^)\s]+\)/],
  ["a table", /^[ \t]*\|.*\|[ \t]*$/m],
  ["a quote", /^ {0,3}>[ \t].*$/m],
  ["a line", /^ {0,3}(?:-{3,}|\*{3,}|_{3,})[ \t]*$/m],
];

/** Each kind of Markdown in a text, with the first piece of it. Numbered lists are left out: people write "1." in plain text too. */
export function markdownIn(text: string): { kind: string; example: string }[] {
  const found = new Map<string, string>();
  for (const [kind, sign] of SIGNS) {
    const match = found.has(kind) ? null : sign.exec(text);
    if (match) found.set(kind, match[0].trim());
  }
  return [...found].map(([kind, example]) => ({ kind, example }));
}
