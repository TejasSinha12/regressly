/**
 * A text the app fills with .format(), .replace("{topic}", ...) or LangChain's fromTemplate(), with its {topic} as a var:
 * {{topic}}. .format() reads {{ and }} as one brace. A text with other braces in it, {"answer": 1}, would make .format()
 * fail, so such an app replaces the names itself and every other brace stays. `vars` are the {{names}} that are vars
 * already, such as a ${name} of the code around the text.
 */
export function fromFormat(text: string, vars: string[] = []): string {
  const parts = /\{\{|\}\}|\{([A-Za-z_]\w*)(?:![rsa])?(?::[^{}]*)?\}|[{}]/g;
  // the vars wait outside, so their braces are not read as the text's own
  const pieces = text.split(new RegExp(`(\\{\\{(?:${vars.map((v) => v.replace(/[.$]/g, "\\$&")).join("|") || "(?!)"})\\}\\})`));
  const own = pieces.filter((_, i) => i % 2 === 0);
  const replaced = own.some((piece) => [...piece.matchAll(parts)].some((m) => m[0] === "{" || m[0] === "}"));
  const read = (piece: string) =>
    replaced ? piece.replace(/(?<!\{)\{([A-Za-z_]\w*)\}(?!\})/g, "{{$1}}") : piece.replace(parts, (whole, name?: string) => (name ? `{{${name}}}` : whole[0]));
  return pieces.map((piece, i) => (i % 2 ? piece : read(piece))).join("");
}

const FRONT_MATTER = /^\uFEFF?---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/;

/** Does it start with settings for the app, between two lines of ---? Two of those in a prompt without "name: value" are just lines. */
export const hasFrontMatter = (text: string) => /^[\w-]+:/m.test(FRONT_MATTER.exec(text)?.[0] ?? "");

/** The text below the settings, which is what an app sends that reads the file with gray-matter, python-frontmatter or dotprompt. */
export const withoutFrontMatter = (text: string) => (hasFrontMatter(text) ? text.replace(FRONT_MATTER, "").replace(/^(?:[ \t]*\r?\n)+/, "") : text);
