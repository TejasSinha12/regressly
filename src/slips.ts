/** Slips of a model that no app wants to pass on, each found without a second model. */

/** What a template leaves for somebody to fill in. */
const BLANKS = [
  /\{\{[^{}\n]+\}\}|\$\{[^{}\n]+\}|(?<![\p{L}\p{N}$])\{[A-Za-z][A-Za-z0-9_ ]*\}/gu,
  // [Your Name], but not [1], [sic] or the text of a [link](https://acme.com)
  /\[(?:your|my|our|insert|enter|add|recipient|customer|client|company|business|name|first name|last name|full name|date|time|phone|email|e-mail|address|order|product|title|job|position|amount|number|sender|signature|contact|city|website|url|link|placeholder)\b[^[\]\n]{0,60}\](?!\()/giu,
  /<(?:your|insert|enter|add)\b[^<>\n]{0,60}>/giu,
  // a line to write on, after its label: "Signed: ______"
  /(?<=[\p{L}\p{N}:][ \t]?)_{4,}/gu,
  /\blorem ipsum\b/giu,
];

/** The blanks an answer still has, such as [Your Name] or {{order_id}}, each once. */
export function blanksIn(text: string): string[] {
  const found = BLANKS.flatMap((blank) => [...text.matchAll(blank)].map((m) => ({ text: m[0], at: m.index })));
  return [...new Set(found.sort((a, b) => a.at - b.at).map((f) => f.text))];
}

/** What shows as a small picture: 👍, ❤️, a flag, 1️⃣. Not ©, ™ or an arrow, which are plain text on their own. */
const EMOJI = /\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3|(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F|(?=[\u2600-\u27BF])\p{Extended_Pictographic})(?:\p{Emoji_Modifier}|\uFE0F|\u200D\p{Extended_Pictographic})*/gu;

/** The emoji of an answer, each once. */
export const emojiIn = (text: string): string[] => [...new Set(text.match(EMOJI) ?? [])];
