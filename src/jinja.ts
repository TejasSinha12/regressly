/**
 * Prompt files written in Jinja, for a test that says jinja: true. Over half of the Jinja prompts in 46 real apps use
 * nothing but {{ name }} and {% if %} / {% elif %} / {% else %}, and those are filled in here as Jinja does with its own
 * defaults. Any other tag is refused by name, so a prompt never reaches the model half filled in.
 */

export class JinjaError extends Error {}

/** Stands before a text that is a Jinja template, until a case's vars fill it in. */
const MARK = "\u0001jinja\u0001";

type Expression =
  | { kind: "name"; name: string }
  | { kind: "text"; text: string }
  | { kind: "not"; of: Expression }
  | { kind: "and" | "or" | "same" | "differs"; left: Expression; right: Expression }
  | { kind: "is"; of: Expression; test: "defined" | "none"; not: boolean };

type Node =
  | { kind: "text"; text: string }
  /** {{ name }}. Anything longer, {{ items | join(", ") }}, is the var of that very name. */
  | { kind: "value"; name: string }
  | { kind: "if"; branches: { when?: Expression; body: Node[] }[] };

const TAG = /\{%([-+]?)([\s\S]*?)([-+]?)%\}|\{#(-?)[\s\S]*?(-?)#\}|\{\{(-?)([\s\S]*?)(-?)\}\}/g;

interface Piece {
  kind: "text" | "tag" | "value";
  text: string;
}

/** The text between the tags, with the white space that {%- and -%} take away gone. */
function piecesOf(template: string): Piece[] {
  // Jinja drops one line break at the end of a file
  const source = template.replace(/\r\n/g, "\n").replace(/\n$/, "");
  const pieces: Piece[] = [];
  let from = 0;
  let trimNext = false;
  const text = (to: number, trimEnd: boolean) => {
    let part = source.slice(from, to);
    if (trimNext) part = part.trimStart();
    if (trimEnd) part = part.trimEnd();
    if (part) pieces.push({ kind: "text", text: part });
  };
  for (const m of source.matchAll(TAG)) {
    text(m.index, [m[1], m[4], m[6]].includes("-"));
    if (m[2] !== undefined) pieces.push({ kind: "tag", text: m[2].trim() });
    if (m[7] !== undefined) pieces.push({ kind: "value", text: m[7].trim() });
    from = m.index + m[0].length;
    trimNext = [m[3], m[5], m[8]].includes("-");
  }
  text(source.length, false);
  return pieces;
}

const WORD = /\s*(?:("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(==|!=|[()])|(-?\d+(?:\.\d+)?)(?![\w.])|([A-Za-z_]\w*(?:\.\w+)*))/y;

/** What an if asks, or undefined when it asks more than names, texts, ==, not, and, or. */
function expressionOf(text: string): Expression | undefined {
  const words: { kind: "text" | "sign" | "number" | "name"; text: string }[] = [];
  WORD.lastIndex = 0;
  while (WORD.lastIndex < text.trimEnd().length) {
    const m = WORD.exec(text);
    if (!m) return undefined;
    if (m[1] !== undefined) words.push({ kind: "text", text: m[1].slice(1, -1).replace(/\\(.)/g, "$1") });
    else words.push({ kind: m[2] ? "sign" : m[3] ? "number" : "name", text: m[2] ?? m[3] ?? m[4] });
  }
  let at = 0;
  const take = (...wanted: string[]) => {
    const word = words[at];
    if (!word || word.kind === "text" || !wanted.includes(word.text)) return undefined;
    at++;
    return word.text;
  };
  const either = (): Expression | undefined => {
    let left = both();
    while (left && take("or")) {
      const right = both();
      left = right && { kind: "or", left, right };
    }
    return left;
  };
  const both = (): Expression | undefined => {
    let left = negated();
    while (left && take("and")) {
      const right = negated();
      left = right && { kind: "and", left, right };
    }
    return left;
  };
  const negated = (): Expression | undefined => {
    if (!take("not")) return compared();
    const of = negated();
    return of && { kind: "not", of };
  };
  const compared = (): Expression | undefined => {
    const left = value();
    if (!left) return undefined;
    if (take("is")) {
      const not = !!take("not");
      const test = take("defined", "none", "None");
      if (!test || (test === "defined" && left.kind !== "name")) return undefined;
      return { kind: "is", of: left, test: test === "defined" ? "defined" : "none", not };
    }
    const sign = take("==", "!=");
    if (!sign) return left;
    const right = value();
    return right && { kind: sign === "==" ? "same" : "differs", left, right };
  };
  const value = (): Expression | undefined => {
    if (take("(")) {
      const inside = either();
      return inside && take(")") ? inside : undefined;
    }
    const word = words[at++];
    if (!word || word.kind === "sign" || (word.kind === "name" && /^(?:and|or|not|is|in|if|else)$/.test(word.text))) return undefined;
    if (word.kind !== "name") return { kind: "text", text: word.text };
    // a test writes yes: true, which its vars hold as "true"
    if (/^(?:[Tt]rue|[Ff]alse)$/.test(word.text)) return { kind: "text", text: word.text.toLowerCase() };
    if (/^[Nn]one$/.test(word.text)) return { kind: "text", text: "" };
    return { kind: "name", name: word.text };
  };
  const whole = either();
  return at === words.length ? whole : undefined;
}

function parse(template: string): Node[] {
  const pieces = piecesOf(template);
  let at = 0;
  const refuse = (tag: string): never => {
    const shown = `{% ${tag.replace(/\s+/g, " ")} %}`;
    throw new JinjaError(`a template with ${shown.length > 40 ? shown.slice(0, 37) + "..." : shown}, which only the app fills in`);
  };
  const body = (inside: boolean): Node[] => {
    const nodes: Node[] = [];
    while (at < pieces.length) {
      const { kind, text } = pieces[at];
      if (kind === "tag") {
        const word = /^\w*/.exec(text)![0];
        if (inside && /^(?:elif|else|endif)$/.test(word)) return nodes;
        if (word !== "if") return refuse(text);
        nodes.push(choice());
        continue;
      }
      at++;
      nodes.push(kind === "text" ? { kind, text } : { kind, name: text });
    }
    if (inside) throw new JinjaError("a template with an {% if %} that has no {% endif %}");
    return nodes;
  };
  const choice = (): Node => {
    const branches: { when?: Expression; body: Node[] }[] = [];
    for (;;) {
      const tag = pieces[at++].text;
      if (tag === "endif") return { kind: "if", branches };
      const asked = /^(?:if|elif)\b([\s\S]+)$/.exec(tag)?.[1];
      const when = asked === undefined ? undefined : expressionOf(asked);
      if ((!when && tag !== "else") || (branches.length && !branches.at(-1)!.when)) return refuse(tag);
      branches.push({ ...(when ? { when } : {}), body: body(true) });
    }
  };
  return body(false);
}

/** The names a template asks for, in order: those it prints and those its ifs look at. A JinjaError when it can't be filled in here. */
export function jinjaVars(template: string): string[] {
  const names = new Set<string>();
  const asked = (e: Expression): void => {
    if (e.kind === "name") names.add(e.name);
    else if (e.kind === "not" || e.kind === "is") asked(e.of);
    else if (e.kind !== "text") [e.left, e.right].forEach(asked);
  };
  const walk = (nodes: Node[]): void => {
    for (const node of nodes) {
      if (node.kind === "value") names.add(node.name);
      if (node.kind === "if") {
        for (const { when, body } of node.branches) {
          if (when) asked(when);
          walk(body);
        }
      }
    }
  };
  walk(parse(template));
  return [...names];
}

/** The template as a suite keeps it. Its tags are checked now, so a mistake shows before any case runs. */
export function asJinja(template: string): string {
  parse(template);
  return MARK + template;
}

export const isJinja = (text: string): boolean => text.startsWith(MARK);

/** What counts as no in an if: nothing, false, 0, and an empty list or map. */
const NO = /^(?:|false|0|null|none|\[\]|\{\})$/i;

/**
 * A template that asJinja() marked, filled in with a case's vars. `missing` are the names it needed and didn't get: only
 * those of the parts these vars lead to.
 */
export function fillJinja(marked: string, vars: Record<string, string>): { text: string; missing: string[] } {
  const missing = new Set<string>();
  const get = (name: string): string => {
    if (Object.hasOwn(vars, name)) return vars[name];
    missing.add(name);
    return "";
  };
  const read = (e: Expression): string => {
    switch (e.kind) {
      case "text":
        return e.text;
      case "name":
        return get(e.name);
      case "not":
        return String(NO.test(read(e.of)));
      // as in Python, "a or b" is a or b itself, not true
      case "and": {
        const left = read(e.left);
        return NO.test(left) ? left : read(e.right);
      }
      case "or": {
        const left = read(e.left);
        return NO.test(left) ? read(e.right) : left;
      }
      case "same":
        return String(read(e.left) === read(e.right));
      case "differs":
        return String(read(e.left) !== read(e.right));
      case "is": {
        const yes = e.test === "defined" ? Object.hasOwn(vars, (e.of as { name: string }).name) : read(e.of) === "";
        return String(yes !== e.not);
      }
    }
  };
  const write = (nodes: Node[]): string =>
    nodes
      .map((node) => {
        if (node.kind === "text") return node.text;
        if (node.kind === "value") return get(node.name);
        const branch = node.branches.find((b) => !b.when || !NO.test(read(b.when)));
        return branch ? write(branch.body) : "";
      })
      .join("");
  return { text: write(parse(marked.slice(MARK.length))), missing: [...missing] };
}
