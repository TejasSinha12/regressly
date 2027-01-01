/**
 * What an answer can only know from what the model was sent: numbers, links and email addresses. A model that makes one up is wrong
 * in the way that costs the most, and finding it needs no second model.
 */
export const KINDS = ["numbers", "links", "emails"] as const;
export type Kind = (typeof KINDS)[number];

/** Links with their address, and bare ones like acme.com/help; not the end of an email address, or a file name like index.js. */
const LINK = /(?:https?:\/\/|www\.)[^\s<>"'`|\\\]]+|(?<![@\p{L}\p{N}._-])(?:[a-z0-9-]+\.)+(?:(?:com|co|org|net|gov|ac|edu)\.(?:uk|au|in|nz|za|jp|kr|br|mx|ar|tr|sg|hk|my|id|th|ph|tw|cn|pk|bd|ng|ke|eg|il|ua|vn)|com|org|net|io|dev|app|ai|edu|gov|co|eu|de|fr|nl|ca|uk|ch|se|es)(?![\p{L}\p{N}_-]|\.\p{L})(?:\/[^\s<>"'`|\\\]]*)?/giu;
const EMAIL = /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/gu;

/** The links in a text as they are written, without the punctuation of the sentence or the Markdown around them. */
export function linksIn(text: string): string[] {
  return [...text.matchAll(LINK)].map(([link]) => {
    // [our page](https://acme.com/a) and "https://acme.com/a_(b)": a bracket is part of the link only when it opens there
    let open = count(link, /[)}]/g) - count(link, /[({]/g);
    let end = link.length;
    for (; end > 0; end--) {
      const last = link[end - 1];
      if (/[)}]/.test(last) ? open-- <= 0 : !/[.,;:!?*_~…]/.test(last)) break;
    }
    return link.slice(0, end);
  });
}

const count = (text: string, what: RegExp) => (text.match(what) ?? []).length;

/** One spelling for links that lead to the same page. */
export const sameLink = (link: string) => {
  const [, host, rest] = /^([^/?#]*)(.*)$/s.exec(link.replace(/^https?:\/\//i, "").replace(/^www\./i, ""))!;
  return host.toLowerCase() + rest.replace(/\/+$/, "");
};

/** The site of a link: https://www.acme.com:8080/help is on acme.com. */
export const siteOf = (link: string) => sameLink(link).split(/[/?#]/)[0].replace(/^.*@/, "").replace(/^www\./, "").replace(/:\d+$/, "");

const WORDS = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty".split(" ");
const TENS = "thirty forty fifty sixty seventy eighty ninety".split(" ");
const ORDINALS = "first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth".split(" ");
const NUMBER_WORDS = new Map([...WORDS.map((w, i) => [w, i] as const), ...TENS.map((w, i) => [w, 30 + 10 * i] as const), ...ORDINALS.map((w, i) => [w, i + 1] as const), ["dozen", 12] as const]);

/** The numbers a text has in words: three, third, twenty-four. */
function wordNumbers(text: string): string[] {
  text = text.toLowerCase();
  const words = [...text.matchAll(/\p{L}+/gu)].map((m) => ({ n: NUMBER_WORDS.get(m[0]), at: m.index, end: m.index + m[0].length }));
  return words.flatMap(({ n, at }, i) => {
    if (n === undefined) return [];
    const before = words[i - 1];
    // twenty-four, or twenty four, which may also be two numbers
    const joined = before?.n !== undefined && before.n >= 20 && before.n % 10 === 0 && n > 0 && n < 10 && /^[-\u2010\u2011 ]$/.test(text.slice(before.end, at));
    return joined ? [String(n), String(before.n! + n)] : [String(n)];
  });
}

/** ٣ and ३ are both 3. The digits of a script follow each other, so the first one before it that isn't a digit gives the value. */
function plainDigits(text: string): string {
  return text.replace(/(?![0-9])\p{Nd}/gu, (digit) => {
    let zero = digit.codePointAt(0)!;
    const start = zero;
    while (start - zero < 9 && /\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero--;
    return String(start - zero);
  });
}

/** 9 am, 9:30 p.m., 17:00 and 9:30, which may be morning or evening. Not 3:10:25, a time of its own, or a ratio like 16:9. */
const TIME = /(?<![\d:.,])(\d{1,2})(?:[:.](\d\d))?[ \u00A0\u202F]?([ap])\.?m\b\.?|(?<![\d:.,])(\d{1,2}):(\d\d)(?![\d:])/gi;

/** The minutes of the day a time may mean; none when it is no time, like 30:00. */
function minutesOf([, hour, minute, half, hour24, minute24]: RegExpMatchArray): number[] {
  const [h, m] = half ? [Number(hour), Number(minute ?? 0)] : [Number(hour24), Number(minute24)];
  if (m > 59 || h > (half ? 12 : 24)) return [];
  if (half) return [((h % 12) + (/p/i.test(half) ? 12 : 0)) * 60 + m];
  return h >= 1 && h <= 12 ? [(h % 12) * 60 + m, ((h % 12) + 12) * 60 + m] : [(h % 24) * 60 + m];
}

/** The numbers a text may mean by "1,200.50" or "1.200,50": both spellings, without the marks between thousands. */
function readings(number: string): string[] {
  const tidy = (n: string) => n.replace(/^0+(?=\d)/, "").replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  const out = [number];
  for (const [thousands, decimal] of [[",", "."], [".", ","], ["'", "."], ["’", "."]]) {
    const [whole, part, ...more] = number.split(decimal);
    const groups = whole.split(thousands);
    // 1,200 and 1,20,000, but not 3,5
    if (more.length || (part !== undefined && /\D/.test(part)) || !/^\d+$/.test(groups.join(""))) continue;
    if (groups.length > 1 && !(groups.at(-1)!.length === 3 && groups[0].length <= 3 && groups.slice(1, -1).every((g) => g.length === 2 || g.length === 3))) continue;
    out.push(tidy(groups.join("") + (part === undefined ? "" : `.${part}`)));
  }
  return [...new Set(out)];
}

const SCALES: Record<string, number> = { k: 3, thousand: 3, lakh: 5, lakhs: 5, m: 6, mn: 6, million: 6, crore: 7, crores: 7, cr: 7, b: 9, bn: 9, billion: 9, trillion: 12 };
/** 1.5 million, $2M, 40k: a number and the word that makes it larger. A lower-case m or b is a meter or a byte. */
const SCALED = /(?<![\d.,])(\d+(?:[.,]\d+)*)(?:[ \u00A0\u202F-]?([Tt]housand|[Ll]akhs?|[Cc]rores?|[Mm]illion|[Bb]illion|[Tt]rillion|[Mm]n|[Bb]n|[Cc]r)|([kKMB]))(?![\p{L}\p{N}])/gu;

/** 1.5 million as 1500000, without the rounding errors of 1.1 * 1000000. */
function inFull(number: string, scale: string): string[] {
  return readings(number).flatMap((n) => {
    const [whole, part = ""] = n.split(".");
    const zeros = SCALES[scale.toLowerCase()] - part.length;
    return /^\d+$/.test(whole + part) && zeros >= 0 ? [(whole + part).replace(/^0+(?=\d)/, "") + "0".repeat(zeros)] : [];
  });
}

const numbersIn = (text: string) => plainDigits(text).match(/\d+(?:[.,'’]\d+)*/g) ?? [];

/** What of these kinds the answer has and `given`, all the text the model was sent, has not. As written in the answer, each once. */
export function madeUp(answer: string, given: string, kinds: Kind[]): string[] {
  const out: string[] = [];
  if (kinds.includes("links")) {
    const known = new Set(linksIn(given).flatMap((link) => [sameLink(link), siteOf(link)]));
    out.push(...linksIn(answer).filter((link) => !known.has(sameLink(link))));
  }
  if (kinds.includes("emails")) {
    const known = new Set((given.match(EMAIL) ?? []).map((e) => e.toLowerCase()));
    out.push(...(answer.match(EMAIL) ?? []).filter((e) => !known.has(e.toLowerCase())));
  }
  if (kinds.includes("numbers")) {
    const known = new Set(numbersIn(given).flatMap(readings));
    // "three days" in the prompt is a fair "3 days" in the answer
    for (const n of wordNumbers(given)) known.add(n);
    for (const [, n, word, letter] of plainDigits(given).matchAll(SCALED)) for (const full of inFull(n, word ?? letter)) known.add(full);
    // "5 pm" in the prompt is a fair "17:00" in the answer
    const times = new Set([...plainDigits(given).matchAll(TIME)].flatMap(minutesOf));
    const timeKnown = (time: string, ...rest: unknown[]) => {
      const match = [time, ...rest.slice(0, 5)] as RegExpMatchArray;
      const [hour, minute] = match[3] ? [match[1], match[2]] : [match[4], match[5]];
      // or the hour alone: "from 9 to 5" is a fair "9:00"
      return minutesOf(match).some((t) => times.has(t)) || ((minute ?? "00") === "00" && readings(hour).some((h) => known.has(h)));
    };
    // the numbers of a list are the answer's own, and a link is looked at as a link
    const text = plainDigits(answer).replace(LINK, " ").replace(EMAIL, " ").replace(/^([ \t>*_#-]*)\d+[.)](?=[\s*_])/gm, "$1").replace(SCALED, (all, n: string, word?: string, letter?: string) => (inFull(n, (word ?? letter)!).some((full) => known.has(full)) ? " " : all)).replace(TIME, (time, ...rest) => (timeKnown(time, ...rest) ? " " : time));
    out.push(...numbersIn(text).filter((n) => !readings(n).some((r) => known.has(r))));
  }
  return [...new Set(out)];
}
