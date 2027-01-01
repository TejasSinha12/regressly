/**
 * A small language guesser for the `language` check, with no model call and no dependency. Most scripts name the
 * language on their own (Devanagari, Hangul, kana...). Latin-script languages are told apart by their most common
 * short words. It is meant for "did the bot answer in the user's language?", not for telling dialects apart.
 */

export const LANGUAGES: Record<string, string> = {
  en: "English", es: "Spanish", fr: "French", de: "German", pt: "Portuguese", it: "Italian", nl: "Dutch",
  hi: "Hindi", ru: "Russian", ar: "Arabic", he: "Hebrew", el: "Greek", th: "Thai", zh: "Chinese", ja: "Japanese",
  ko: "Korean", pl: "Polish", tr: "Turkish", id: "Indonesian", vi: "Vietnamese", sv: "Swedish", bn: "Bengali", ta: "Tamil", te: "Telugu", gu: "Gujarati", pa: "Punjabi", kn: "Kannada", ml: "Malayalam",
  uk: "Ukrainian", ur: "Urdu", fa: "Persian", da: "Danish", no: "Norwegian", fi: "Finnish",
  cs: "Czech", ro: "Romanian", hu: "Hungarian", mr: "Marathi",
};

const SCRIPTS: [string, RegExp][] = [
  ["hi", /\p{Script=Devanagari}/u],
  ["bn", /\p{Script=Bengali}/u],
  ["ta", /\p{Script=Tamil}/u],
  ["te", /\p{Script=Telugu}/u],
  ["gu", /\p{Script=Gujarati}/u],
  ["pa", /\p{Script=Gurmukhi}/u],
  ["kn", /\p{Script=Kannada}/u],
  ["ml", /\p{Script=Malayalam}/u],
  ["ru", /\p{Script=Cyrillic}/u],
  ["ar", /\p{Script=Arabic}/u],
  ["he", /\p{Script=Hebrew}/u],
  ["el", /\p{Script=Greek}/u],
  ["th", /\p{Script=Thai}/u],
  ["ko", /\p{Script=Hangul}/u],
  ["kana", /[\p{Script=Hiragana}\p{Script=Katakana}]/u],
  ["zh", /\p{Script=Han}/u],
  ["latin", /\p{Script=Latin}/u],
];

const COMMON_WORDS: Record<string, string> = {
  en: "the and is are you of to in it that for with your this be can have not was will i we they what",
  es: "el la los las y es que de en un una por para con su del al está pero muy usted puede no se lo como",
  fr: "le la les et est des une un du que pour dans vous pas sur avec au ce il nous sont je qui en",
  de: "der die das und ist nicht ein eine zu mit sie ich auf für den dem sich auch es wir werden sind kann",
  pt: "o os as e é não um uma que de do da em para com você são no na dos das mais pode se",
  it: "il lo gli le e è che di un una per non con sono del della al nel più anche si può",
  nl: "de het een en is van niet dat op te met voor zijn je u ook maar wij er kan",
  pl: "i w na nie się z do jest to że o jak za od po dla są może czy ale tak przez można",
  tr: "ve bir bu için ile da de ne var çok daha olarak gibi değil mi ama siz sizin olan kadar içinde",
  id: "yang dan di ini itu dengan untuk tidak dari dalam akan pada anda ke bisa ada atau dapat kami saya",
  vi: "và là của có không được cho trong một các với này bạn những để người khi đã sẽ tôi",
  sv: "och att det som en på är av för med den till inte om ett men har jag du kan vi inom",
  da: "og er det en at på ikke til af med for du jeg kan som den har vil vi dig din hvis hvad også efter fra skal dine blev inden være mere",
  cs: "a je se na v že to z s do pro si jsou ale jako nebo by od za po jste můžete může vám které není při jsme ve",
  ro: "și şi în de la cu nu este un o pe să se din care pentru mai sunt ați puteți poate dacă sau fi dumneavoastră va ce că",
  hu: "a az és nem hogy is egy van meg de ha csak vagy kell ez már mint lehet el még után belül ön kérheti nincs",
  no: "og er det en å på ikke til av med for du jeg kan som den har vil vi deg din hvis hva også etter fra skal dine ble innen være mer",
  fi: "ja on ei se että voit voi sinun kun mutta tai joka ovat olet myös jos niin ole tämä sen hän minun meidän kanssa sisällä saada",
};
const WORDS = Object.fromEntries(Object.entries(COMMON_WORDS).map(([lang, words]) => [lang, new Set(words.split(" "))]));

export interface Guess {
  /** A code from LANGUAGES, or undefined when the text is too short or has no common words to go by. */
  language?: string;
  /** The writing system: "latin" or the code of the language the script belongs to. */
  script?: string;
}

export function guessLanguage(text: string): Guess {
  // code, links and email addresses are the same in every language, and é is one letter however it is stored
  text = text.normalize("NFC").replace(/(```|~~~)[\s\S]*?(\1|$)/g, " ").replace(/`[^`\n]*`/g, " ").replace(/\b(?:https?:\/\/|www\.)\S+|\S+@\S+\.\w+/g, " ");
  const counts = new Map<string, number>();
  for (const char of text) {
    for (const [name, pattern] of SCRIPTS) {
      if (pattern.test(char)) {
        counts.set(name, (counts.get(name) ?? 0) + 1);
        break;
      }
    }
  }
  if (!counts.size) return {};
  // Japanese mixes kana with Chinese characters; any real amount of kana means Japanese
  const kana = counts.get("kana") ?? 0;
  if (kana) {
    counts.set("ja", kana + (counts.get("zh") ?? 0));
    counts.delete("kana");
    counts.delete("zh");
  }
  const [script] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  // languages that share a script have letters of their own: Ukrainian і ї є ґ, Urdu ٹ ڈ ڑ ں ے ہ, Persian پ چ ژ گ
  if (script === "ru" && /[іїєґ]/i.test(text)) return { language: "uk", script };
  // Marathi has ळ, which Hindi hasn't, and words of its own for "is", "and", "not" and "you"
  if (script === "hi" && /ळ|(?<![\p{L}\p{M}])(?:आहे|आहेत|आणि|नाही|तुम्ही|तुमच्या|तुमचे|मध्ये)(?![\p{L}\p{M}])/u.test(text)) return { language: "mr", script };
  if (script === "ar" && /[ٹڈڑںےہھ]/.test(text)) return { language: "ur", script };
  if (script === "ar" && /[پچژگ]/.test(text)) return { language: "fa", script };
  if (script !== "latin") return { language: script, script };

  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  const scores = Object.entries(WORDS).map(([lang, set]) => [lang, words.filter((w) => set.has(w)).length] as const);
  scores.sort((a, b) => b[1] - a[1]);
  const [best, second] = scores;
  // too little to go on, or a tie between two languages
  if (best[1] < 2 || best[1] === second[1]) return { script };
  return { language: best[0], script };
}

/** The script a language is written in, as guessLanguage reports it. */
export function scriptOf(language: string): string {
  if (Object.hasOwn(COMMON_WORDS, language)) return "latin";
  return language === "uk" ? "ru" : language === "mr" ? "hi" : language === "ur" || language === "fa" ? "ar" : language;
}
