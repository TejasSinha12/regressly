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

/** A phrase of up to this many words, said this often in a row, is a model going round in circles. */
const PHRASE = 12;
const TIMES = 4;

/**
 * What an answer says again and again: a sentence of four words or more that it has twice, or a phrase it can't get away
 * from ("and then and then and then"). Small models, and large ones at their token limit, end up in such a loop.
 */
export function repeatsIn(text: string, sentences: string[]): { text: string; times: number }[] {
  const seen = new Map<string, { text: string; times: number }>();
  for (const sentence of sentences) {
    const words = sentence.toLowerCase().match(/[\p{L}\p{N}\p{M}'’]+/gu) ?? [];
    // Chinese and Japanese put no spaces between words
    if (words.length < 4 && !(words.join("").length >= 8 && /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u.test(sentence))) continue;
    const known = seen.get(words.join(" "));
    if (known) known.times++;
    else seen.set(words.join(" "), { text: sentence, times: 1 });
  }
  const twice = [...seen.values()].filter((s) => s.times > 1);
  if (twice.length) return twice;
  const words = text.toLowerCase().match(/[\p{L}\p{M}'’]+|\p{N}+/gu) ?? [];
  for (let size = 1; size <= PHRASE; size++) {
    // how many words in a row are the same as those `size` words before them
    let same = 0;
    for (let i = size; i < words.length; i++) {
      same = words[i] === words[i - size] ? same + 1 : 0;
      if (same < size * (TIMES - 1)) continue;
      const start = i - same - size + 1;
      while (i + 1 < words.length && words[i + 1] === words[i + 1 - size]) (i++, same++);
      // "0 0 0 0" is a row of a table, not a loop
      const phrase = words.slice(start, start + size);
      if (phrase.some((w) => /\p{L}/u.test(w))) return [{ text: phrase.join(" "), times: Math.floor(same / size) + 1 }];
      same = 0;
    }
  }
  return [];
}
