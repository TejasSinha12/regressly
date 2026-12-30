/** The Markdown models use without being asked, which shows as stray signs in an SMS, an email, a plain text field or a voice. */
const SIGNS: [kind: string, sign: RegExp][] = [
  ["a heading", /^ {0,3}#{1,6}[ \t]+\S.*$/m],
  // 2 ** 3 and __init__ are not bold
  ["bold text", /\*\*(?=[^\s*])[^*\n]+\*\*|(?<![\p{L}\p{N}_])__(?=[^\s_])[^_\n]*[ \t][^_\n]*__(?![\p{L}\p{N}_])/u],
  ["italic text", /(?<![*\p{L}\p{N}\\])\*(?=[^\s*])[^*\n]*[^\s*]\*(?![*\p{L}\p{N}])/u],
  ["a list", /^[ \t]*[-*+][ \t]+\S.*$/m],
  ["code", /```.*|`[^`\n]+`/],
  ["a link", /\[[^\]\n]+\]\([^)\s]+\)/],
  ["a table", /^[ \t]*\|.*\|[ \t]*$/m],
  ["a quote", /^ {0,3}>[ \t].*$/m],
  ["a line", /^ {0,3}(?:-{3,}|\*{3,}|_{3,})[ \t]*$/m],
];

/** Each kind of Markdown in a text, with the first piece of it. Numbered lists are left out: people write "1." in plain text too. */
export function markdownIn(text: string): { kind: string; example: string }[] {
  return SIGNS.flatMap(([kind, sign]) => {
    const match = sign.exec(text);
    return match ? [{ kind, example: match[0].trim() }] : [];
  });
}
