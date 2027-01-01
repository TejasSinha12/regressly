/**
 * Prompt files written in Jinja, for a test that says jinja: true. Most of the Jinja prompts in 46 real apps use nothing
 * but {{ name }}, {% if %} / {% elif %} / {% else %} and {% for x in list %}, and those are filled in here as Jinja does
 * with its own defaults, and {% set name = ... %} too. Any other tag is refused by name, so a prompt never reaches the model half filled in.
 */

import { dirname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";

export class JinjaError extends Error {}

/** Stands before a template that was read, kept as JSON until a case's vars fill it in. */
const MARK = "\u0001jinja\u0001";

type Expression =
  | { kind: "name"; name: string }
  | { kind: "text"; text: string }
  /** 3, true or none, written in the template. */
  | { kind: "constant"; value: number | boolean | null }
  /** count + 1, "%s of %d" % (a, b); a minus before a value is 0 - value */
  | { kind: "sum"; sign: "+" | "-" | "*" | "/" | "//" | "%" | "**"; left: Expression; right: Expression }
  /** greet("Ada", mark="?"): a macro of the template */
  | { kind: "macro"; name: string; with: Expression[]; named: [string, Expression][] }
  /** name.strip(), areas.items() */
  | { kind: "call"; of: Expression; method: string; with: Expression[] }
  /** 1 < count < 5 */
  | { kind: "all"; of: Expression[] }
  /** notes[:3], text[-200:], list[::-1] */
  | { kind: "part"; of: Expression; ends: (Expression | undefined)[] }
  | { kind: "not"; of: Expression }
  | { kind: "and" | "or" | "same" | "differs" | "<" | ">" | "<=" | ">="; left: Expression; right: Expression }
  /** x in ["a", "b"], or x in list, where the list or text is a var. */
  | { kind: "in"; of: Expression; list: Expression | Expression[]; not: boolean }
  /** notes | join(", ") */
  | { kind: "filter"; name: string; of: Expression; with: Expression[] }
  | { kind: "is"; of: Expression; test: string; with?: Expression; not: boolean }
  /** tone if tone else "calm"; without an else it is nothing */
  /** "it took " ~ seconds ~ " s" */
  | { kind: "glue"; parts: Expression[] }
  /** ["a", b] and { "a": b }, in a {% set %} */
  | { kind: "list"; items: Expression[]; pair?: boolean }
  | { kind: "map"; entries: [string, Expression][] }
  /** reasons[status], and reasons.get(status, "none") with the other text in `or` */
  | { kind: "item"; of: Expression; key: Expression; or?: Expression }
  /** what .get() gives for a key that isn't there; Jinja prints it as None */
  | { kind: "null" }
  | { kind: "choice"; when: Expression; yes: Expression; no?: Expression };

type Node =
  | { kind: "text"; text: string }
  /** {{ name }}, or {{ items | join(", ") }} with what it asks in `of`. Anything else is the var of that very name. */
  | { kind: "value"; name: string; of?: Expression }
  /** {% macro greet(name, mark="!") %}...{% endmacro %} */
  | { kind: "macro"; name: string; params: [string, Expression?][]; body: Node[] }
  /** {% from "parts.j2" import greet as hi %}, or all of a file's macros as {% import "parts.j2" as parts %} */
  | { kind: "import"; macros: Node[]; names: [string, string][] }
  /** {% set a, b = 1, 2 %}, {% set ns.count = 1 %} */
  | { kind: "sets"; names: string[]; to: Expression }
  /** {% set ns = namespace(count=0) %} */
  | { kind: "space"; name: string; names: [string, Expression][] }
  /** {% set x %}...{% endset %}, {% filter upper %}...{% endfilter %}: `of` is what the filters make of the BODY. */
  | { kind: "kept"; name?: string; of?: Expression; body: Node[] }
  | { kind: "set"; name: string; to: Expression }
  /** {% with a = b, c = d %}: names for the part inside it only. {% block name %} is one without names. */
  | { kind: "with"; names: [string, Expression][]; body: Node[] }
  | { kind: "if"; branches: { when?: Expression; body: Node[] }[] }
  /**
   * {% for a, b in list %}, where the list may be anything that makes one and `label` is how it is written. `when` are the items
   * that {% for a in list if a.open %} keeps, and `none` its {% else %}.
   */
  | { kind: "for"; names: string[]; of: Expression; label: string; when?: Expression; body: Node[]; none: Node[] };

const TAG = /\{%([-+]?)([\s\S]*?)([-+]?)%\}|\{#(-?)[\s\S]*?(-?)#\}|\{\{(-?)([\s\S]*?)(-?)\}\}/g;

/** How a template reads another one it includes: "system/rules.md" to its text and a name that is always the same for one file. */
export type Include = (path: string, from: string | undefined) => { text: string; at: string } | undefined;

interface Piece {
  kind: "text" | "tag" | "value";
  text: string;
}

/** Settings of the app's Jinja Environment that change its text. Both are off by default, as in Jinja. */
export interface Blocks {
  /** trim_blocks: the line break after a {% tag %} goes. */
  trim?: boolean;
  /** lstrip_blocks: the spaces before a {% tag %} that starts its line go. */
  lstrip?: boolean;
}

/** The text between the tags, with the white space that {%- and -%} and the app's settings take away gone. */
function piecesOf(template: string, blocks: Blocks): Piece[] {
  // Jinja drops one line break at the end of a file
  const source = template.replace(/\r\n/g, "\n").replace(/\n$/, "");
  const pieces: Piece[] = [];
  let from = 0;
  let trimNext = false;
  // whether what comes next is the first thing on its line
  let starts = true;
  const text = (to: number, trimEnd: boolean, lstrip = false) => {
    let part = source.slice(from, to);
    if (trimNext) {
      const rest = part.trimStart();
      starts = part === rest ? starts : part[part.length - rest.length - 1] === "\n";
      part = rest;
    }
    const line = part.lastIndexOf("\n") + 1;
    if (trimEnd) part = part.trimEnd();
    else if (lstrip && (line > 0 || starts) && !part.slice(line).trim()) part = part.slice(0, line);
    if (part) pieces.push({ kind: "text", text: part });
  };
  for (const m of source.matchAll(TAG)) {
    // what stands between raw and endraw is text, whatever tags it seems to have
    if (m.index < from) continue;
    const isTag = m[7] === undefined;
    text(m.index, [m[1], m[4], m[6]].includes("-"), !!blocks.lstrip && isTag && m[1] !== "+");
    if (m[2]?.trim() === "raw") {
      const begin = m.index + m[0].length;
      const end = /\{%([-+]?)\s*endraw\s*([-+]?)%\}/g;
      end.lastIndex = begin;
      const close = end.exec(source);
      if (!close) throw new JinjaError("a template with a {% raw %} that has no {% endraw %}");
      let inside = source.slice(begin, close.index);
      if (m[3] === "-") inside = inside.trimStart();
      if (close[1] === "-") inside = inside.trimEnd();
      else if (blocks.lstrip && close[1] !== "+") inside = inside.replace(/(^|\n)[^\S\n]+$/, "$1");
      if (inside) pieces.push({ kind: "text", text: inside });
      from = end.lastIndex;
      trimNext = close[2] === "-";
      starts = false;
      if (blocks.trim && !close[2] && source[from] === "\n") {
        from++;
        starts = true;
      }
      continue;
    }
    if (m[2] !== undefined) pieces.push({ kind: "tag", text: m[2].trim() });
    if (m[7] !== undefined) pieces.push({ kind: "value", text: m[7].trim() });
    from = m.index + m[0].length;
    trimNext = [m[3], m[5], m[8]].includes("-");
    starts = false;
    if (blocks.trim && isTag && !trimNext && m[3] !== "+" && source[from] === "\n") {
      from++;
      starts = true;
    }
  }
  text(source.length, false);
  return pieces;
}

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", a: "\x07", b: "\b", f: "\f", v: "\v", "\\": "\\", "'": "'", '"': '"', "\n": "" };

/** The text between quotes as Python reads it: join("\n") joins with a line break, and "\d" keeps its backslash. */
const unquoted = (text: string): string =>
  text.replace(/\\(?:x([\da-fA-F]{2})|u([\da-fA-F]{4})|U([\da-fA-F]{8})|([0-7]{1,3})|([\s\S]))/g, (all, x, u, long, octal, one: string | undefined) =>
    one !== undefined ? (ESCAPES[one] ?? all) : String.fromCodePoint(octal ? parseInt(octal, 8) : parseInt(x ?? u ?? long, 16)),
  );

const WORD = /\s*(?:("(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*')|(==|!=|<=|>=|\/\/|\*\*|[()<>|,[\]{}:~=.+\-*/%])|(\d+(?:\.\d+)?)(?![\w.])|([A-Za-z_]\w*(?:\.\w+)*))/y;

/** What an if asks, or undefined when it asks more than names, texts, numbers, comparisons, in, the FILTERS, not, and, or. */
function expressionOf(text: string, macros: Set<string>, loop = false): Expression | undefined {
  const words: { kind: "text" | "sign" | "number" | "name"; text: string }[] = [];
  WORD.lastIndex = 0;
  while (WORD.lastIndex < text.trimEnd().length) {
    const m = WORD.exec(text);
    if (!m) return undefined;
    if (m[1] !== undefined) words.push({ kind: "text", text: unquoted(m[1].slice(1, -1)) });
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
    const left = glued();
    if (!left) return undefined;
    const without = words[at]?.text === "not" && words[at + 1]?.text === "in" && !!take("not");
    if (take("in")) {
      const list = take("[") ? listed() : glued();
      return list && { kind: "in", of: left, list, not: without };
    }
    // 1 < count < 5 asks both
    const asked: Expression[] = [];
    for (let before = left; ; ) {
      const sign = take("==", "!=", "<", ">", "<=", ">=");
      if (!sign) return asked.length > 1 ? { kind: "all", of: asked } : (asked[0] ?? left);
      const right = glued();
      if (!right) return undefined;
      asked.push({ kind: sign === "==" ? "same" : sign === "!=" ? "differs" : (sign as "<"), left: before, right });
      before = right;
    }
  };
  /** The items of ["a", "b"] or (", "), after its bracket. */
  const listed = (end = "]"): Expression[] | undefined => {
    const items: Expression[] = [];
    while (!take(end)) {
      const item = glued();
      if (!item || (!take(",") && words[at]?.text !== end)) return undefined;
      items.push(item);
    }
    return items;
  };
  /** Values with one of these signs between them, from left to right. */
  const reckoned = (next: () => Expression | undefined, ...signs: string[]): Expression | undefined => {
    let left = next();
    while (left) {
      const sign = take(...signs) as "+" | undefined;
      if (!sign) return left;
      const right = next();
      left = right && { kind: "sum", sign, left, right };
    }
    return left;
  };
  // in Jinja + and - bind least, then ~, then * and /, and ** most
  const glued = () => reckoned(tied, "+", "-");
  const times = () => reckoned(raised, "*", "/", "//", "%");
  const raised = () => reckoned(value, "**");
  const tied = (): Expression | undefined => {
    const first = times();
    if (!first || words[at]?.text !== "~" || words[at].kind !== "sign") return first;
    const parts = [first];
    while (take("~")) {
      const part = times();
      if (!part) return undefined;
      parts.push(part);
    }
    return { kind: "glue", parts };
  };
  const negative = (): Expression | undefined => {
    if (!take("-")) return single();
    const of = negative();
    if (of?.kind === "constant" && typeof of.value === "number" && of.value) return { kind: "constant", value: -of.value };
    return of && { kind: "sum", sign: "-", left: { kind: "constant", value: 0 }, right: of };
  };
  /** The entries of { "a": 1 }, after its bracket. */
  const mapped = (): [string, Expression][] | undefined => {
    const entries: [string, Expression][] = [];
    while (!take("}")) {
      const key = words[at++];
      const to = key?.kind === "text" && take(":") ? glued() : undefined;
      if (!to || (!take(",") && words[at]?.text !== "}")) return undefined;
      entries.push([key.text, to]);
    }
    return entries;
  };
  /** What stands in the brackets after a name, and the names after those: reasons[status], notes[:3], users[0].name */
  const picked = (from: Expression): Expression | undefined => {
    let of: Expression | undefined = from;
    while (of) {
      if (take(".")) {
        if (words[at]?.kind !== "name") return undefined;
        for (const text of words[at++].text.split(".")) of = { kind: "item", of: of!, key: { kind: "text", text } };
        continue;
      }
      // the last name was a method: users[0].name.upper()
      if (words[at]?.text === "(" && words[at].kind === "sign") {
        const method: string | undefined = of.kind === "item" && of.key.kind === "text" ? of.key.text : of.kind === "name" ? /\.(\w+)$/.exec(of.name)?.[1] : undefined;
        if (of.kind === "name" && macros.has(of.name)) {
          at++;
          const named: [string, Expression][] = [];
          const own: Expression[] = [];
          while (!take(")")) {
            const key = words[at]?.kind === "name" && words[at + 1]?.kind === "sign" && words[at + 1].text === "=" ? words[at].text : undefined;
            if (key) at += 2;
            const to = chosen();
            if (!to || (!key && named.length) || (!take(",") && words[at]?.text !== ")")) return undefined;
            if (key) named.push([key, to]);
            else own.push(to);
          }
          of = { kind: "macro", name: of.name, with: own, named };
          continue;
        }
        if (of.kind === "name" && of.name === "range") {
          at++;
          const ends = listed(")");
          if (!ends?.length || ends.length > 3) return undefined;
          of = { kind: "call", of: { kind: "constant", value: null }, method: "range", with: ends };
          continue;
        }
        if (!method || method === "range" || !Object.hasOwn(METHODS, method) || (/^(?:cycle|changed)$/.test(method) && (of.kind !== "name" || of.name !== `loop.${method}`))) return undefined;
        at++;
        const given: Expression[] | undefined = listed(")");
        if (!given || given.length > (/^(?:cycle|changed)$/.test(method) ? Infinity : METHODS[method].length - 1)) return undefined;
        // as in Python, the items of a map have no first one
        if (/^(?:items|keys|values)$/.test(method) && words[at]?.text === "[") return undefined;
        of = { kind: "call", of: of.kind === "item" ? of.of : { kind: "name", name: (of as { name: string }).name.slice(0, -method.length - 1) }, method, with: given };
        continue;
      }
      if (!take("[")) return of;
      const ends: (Expression | undefined)[] = [];
      for (let part = true; part; ) {
        const end = [":", "]"].includes(words[at]?.text) && words[at].kind === "sign" ? undefined : glued();
        ends.push(end);
        part = !!take(":");
      }
      if (!take("]") || ends.length > 3 || (ends.length === 1 && !ends[0])) return undefined;
      of = ends.length === 1 ? { kind: "item", of, key: ends[0]! } : { kind: "part", of, ends };
    }
    return of;
  };
  /** What a filter is given, after its bracket: (2), or by name: (indent=2). */
  const givenTo = (filter: string): Expression[] | undefined => {
    const given: Expression[] = [];
    while (!take(")")) {
      const named = words[at]?.kind === "name" && words[at + 1]?.kind === "sign" && words[at + 1].text === "=";
      const place = named ? (GIVEN[filter] ?? []).indexOf(words[at].text) : given.length;
      if (named) at += 2;
      const item = place >= given.length ? glued() : undefined;
      // sort(attribute="age") leaves out what comes before it
      while (item && given.length < place) given.push({ kind: "constant", value: null });
      if (!item || (!take(",") && words[at]?.text !== ")")) return undefined;
      given.push(item);
    }
    return given;
  };
  /** What comes after a value and its filters: is number, is not divisibleby(3) */
  const tested = (of: Expression): Expression | undefined => {
    if (take("is")) {
      const not = !!take("not");
      const name = words[at]?.kind === "name" ? words[at++].text : "";
      const known = /^(?:un)?defined$/.test(name);
      if (known ? of.kind !== "name" : !Object.hasOwn(TESTS, name)) return undefined;
      if (known) return tested({ kind: "is", of, test: "defined", not: not !== (name === "undefined") });
      if (TESTS[name].length < 2) return tested({ kind: "is", of, test: name, not });
      // is divisibleby(3), is divisibleby 3
      const other = single();
      return other && tested({ kind: "is", of, test: name, with: other, not });
    }
    return of;
  };
  const value = (): Expression | undefined => {
    let of = negative();
    while (of && take("|")) {
      let name = words[at]?.kind === "name" ? words[at++].text : "";
      if (name === "map" && words[at + 1]?.text === "attribute") name = "map(attribute)";
      if (!Object.hasOwn(FILTERS, name)) return undefined;
      const given = take("(") ? givenTo(name) : [];
      if (!given || given.length > FILTERS[name].length - 1) return undefined;
      of = { kind: "filter", name, of, with: given };
    }
    return of && tested(of);
  };
  const single = (): Expression | undefined => {
    if (take("(")) {
      const inside = chosen();
      if (inside && take(",")) {
        const more = listed(")");
        return more && { kind: "list", items: [inside, ...more], pair: true };
      }
      return inside && take(")") ? picked(inside) : undefined;
    }
    if (take("[")) {
      const items = listed();
      return items && picked({ kind: "list", items });
    }
    if (take("{")) {
      const entries = mapped();
      return entries && picked({ kind: "map", entries });
    }
    const word = words[at++];
    if (!word || word.kind === "sign" || (word.kind === "name" && /^(?:and|or|not|is|in|if|else)$/.test(word.text))) return undefined;
    // ", ".join(notes)
    if (word.kind === "text") return picked({ kind: "text", text: word.text });
    // 2.0 is printed as it is written, and a number here has no such form
    if (word.kind === "number") return /\.\d*0$/.test(word.text) ? { kind: "text", text: word.text } : { kind: "constant", value: Number(word.text) };
    if (/^(?:[Tt]rue|[Ff]alse|[Nn]one)$/.test(word.text)) return { kind: "constant", value: /^n/i.test(word.text) ? null : /^t/i.test(word.text) };
    if (word.text.endsWith(".get") && take("(")) {
      const given = listed(")");
      if (!given?.length || given.length > 2) return undefined;
      return picked({ kind: "item", of: { kind: "name", name: word.text.slice(0, -4) }, key: given[0], ...(given[1] ? { or: given[1] } : { or: { kind: "null" } }) });
    }
    return picked({ kind: "name", name: word.text });
  };
  /** a if b else c */
  const chosen = (): Expression | undefined => {
    const yes = either();
    if (!yes || !take("if")) return yes;
    const when = either();
    const other = take("else");
    const no = other && chosen();
    if (!when || (other && !no)) return undefined;
    return { kind: "choice", when, yes, ...(no ? { no } : {}) };
  };
  const all = chosen();
  // for x in list if x.ok: what the if asks is for each item, and there is no else
  if (loop && all?.kind === "choice" && all.no) return undefined;
  return at === words.length ? all : undefined;
}

const IF_ENDS = /^(?:elif|else|endif)$/;
const FOR_ENDS = /^(?:else|endfor)$/;

/** `files` are the templates that are being read, from the first to this one: one that includes itself would never end. */
function parse(template: string, include?: Include, files: string[] = [], blocks: Blocks = {}, given: Map<string, Node[]> = new Map(), macros: Set<string> = new Set()): Node[] {
  const readIn = (text: string, loop = false) => expressionOf(text, macros, loop);
  const pieces = piecesOf(template, blocks);
  let at = 0;
  let loops = 0;
  const refuse = (tag: string): never => {
    const shown = `{% ${tag.replace(/\s+/g, " ")} %}`;
    throw new JinjaError(`a template with ${shown.length > 40 ? shown.slice(0, 37) + "..." : shown}, which only the app fills in`);
  };
  /** The nodes up to one of the tags in `ends`, which stays the next piece. */
  const body = (ends?: RegExp): Node[] => {
    const nodes: Node[] = [];
    while (at < pieces.length) {
      const { kind, text } = pieces[at];
      if (kind === "tag") {
        const word = /^\w*/.exec(text)![0];
        if (ends?.test(word)) return nodes;
        if (word === "if") nodes.push(choice());
        else if (word === "for") nodes.push(loop());
        else if (word === "set") nodes.push(named());
        else if (word === "macro") nodes.push(macro());
        else if (word === "from" || word === "import") nodes.push(imported());
        else if (word === "filter") nodes.push(kept("endfilter", text.slice(6)));
        else if (word === "include") nodes.push(...included());
        else if (word === "with") nodes.push(scoped());
        else if (word === "block") nodes.push(block());
        else return refuse(text);
        continue;
      }
      at++;
      if (kind === "value" && /^super\s*\(/.test(text)) throw new JinjaError("a template with {{ super() }}, which only the app fills in");
      const of = kind === "value" && (!/^[A-Za-z_]\w*(?:\.\w+)*$/.test(text) || /^(?:[Tt]rue|[Ff]alse|[Nn]one)$/.test(text)) ? readIn(text) : undefined;
      nodes.push(kind === "text" ? { kind, text } : { kind, name: text, ...(of ? { of } : {}) });
    }
    const open = ends && (ends === IF_ENDS ? "if" : /end(\w+)/.exec(ends.source)![1]);
    if (open) throw new JinjaError(`a template with a${open === "if" ? "n" : ""} {% ${open} %} that has no {% end${open} %}`);
    return nodes;
  };
  /** What the filters after a tag's name make of the text that follows: {% filter upper | trim %} */
  const filtered = (filters: string): Expression | undefined => {
    const swap = (e: Expression): Expression => (e.kind === "filter" ? { ...e, of: swap(e.of) } : e.kind === "name" ? { kind: "name", name: BODY } : e);
    const of = readIn(`it | ${filters}`);
    return of?.kind === "filter" ? swap(of) : undefined;
  };
  const kept = (ends: "endset" | "endfilter", filters?: string, name?: string): Node => {
    const tag = pieces[at++].text;
    const of = filters === undefined ? undefined : filtered(filters);
    if (filters !== undefined && !of) return refuse(tag);
    const inside = body(ends === "endset" ? /^endset$/ : /^endfilter$/);
    at++;
    return { kind: "kept", ...(name ? { name } : {}), ...(of ? { of } : {}), body: inside };
  };
  const named = (): Node => {
    const tag = pieces[at].text;
    const open = /^set\s+([A-Za-z_]\w*)\s*(?:\|([\s\S]+))?$/.exec(tag);
    if (open) return kept("endset", open[2], open[1]);
    at++;
    const m = /^set\s+([A-Za-z_]\w*(?:\.\w+|(?:\s*,\s*[A-Za-z_]\w*)+)?)\s*=(?!=)([\s\S]+)$/.exec(tag);
    const space = m && /^\s*namespace\s*\(([\s\S]*)\)\s*$/.exec(m[2]);
    if (space) {
      const names = assigned(space[1]);
      return names && /^\w+$/.test(m[1]) ? { kind: "space", name: m[1], names } : refuse(tag);
    }
    const names = m?.[1].split(/\s*,\s*/) ?? [];
    const to = m && readIn(names.length > 1 ? `(${m[2]})` : m[2]);
    if (!m || !to) return refuse(tag);
    return names.length > 1 || names[0].includes(".") ? { kind: "sets", names, to } : { kind: "set", name: names[0], to };
  };
  /** a = 1, b = [x, y] */
  const assigned = (text: string): [string, Expression][] | undefined => {
    const names: [string, Expression][] = [];
    // a comma may also stand inside a value, so a part that is no whole value takes the next one with it
    let left = "";
    for (const part of text.split(",")) {
      left += left ? `,${part}` : part;
      const m = /^\s*([A-Za-z_]\w*)\s*=(?!=)([\s\S]+)$/.exec(left);
      const to = m && readIn(m[2]);
      if (!m || !to) continue;
      names.push([m[1], to]);
      left = "";
    }
    return left.trim() ? undefined : names;
  };
  const macro = (): Node => {
    const tag = pieces[at++].text;
    const m = /^macro\s+([A-Za-z_]\w*)\s*\(([\s\S]*)\)$/.exec(tag);
    const params: [string, Expression?][] = [];
    let left = "";
    for (const part of m?.[2].trim() ? m[2].split(",") : []) {
      left += left ? `,${part}` : part;
      const one = /^\s*([A-Za-z_]\w*)\s*(?:=(?!=)([\s\S]+))?$/.exec(left);
      const other = one?.[2] === undefined ? undefined : readIn(one[2]);
      if (!one || (one[2] !== undefined && !other)) continue;
      params.push(other ? [one[1], other] : [one[1]]);
      left = "";
    }
    if (!m || left.trim()) return refuse(tag);
    macros.add(m[1]);
    const inside = body(/^endmacro$/);
    at++;
    return { kind: "macro", name: m[1], params, body: inside };
  };
  const imported = (): Node => {
    const tag = pieces[at++].text;
    const m = /^(?:from\s+(?:"([^"]+)"|'([^']+)')\s+import\s+([\w\s,]+?)|import\s+(?:"([^"]+)"|'([^']+)')\s+as\s+(\w+))(?:\s+with(?:out)?\s+context)?$/.exec(tag);
    if (!m) return refuse(tag);
    const file = other(`import "${m[1] ?? m[2] ?? m[4] ?? m[5]}"`, "imports");
    const found = parse(file.text, include, [...files, file.at], blocks).filter((node) => node.kind === "macro" || node.kind === "import" || /^(?:sets?|space)$/.test(node.kind));
    const has = found.flatMap((node) => (node.kind === "macro" ? [node.name] : []));
    const names = m[6] ? has.map((name): [string, string] => [name, `${m[6]}.${name}`]) : m[3].split(",").map((one) => one.trim().split(/\s+as\s+/)).map(([name, as]): [string, string] => [name, as ?? name]);
    for (const [name, as] of names) {
      // a text it sets, and not a macro
      if (!has.includes(name)) return refuse(tag);
      macros.add(as);
    }
    return { kind: "import", macros: found, names };
  };
  const scoped = (): Node => {
    const tag = pieces[at++].text;
    const names = assigned(tag.slice(4));
    if (!names) return refuse(tag);
    const inside = body(/^endwith$/);
    at++;
    return { kind: "with", names, body: inside };
  };
  // a template that is not built on another one prints its blocks where they stand
  const block = (): Node => {
    const tag = pieces[at++].text;
    // in a loop such a block doesn't see the loop's names, unless it says so
    if (!/^block\s+\w+(?:\s+scoped)?$/.test(tag) || (loops && !/\sscoped$/.test(tag))) return refuse(tag);
    const name = tag.split(/\s+/)[1];
    const inside = body(/^endblock$/);
    at++;
    // the template that extends this one has its own text for it, and the last of several goes first
    if (!given.has(name)) given.set(name, inside);
    return { kind: "with", names: [], body: given.get(name)! };
  };
  const other = (tag: string, does: "includes" | "extends" | "imports") => {
    const path = /^\w+\s+(?:"([^"]+)"|'([^']+)')$/.exec(tag);
    if (!path || !include) return refuse(tag);
    const file = include(path[1] ?? path[2], files.at(-1));
    if (!file) throw new JinjaError(`a template that ${does} ${path[1] ?? path[2]}, which could not be found next to it or in a folder above it`);
    if (files.includes(file.at)) throw new JinjaError(`a template that ${does} itself, through ${path[1] ?? path[2]}`);
    return file;
  };
  const included = (): Node[] => {
    const file = other(pieces[at++].text, "includes");
    return parse(file.text, include, [...files, file.at], blocks, undefined, macros);
  };
  const choice = (): Node => {
    const branches: { when?: Expression; body: Node[] }[] = [];
    for (;;) {
      const tag = pieces[at++].text;
      if (tag === "endif") return { kind: "if", branches };
      const asked = /^(?:if|elif)\b([\s\S]+)$/.exec(tag)?.[1];
      const when = asked === undefined ? undefined : readIn(asked);
      if ((!when && tag !== "else") || (branches.length && !branches.at(-1)!.when)) return refuse(tag);
      branches.push({ ...(when ? { when } : {}), body: body(IF_ENDS) });
    }
  };
  const loop = (): Node => {
    const tag = pieces[at++].text;
    const m = /^for\s+(\w+(?:\s*,\s*\w+)*)\s+in\s+([\s\S]+)$/.exec(tag);
    const list = m ? readIn(m[2], true) : undefined;
    if (!m || !list) return refuse(tag);
    const { of, when } = list.kind === "choice" ? { of: list.yes, when: list.when } : { of: list, when: undefined };
    loops++;
    const inside = body(FOR_ENDS);
    loops--;
    const none = pieces[at].text === "else" ? (at++, body(/^endfor$/)) : [];
    at++;
    return { kind: "for", names: m[1].split(/\s*,\s*/), of, label: m[2], ...(when ? { when } : {}), body: inside, none };
  };
  // {% extends "base.j2" %} as the first thing: the prompt is the other template, with the blocks of this one in it
  const first = pieces.findIndex((p) => p.kind !== "text" || p.text.trim());
  if (first < 0 || pieces[first].kind !== "tag" || !/^extends\b/.test(pieces[first].text)) return body();
  at = first + 1;
  const file = other(pieces[first].text, "extends");
  // around its blocks only what it sets counts; its other text is never printed
  const sets = body().filter((node) => /^(?:sets?|space|macro|import)$/.test(node.kind) || (node.kind === "kept" && node.name));
  return [...sets, ...parse(file.text, include, [...files, file.at], blocks, given, macros)];
}

/** The names a template asks for, in order: those it prints, those its ifs look at, and the lists of its loops. A JinjaError when it can't be filled in here. */
export function jinjaVars(template: string, include?: Include, at?: string): string[] {
  const names = new Set<string>();
  // the names a loop gives its items are not the test's to set
  const add = (name: string, own: string[]) => own.includes(/^\w*/.exec(name)![0]) || name === BODY || names.add(name);
  const asked = (e: Expression, own: string[]): void => {
    if (e.kind === "name") add(e.name, own);
    else if (e.kind === "not") asked(e.of, own);
    else if (e.kind === "is") for (const each of [e.of, ...(e.with ? [e.with] : [])]) asked(each, own);
    else if (e.kind === "glue") for (const each of e.parts) asked(each, own);
    else if (e.kind === "macro") for (const each of [...e.with, ...e.named.map(([, to]) => to)]) asked(each, own);
    else if (e.kind === "all") for (const each of e.of) asked(each, own);
    else if (e.kind === "list") for (const each of e.items) asked(each, own);
    else if (e.kind === "map") for (const [, each] of e.entries) asked(each, own);
    else if (e.kind === "item") for (const each of [e.of, e.key, ...(e.or ? [e.or] : [])]) asked(each, own);
    else if (e.kind === "part") for (const each of [e.of, ...e.ends]) each && asked(each, own);
    else if (e.kind === "choice") for (const each of [e.when, e.yes, ...(e.no ? [e.no] : [])]) asked(each, own);
    else if (e.kind === "filter" || e.kind === "call") for (const each of [e.of, ...e.with]) asked(each, own);
    else if (e.kind === "in") for (const each of [e.of, e.list].flat()) asked(each, own);
    else if (e.kind !== "text" && e.kind !== "constant" && e.kind !== "null") for (const side of [e.left, e.right]) asked(side, own);
  };
  const walk = (nodes: Node[], own: string[]): void => {
    for (const node of nodes) {
      if (node.kind === "value") {
        if (node.of) asked(node.of, own);
        else add(node.name, own);
      }
      if (node.kind === "set") {
        asked(node.to, own);
        // the template's own from here on, also after the if it stands in
        own.push(node.name);
      }
      if (node.kind === "macro") {
        for (const [, to] of node.params) if (to) asked(to, own);
        walk(node.body, [...own, ...node.params.map(([name]) => name)]);
      }
      if (node.kind === "import") walk(node.macros, []);
      if (node.kind === "sets") {
        asked(node.to, own);
        own.push(...node.names.map((name) => name.split(".")[0]));
      }
      if (node.kind === "space") {
        for (const [, to] of node.names) asked(to, own);
        own.push(node.name);
      }
      if (node.kind === "kept") {
        if (node.of) asked(node.of, [...own, BODY]);
        walk(node.body, [...own]);
        if (node.name) own.push(node.name);
      }
      if (node.kind === "with") {
        for (const [, to] of node.names) asked(to, own);
        walk(node.body, [...own, ...node.names.map(([name]) => name)]);
      }
      if (node.kind === "if") {
        for (const { when, body } of node.branches) {
          if (when) asked(when, own);
          walk(body, own);
        }
      }
      if (node.kind === "for") {
        asked(node.of, own);
        if (node.when) asked(node.when, [...own, ...node.names]);
        walk(node.body, [...own, ...node.names, "loop"]);
        walk(node.none, [...own]);
      }
    }
  };
  walk(parse(template, include, at ? [at] : []), []);
  return [...names];
}

/** The template as a suite keeps it. Its tags are checked now, so a mistake shows before any case runs. */
export function asJinja(template: string, include?: Include, at?: string, blocks?: Blocks): string {
  return MARK + JSON.stringify(parse(template, include, at ? [at] : [], blocks));
}

/**
 * Finds what a template includes. An app gives Jinja the folder its paths start from, which a test can't see: it is the
 * template's own folder or one above it, inside the project. `read` throws for a file that isn't there.
 */
export function includeFrom(read: (path: string) => string): Include {
  return (path, from) => {
    if (!from || isAbsolute(path)) return undefined;
    for (let folder = dirname(from); ; folder = dirname(folder)) {
      const at = normalize(join(folder, path));
      const rel = relative(process.cwd(), resolve(at));
      if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) return undefined;
      try {
        return { text: read(at), at };
      } catch {
        // not in this folder: try the one above
      }
      if (resolve(folder) === process.cwd()) return undefined;
    }
  };
}

export const isJinja = (text: string): boolean => text.startsWith(MARK);

/** On what a macro's name holds: the macro, and the names of its file. */
const MACRO = Symbol("macro");

/** The name that stands for the text between two tags. */
const BODY = "the text between";

/** What counts as no in an if: nothing, false, 0, and an empty list or map. */
const NO = /^(?:|false|0|null|none|\[\]|\{\})$/i;

/** A value as Jinja prints it. A case's own vars are text already; a number or yes/no in a list is written as Python does. */
function printed(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === true) return "True";
  if (value === false) return "False";
  if (value === null) return "None";
  return typeof value === "object" ? python(value) : String(value);
}

/** The pairs of a map, which Python prints in round brackets. */
const PAIRS = new WeakSet<object>();
const pairsOf = (map: object): unknown[] =>
  Object.entries(map).map((pair) => {
    PAIRS.add(pair);
    return pair;
  });

/** A list or map as Python prints it, ['a', 1, True], which is what a model is sent for {{ user.tags }}. */
function python(value: unknown): string {
  if (Array.isArray(value)) return PAIRS.has(value) ? `(${value.map(python).join(", ")}${value.length === 1 ? "," : ""})` : `[${value.map(python).join(", ")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).map(([k, v]) => `${python(k)}: ${python(v)}`).join(", ")}}`;
  if (typeof value !== "string") return printed(value ?? null);
  const quote = value.includes("'") && !value.includes('"') ? '"' : "'";
  const named: Record<string, string> = { "\n": "\\n", "\t": "\\t", "\r": "\\r", "\\": "\\\\", [quote]: `\\${quote}` };
  const coded = (c: string) => {
    const code = c.codePointAt(0)!.toString(16);
    return c === " " ? c : code.length < 3 ? `\\x${code.padStart(2, "0")}` : code.length < 5 ? `\\u${code.padStart(4, "0")}` : `\\U${code.padStart(8, "0")}`;
  };
  return quote + value.replace(/[\n\t\r\\'"]|[\p{C}\p{Z}]/gu, (c) => named[c] ?? (/['"]/.test(c) ? c : coded(c))) + quote;
}

const isNo = (value: unknown): boolean => NO.test(typeof value === "object" && value ? JSON.stringify(value) : printed(value));
/** Texts, numbers and yes/no as an == compares them: a var holds true and 3 as text. */
const plain = (value: unknown): string => (typeof value === "boolean" ? String(value) : value === null ? "" : printed(value));

/** A value as Python's json.dumps() writes it, the way Jinja's tojson asks: keys sorted, and nothing HTML could read. */
function json(value: unknown, indent = 0, depth = 1): string {
  // with an indent each item has its own line, but [] and {} stay as they are
  const held = (items: string[], [open, close]: string) => {
    if (!indent || !items.length) return open + items.join(", ") + close;
    const line = (n: number) => `\n${" ".repeat(indent * n)}`;
    return open + items.map((item) => line(depth) + item).join(",") + line(depth - 1) + close;
  };
  if (Array.isArray(value)) return held(value.map((v) => json(v, indent, depth + 1)), "[]");
  if (value && typeof value === "object") {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1));
    return held(entries.map(([k, v]) => `${json(k)}: ${json(v, indent, depth + 1)}`), "{}");
  }
  return JSON.stringify(value ?? null).replace(/[<>&'\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

const ESCAPED: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&#34;" };
const escape = (value: unknown) => printed(value).replace(/[&<>'"]/g, (c) => ESCAPED[c]);
const capital = (text: string) => text.slice(0, 1).toUpperCase() + text.slice(1).toLowerCase();
const size = (value: unknown) => (value && typeof value === "object" ? Object.keys(value).length : [...plain(value)].length);

/** users | map(attribute="address.city"): a value inside each item, undefined when it has none. */
const inside = (item: unknown, path: unknown): unknown =>
  plain(path).split(".").reduce<unknown>((at, key) => {
    if (Array.isArray(at)) return at.at(Number(key));
    return at && typeof at === "object" && Object.hasOwn(at, key) ? (at as Record<string, unknown>)[key] : undefined;
  }, item);
const itemsOf = (value: unknown): unknown[] => {
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object") return Object.keys(value);
  if (TESTS.number(value)) throw new JinjaError(`the prompt goes through ${JSON.stringify(value)}, which is no list`);
  return [...plain(value)];
};
/** Jinja sorts and compares texts without their case unless it is told otherwise. */
const keyOf = (item: unknown, attribute?: unknown, cased?: unknown): unknown => {
  const own = attribute === undefined || attribute === null ? item : inside(item, attribute);
  return typeof own === "string" && isNo(cased ?? false) ? own.toLowerCase() : (own ?? "");
};
const sorted = (items: unknown[], turned: unknown, keys: (item: unknown) => unknown[]): unknown[] => {
  const all = items.map((item) => ({ item, key: keys(item) }));
  return all.sort((a, b) => order(a.key, b.key) * (isNo(turned ?? false) ? 1 : -1)).map(({ item }) => item);
};
const most = (value: unknown, cased: unknown, attribute: unknown, sign: number): unknown =>
  itemsOf(value).reduce<unknown>((best, item, n) => (!n || order(keyOf(item, attribute, cased), keyOf(best, attribute, cased)) * sign > 0 ? item : best), "");
/** select("gt", 3) and its kin: whether an item passes a test, or is a yes when there is none. */
const passes = (item: unknown, test: unknown, other: unknown): boolean => {
  if (test === undefined || test === null) return !isNo(item);
  const name = { "==": "eq", "!=": "ne", ">": "gt", ">=": "ge", "<": "lt", "<=": "le" }[plain(test)] ?? plain(test);
  if (/^(?:un)?defined$/.test(name)) return (item !== undefined) === (name === "defined");
  if (!Object.hasOwn(TESTS, name)) throw new JinjaError(`the prompt picks items by "${name}", a test that is the app's own`);
  return TESTS[name](item ?? "", other);
};

/** The filters for lists. */
const LISTS: Record<string, (value: unknown, ...given: unknown[]) => unknown> = {
  list: (value) => itemsOf(value),
  sort: (value, turned, cased, attribute) => sorted(itemsOf(value), turned, (item) => (attribute === undefined || attribute === null ? [keyOf(item, undefined, cased)] : plain(attribute).split(",").map((one) => keyOf(item, one, cased)))),
  reverse: (value) => (typeof value === "string" ? [...value].reverse().join("") : [...itemsOf(value)].reverse()),
  unique: (value, cased, attribute) => {
    const seen = new Set<string>();
    return itemsOf(value).filter((item) => {
      const key = JSON.stringify(keyOf(item, attribute, cased));
      return !seen.has(key) && seen.add(key);
    });
  },
  // map(attribute="name"), and map("upper") where the filter's name comes first
  map: (value, filter, one, two) => {
    const name = plain(filter);
    if (!Object.hasOwn(FILTERS, name)) throw new JinjaError(`the prompt changes items with "${name}", a filter that is the app's own`);
    return itemsOf(value).map((item) => FILTERS[name](item, ...[one, two].filter((given) => given !== undefined)));
  },
  "map(attribute)": (value, attribute, other) => itemsOf(value).map((item) => {
      const own = inside(item, attribute);
      return own === undefined ? (other ?? "") : own;
    }),
  select: (value, test, other) => itemsOf(value).filter((item) => passes(item, test, other)),
  reject: (value, test, other) => itemsOf(value).filter((item) => !passes(item, test, other)),
  selectattr: (value, attribute, test, other) => itemsOf(value).filter((item) => passes(inside(item, attribute), test, other)),
  rejectattr: (value, attribute, test, other) => itemsOf(value).filter((item) => !passes(inside(item, attribute), test, other)),
  sum: (value, attribute, start) => itemsOf(value).reduce<number>((all, item) => all + Number(plain(attribute === undefined || attribute === null ? item : inside(item, attribute))), Number(start ?? 0)),
  max: (value, cased, attribute) => most(value, cased, attribute, 1),
  min: (value, cased, attribute) => most(value, cased, attribute, -1),
  items: (value) => (value && typeof value === "object" ? pairsOf(value) : []),
  dictsort: (value, cased, by, turned) => sorted(pairsOf((value || {}) as object), turned, (pair) => [keyOf((pair as unknown[])[plain(by ?? "key") === "value" ? 1 : 0], undefined, cased)]),
  batch: (value, by, fill) => {
    const items = itemsOf(value);
    const count = Number(plain(by));
    return Array.from({ length: Math.ceil(items.length / count) }, (_, n) => {
      const line = items.slice(n * count, (n + 1) * count);
      return fill === undefined || fill === null ? line : [...line, ...Array<unknown>(count - line.length).fill(fill)];
    });
  },
};

/** A number with a decimal point, as Python prints one: 2.0 and not 2. It is kept as text, so that it stays one. */
const decimal = (n: number): unknown => (Number.isInteger(n) ? `${n}.0` : n);
const isDecimal = (value: unknown) => /\.\d/.test(printed(value));
/** round() of Python: a half goes to the even side, 2.5 to 2. */
function rounded(n: number, digits: number): number {
  const by = 10 ** digits;
  const half = Math.abs((n * by) % 1) === 0.5 && Number.isInteger(n * 2 ** 30);
  return half ? (2 * Math.round((n * by) / 2)) / by : digits < 0 ? Math.round(n * by) / by : Number(n.toFixed(digits));
}
const numeric = (value: unknown, filter: string): number => {
  const n = numberOf(value) ?? (yesNo(value, true) ? 1 : yesNo(value, false) ? 0 : undefined);
  if (n === undefined) throw new JinjaError(`the prompt reckons with ${JSON.stringify(value)} (${filter}), which is no number`);
  return n;
};

/** What + - * / // % and ** make of two values, as Python does: 7 / 2 is 3.5, 7 // 2 is 3, "a" + "b" is "ab". */
function reckon(sign: string, left: unknown, right: unknown): unknown {
  const wrong = (): never => {
    throw new JinjaError(`the prompt reckons ${JSON.stringify(left)} ${sign} ${JSON.stringify(right)}, which Python refuses`);
  };
  if (sign === "+" && Array.isArray(left) && Array.isArray(right)) return [...left, ...right];
  const [a, b] = [left, right].map((side) => numberOf(side) ?? (typeof side === "boolean" ? Number(side) : undefined));
  if (sign === "%" && typeof left === "string" && a === undefined) return formatted(left, right);
  if (a === undefined || b === undefined) {
    // a text and a number that a case gives as text can't be told apart from two texts, and Python refuses the first
    if (sign === "+" && typeof left === "string" && typeof right === "string" && a === undefined && b === undefined) return left + right;
    if (sign === "+" && typeof left === "string" && typeof right === "string") return left + right;
    if (sign === "*" && typeof left === "string" && a === undefined && typeof b === "number" && Number.isInteger(b)) return left.repeat(Math.max(b, 0));
    return wrong();
  }
  if (/^(?:\/|\/\/|%)$/.test(sign) && b === 0) return wrong();
  const floats = [left, right].some(isDecimal);
  const n = sign === "+" ? a + b : sign === "-" ? a - b : sign === "*" ? a * b : sign === "/" ? a / b : sign === "//" ? Math.floor(a / b) : sign === "%" ? a - b * Math.floor(a / b) : a ** b;
  if (!Number.isFinite(n)) return wrong();
  return floats || sign === "/" || (sign === "**" && b < 0) ? decimal(n) : n;
}

/** "%s has %d" % (name, count), and the filter of that name: %s, %d, %f and %.2f. */
function formatted(text: string, given: unknown): string {
  const values = Array.isArray(given) ? [...given] : [given];
  const out = text.replace(/%(?:(%)|(0?)(\d*)(?:\.(\d+))?([sdif])|([\s\S]?))/g, (all, percent, zero, width, digits, kind) => {
    if (percent) return "%";
    if (!kind) throw new JinjaError(`the prompt fills in ${JSON.stringify(text)}, where regressly can't read "${all}"`);
    if (!values.length) throw new JinjaError(`the prompt fills in ${JSON.stringify(text)} with too few values`);
    const value = values.shift();
    const own = kind === "s" ? printed(value).slice(0, digits === undefined ? undefined : Number(digits)) : kind === "f" ? rounded(numeric(value, all), Number(digits ?? 6)).toFixed(Number(digits ?? 6)) : String(Math.trunc(numeric(value, all)));
    return own.padStart(Number(width || 0), zero && kind !== "s" ? "0" : " ");
  });
  if (values.length) throw new JinjaError(`the prompt fills in ${JSON.stringify(text)} with too many values`);
  return out;
}

/** The filters for numbers. */
const NUMBERS: Record<string, (value: unknown, ...given: unknown[]) => unknown> = {
  // a text that is no number becomes 0, or what the filter is given for that
  int: (value, other) => (/^\s*[-+]?\d+(?:\.\d*)?(?:e[-+]?\d+)?\s*$/i.test(printed(value)) ? Math.trunc(Number(printed(value))) + 0 : yesNo(value, true) ? 1 : (other ?? 0)),
  float: (value, other) => (/^\s*[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?\s*$/i.test(printed(value)) ? decimal(Number(printed(value))) : yesNo(value, true) ? "1.0" : (other ?? "0.0")),
  abs: (value) => (isDecimal(value) ? decimal(Math.abs(numeric(value, "abs"))) : Math.abs(numeric(value, "abs"))),
  round: (value, digits, way) => {
    const [n, places] = [numeric(value, "round"), Number(plain(digits ?? 0))];
    const name = plain(way ?? "common");
    if (name !== "common") return decimal((name === "ceil" ? Math.ceil : Math.floor)(n * 10 ** places) / 10 ** places);
    return isDecimal(value) ? decimal(rounded(n, places)) : rounded(n, places);
  },
};

/** Jinja's filters that real prompts use. Each function's parameters are the value and what the filter may be given. */
const FILTERS: Record<string, (value: unknown, ...given: unknown[]) => unknown> = {
  length: (value) => size(value),
  count: (value) => size(value),
  join: (value, by, attribute) => (attribute === undefined ? itemsOf(value) : itemsOf(value).map((item) => inside(item, attribute) ?? "")).map(printed).join(by === undefined || by === null ? "" : printed(by)),
  // default(x, true) is also for a name that is there and empty
  default: (value, other, empty) => (value === undefined || value === null || (empty !== undefined && !isNo(empty) && isNo(value)) ? (other ?? "") : value),
  d: (value, other, empty) => FILTERS.default(value, other, empty),
  tojson: (value, indent) => json(value, Number(plain(indent ?? 0)) || 0),
  upper: (value) => printed(value).toUpperCase(),
  lower: (value) => printed(value).toLowerCase(),
  trim: (value, chars) => {
    if (chars === undefined || chars === null) return printed(value).trim();
    const [text, off] = [[...printed(value)], [...printed(chars)]];
    while (text.length && off.includes(text[0])) text.shift();
    while (text.length && off.includes(text.at(-1)!)) text.pop();
    return text.join("");
  },
  capitalize: (value) => capital(printed(value)),
  // a word starts after a space, a dash or an opening bracket: "it's a re-run" is "It's A Re-Run"
  title: (value) => printed(value).split(/([-\s({[<]+)/).map(capital).join(""),
  replace: (value, from, to, times) => {
    const parts = printed(value).split(printed(from ?? ""));
    const kept = times === undefined || times === null ? parts.length : Number(plain(times));
    return parts.reduce((text, part, n) => text + printed(n <= kept ? (to ?? "") : (from ?? "")) + part);
  },
  first: (value) => (Array.isArray(value) ? value : [...plain(value)])[0] ?? "",
  last: (value) => (Array.isArray(value) ? value : [...plain(value)]).at(-1) ?? "",
  string: (value) => printed(value),
  safe: (value) => value,
  // every line but the first, and no empty ones; Python ends a line at more characters than \n
  indent: (value, by, first, blank) => {
    const space = " ".repeat(Number(by ?? 4));
    const text = printed(value).replace(/\r\n|[\r\v\f\x1c-\x1e\x85\u2028\u2029]/g, "\n");
    return (isNo(first ?? false) ? "" : space) + text.replace(isNo(blank ?? false) ? /\n(?=[^\n])/g : /\n/g, `\n${space}`);
  },
  ...LISTS,
  ...NUMBERS,
  format: (value, one, two, three, four) => formatted(printed(value), [one, two, three, four].filter((given) => given !== undefined)),
  truncate: (value, length, cut, end, leeway) => {
    const [text, most, close] = [[...printed(value)], Number(plain(length ?? 255)), printed(end ?? "...")];
    if (text.length <= most + Number(plain(leeway ?? 5))) return text.join("");
    const kept = text.slice(0, Math.max(most - [...close].length, 0)).join("");
    return (isNo(cut ?? false) && kept.includes(" ") ? kept.slice(0, kept.lastIndexOf(" ")) : kept) + close;
  },
  wordcount: (value) => printed(value).match(/[\p{L}\p{N}_]+/gu)?.length ?? 0,
  striptags: (value) =>
    printed(value)
      .replace(/<!--.*?-->|<[^>]*>/gs, "")
      .trim()
      .split(/\s+/)
      .join(" ")
      .replace(/&(amp|lt|gt|quot|nbsp|#39|#34);/g, (_, name: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', nbsp: "\u00a0", "#39": "'", "#34": '"' })[name]!),
  center: (value, width) => {
    const text = printed(value);
    const room = Math.max(Number(plain(width ?? 80)) - [...text].length, 0);
    // Python puts the odd space on the left when the whole width is odd
    const left = Math.floor(room / 2) + (room % 2 && Number(plain(width ?? 80)) % 2 ? 1 : 0);
    return " ".repeat(left) + text + " ".repeat(room - left);
  },
  urlencode: (value) => {
    if (value && typeof value === "object") throw new JinjaError("the prompt makes a query of a list or map with urlencode, which only the app fills in");
    return encodeURIComponent(printed(value)).replace(/%2F/g, "/").replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  },
  e: (value) => escape(value),
  escape: (value) => escape(value),
};

/** A number in the template's vars is text here, and "3" is taken for the number a test writes as 3. */
const numberOf = (value: unknown): number | undefined => (typeof value === "number" ? value : typeof value === "string" && /^-?\d+(?:\.\d+)?$/.test(value) ? Number(value) : undefined);
const yesNo = (value: unknown, wanted: boolean) => value === wanted || value === String(wanted);
const isSame = (a: unknown, b: unknown): boolean => (a && typeof a === "object") || (b && typeof b === "object") ? JSON.stringify(a) === JSON.stringify(b) : plain(a) === plain(b);

/** Which of two comes first, as Python orders them: numbers by size, texts by letter, lists item by item. */
function order(a: unknown, b: unknown): number {
  const [x, y] = [numberOf(a), numberOf(b)];
  if (x !== undefined && y !== undefined) return x - y;
  if (Array.isArray(a) && Array.isArray(b)) {
    for (let n = 0; n < Math.min(a.length, b.length); n++) if (order(a[n], b[n])) return order(a[n], b[n]);
    return a.length - b.length;
  }
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  if (typeof a === "string" && typeof b === "string") return a < b ? -1 : a > b ? 1 : 0;
  throw new JinjaError(`the prompt sorts or compares ${JSON.stringify(a)} with ${JSON.stringify(b)}, which Python refuses`);
}

/** What may follow "is". Each function's second parameter is what the test is given: is divisibleby(3). */
const TESTS: Record<string, (value: unknown, other?: unknown) => boolean> = {
  none: (value) => plain(value) === "",
  None: (value) => plain(value) === "",
  true: (value) => yesNo(value, true),
  false: (value) => yesNo(value, false),
  boolean: (value) => yesNo(value, true) || yesNo(value, false),
  number: (value) => numberOf(value) !== undefined || yesNo(value, true) || yesNo(value, false),
  integer: (value) => /^-?\d+$/.test(printed(value)),
  float: (value) => /^-?\d+\.\d+$/.test(printed(value)),
  string: (value) => typeof value === "string" && !TESTS.number(value),
  mapping: (value) => !!value && typeof value === "object" && !Array.isArray(value),
  iterable: (value) => typeof value === "object" ? !!value : !TESTS.number(value),
  sequence: (value) => TESTS.iterable(value),
  odd: (value) => Math.abs(Number(plain(value)) % 2) === 1,
  even: (value) => Number(plain(value)) % 2 === 0,
  lower: (value) => printed(value) === printed(value).toLowerCase() && printed(value) !== printed(value).toUpperCase(),
  upper: (value) => printed(value) === printed(value).toUpperCase() && printed(value) !== printed(value).toLowerCase(),
  divisibleby: (value, by) => Number(plain(value)) % Number(plain(by)) === 0,
  in: (value, list) => (Array.isArray(list) ? list.some((item) => isSame(item, value)) : list && typeof list === "object" ? Object.hasOwn(list, plain(value)) : plain(list).includes(plain(value))),
  ...Object.fromEntries(["eq", "equalto", "sameas"].map((name) => [name, (value: unknown, other: unknown) => isSame(value, other)])),
  ne: (value, other) => !isSame(value, other),
  ...Object.fromEntries(["gt", "greaterthan"].map((name) => [name, (value: unknown, other: unknown) => order(value, other) > 0])),
  ...Object.fromEntries(["lt", "lessthan"].map((name) => [name, (value: unknown, other: unknown) => order(value, other) < 0])),
  ge: (value, other) => order(value, other) >= 0,
  le: (value, other) => order(value, other) <= 0,
};

const cutOff = (value: unknown, chars: unknown, start: boolean, end: boolean): string => {
  const text = printed(value);
  const kept = FILTERS.trim(text, chars) as string;
  const from = text.indexOf(kept);
  return (start ? "" : text.slice(0, from)) + kept + (end ? "" : text.slice(from + kept.length));
};
const mapOf = (value: unknown, method: string): object => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new JinjaError(`the prompt asks for .${method}() of ${JSON.stringify(value)}, which is no map`);
  return value;
};
const starts = (value: unknown, wanted: unknown, test: (text: string, part: string) => boolean) => (Array.isArray(wanted) ? wanted : [wanted]).some((part) => test(printed(value), printed(part)));

/** Python's own methods of texts, lists and maps that prompts use. Each function's parameters are the value and what the method may be given. */
const METHODS: Record<string, (value: unknown, ...given: unknown[]) => unknown> = {
  range: (_, ...given) => range(given),
  upper: (value) => printed(value).toUpperCase(),
  lower: (value) => printed(value).toLowerCase(),
  capitalize: (value) => capital(printed(value)),
  // unlike the filter, a new word starts after anything that is no letter: "It'S"
  title: (value) => printed(value).replace(/\p{L}+/gu, capital),
  strip: (value, chars) => cutOff(value, chars, true, true),
  lstrip: (value, chars) => cutOff(value, chars, true, false),
  rstrip: (value, chars) => cutOff(value, chars, false, true),
  replace: (value, from, to, times) => FILTERS.replace(value, from, to, times),
  split: (value, by, times) => {
    const most = times === undefined ? Infinity : Number(plain(times));
    if (by === undefined || by === null) {
      if (most !== Infinity) throw new JinjaError("the prompt splits a text with a number and no sign to split at, which only the app fills in");
      return printed(value).split(/\s+/).filter(Boolean);
    }
    const parts = printed(value).split(printed(by));
    return parts.length - 1 > most && most >= 0 ? [...parts.slice(0, most), parts.slice(most).join(printed(by))] : parts;
  },
  splitlines: (value) => {
    const lines = printed(value).split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/);
    return lines.at(-1) ? lines : lines.slice(0, -1);
  },
  join: (by, value) => itemsOf(value).map(printed).join(printed(by)),
  startswith: (value, wanted) => starts(value, wanted, (text, part) => text.startsWith(part)),
  endswith: (value, wanted) => starts(value, wanted, (text, part) => text.endsWith(part)),
  find: (value, part) => [...printed(value).split(printed(part))[0]].length * (printed(value).includes(printed(part)) ? 1 : 0) - (printed(value).includes(printed(part)) ? 0 : 1),
  count: (value, part) => (Array.isArray(value) ? value.filter((item) => isSame(item, part)).length : printed(value).split(printed(part)).length - 1),
  index: (value, part) => {
    const at = Array.isArray(value) ? value.findIndex((item) => isSame(item, part)) : (METHODS.find(value, part) as number);
    if (at < 0) throw new JinjaError(`the prompt asks where ${JSON.stringify(part)} stands in ${JSON.stringify(value)}, which doesn't have it`);
    return at;
  },
  isdigit: (value) => /^\p{Nd}+$/u.test(printed(value)),
  cycle: (loop, ...given) => given[Number((loop as { index0?: number }).index0) % given.length],
  changed: (loop, ...given) => {
    const last = (loop as Record<symbol, { changed?: string }>)[LAST];
    const now = JSON.stringify(given);
    if (last.changed === now) return false;
    last.changed = now;
    return true;
  },
  items: (value) => pairsOf(mapOf(value, "items")),
  keys: (value) => Object.keys(mapOf(value, "keys")),
  values: (value) => Object.values(mapOf(value, "values")),
};

/** On a loop: what loop.changed() was last asked about, which all its rounds share. */
const LAST = Symbol("last");
/** range(3), range(1, 10, 2) */
function range(given: unknown[]): number[] {
  const [a, b, step = 1] = given.map((n) => whole(n));
  const [from, to] = b === undefined ? [0, a ?? 0] : [a ?? 0, b];
  const count = Math.max(Math.ceil((to - from) / step), 0);
  if (!step || count > 10000) throw new JinjaError(`the prompt counts with range(${given.map(printed).join(", ")}), which is more than a prompt can hold`);
  return Array.from({ length: count }, (_, n) => from + n * step);
}

/** The names a filter's arguments have in Jinja, for tojson(indent=2). */
const GIVEN: Record<string, string[]> = {
  join: ["d", "attribute"],
  sort: ["reverse", "case_sensitive", "attribute"],
  unique: ["case_sensitive", "attribute"],
  "map(attribute)": ["attribute", "default"],
  sum: ["attribute", "start"],
  max: ["case_sensitive", "attribute"],
  min: ["case_sensitive", "attribute"],
  dictsort: ["case_sensitive", "by", "reverse"],
  batch: ["linecount", "fill_with"],
  default: ["default_value", "boolean"], d: ["default_value", "boolean"], tojson: ["indent"], indent: ["width", "first", "blank"], replace: ["old", "new", "count"], truncate: ["length", "killwords", "end", "leeway"], round: ["precision", "method"], int: ["default"], float: ["default"], trim: ["chars"], center: ["width"] };

/** A whole number for a place in a list; undefined for none. */
function whole(value: unknown): number | undefined {
  if (value === null || value === "") return undefined;
  const n = Number(plain(value));
  if (!Number.isInteger(n)) throw new JinjaError(`the prompt takes a part of a list at ${JSON.stringify(value)}, which is no whole number`);
  return n;
}

/** What a var's text holds when it is a list or a map, which a suite keeps as JSON. */
function parsed(text: unknown): unknown {
  if (typeof text !== "string" || !/^\s*[[{]/.test(text)) return text;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * A template that asJinja() marked, filled in with a case's vars. `missing` are the names it needed and didn't get: only
 * those of the parts these vars lead to. A JinjaError when a loop is given something that is no list.
 */
export function fillJinja(marked: string, vars: Record<string, string>): { text: string; missing: string[] } {
  const missing = new Set<string>();
  type Scope = Record<string, unknown>;
  /** user.name is the var of that name, or else the name in the map user. Undefined when there is none. */
  const find = (name: string, scope: Scope): unknown => {
    if (Object.hasOwn(scope, name)) return scope[name];
    const [first, ...path] = name.split(".");
    if (!path.length || !Object.hasOwn(scope, first)) return undefined;
    return path.reduce<unknown>((at, key) => (at && typeof at === "object" && Object.hasOwn(at, key) ? (at as Scope)[key] : undefined), parsed(scope[first]));
  };
  const get = (name: string, scope: Scope): unknown => {
    const value = find(name, scope);
    // there is no loop.previtem at the start, and Jinja prints nothing then
    // nor what a macro is not given
    if (value === undefined && !Object.hasOwn(scope, name) && !(name.startsWith("loop.") && Object.hasOwn(scope, "loop"))) missing.add(name);
    return value ?? (value === null ? null : "");
  };
  const read = (e: Expression, scope: Scope): unknown => {
    switch (e.kind) {
      case "text":
        return e.text;
      case "constant":
        return e.value;
      case "name":
        return get(e.name, scope);
      case "not":
        return isNo(read(e.of, scope));
      // as in Python, "a or b" is a or b itself, not true
      case "and": {
        const left = read(e.left, scope);
        return isNo(left) ? left : read(e.right, scope);
      }
      case "or": {
        const left = read(e.left, scope);
        return isNo(left) ? read(e.right, scope) : left;
      }
      case "same":
        return plain(read(e.left, scope)) === plain(read(e.right, scope));
      case "differs":
        return plain(read(e.left, scope)) !== plain(read(e.right, scope));
      case "<":
      case ">":
      case "<=":
      case ">=": {
        const [left, right] = [e.left, e.right].map((side) => Number(plain(read(side, scope)) || NaN));
        return e.kind === "<" ? left < right : e.kind === ">" ? left > right : e.kind === "<=" ? left <= right : left >= right;
      }
      case "filter": {
        const given = e.with.map((w) => read(w, scope));
        // default() is for a name that isn't there, so that one is not missing
        const value = (e.name === "default" || e.name === "d") && e.of.kind === "name" ? find(e.of.name, scope) : read(e.of, scope);
        return FILTERS[e.name](parsed(value), ...given);
      }
      case "in": {
        const wanted = plain(read(e.of, scope));
        const list = Array.isArray(e.list) ? e.list.map((item) => read(item, scope)) : parsed(read(e.list, scope));
        const has = Array.isArray(list) ? list.some((item) => plain(item) === wanted) : list && typeof list === "object" ? Object.hasOwn(list, wanted) : plain(list).includes(wanted);
        return has !== e.not;
      }
      case "null":
        return null;
      case "macro": {
        const made = scope[e.name] as { [MACRO]?: { node: Node & { kind: "macro" }; scope: Scope } } | undefined;
        if (!made?.[MACRO]) throw new JinjaError(`the prompt calls ${e.name}() before the macro of that name`);
        const { node, scope: outer } = made[MACRO];
        const names = node.params.map(([name]) => name);
        const extra = e.named.find(([name]) => !names.includes(name) || names.indexOf(name) < e.with.length);
        if (e.with.length > names.length || extra) throw new JinjaError(`the prompt gives the macro ${e.name} ${extra ? `"${extra[0]}", which it doesn't take (or twice)` : `${e.with.length} values, and it takes ${names.length}`}`);
        // a macro sees the names of its own file and not those of the place it is called from
        const own: Scope = { ...outer };
        for (const [n, [name, other]] of node.params.entries()) {
          const given = e.with[n] ?? e.named.find(([key]) => key === name)?.[1];
          own[name] = given ? read(given, scope) : other ? read(other, own) : undefined;
        }
        return write(node.body, own);
      }
      case "call":
        return METHODS[e.method](parsed(read(e.of, scope)), ...e.with.map((w) => parsed(read(w, scope))));
      case "sum":
        return reckon(e.sign, parsed(read(e.left, scope)), parsed(read(e.right, scope)));
      case "all":
        return e.of.every((each) => read(each, scope));
      case "glue":
        return e.parts.map((part) => printed(read(part, scope))).join("");
      case "list": {
        const items = e.items.map((item) => read(item, scope));
        if (e.pair) PAIRS.add(items);
        return items;
      }
      case "map":
        return Object.fromEntries(e.entries.map(([key, to]) => [key, read(to, scope)]));
      case "item": {
        const of = parsed(read(e.of, scope));
        const key = plain(read(e.key, scope));
        const at = Array.isArray(of) && /^-\d+$/.test(key) ? String(of.length + Number(key)) : key;
        if (of && typeof of === "object" && Object.hasOwn(of, at)) return (of as Scope)[at];
        // one letter of a text
        if (typeof of === "string" && /^-?\d+$/.test(key)) return [...of].at(Number(key)) ?? "";
        return e.or ? read(e.or, scope) : "";
      }
      case "part": {
        const of = parsed(read(e.of, scope));
        const [from, to, step = 1] = e.ends.map((end) => (end ? whole(read(end, scope)) : undefined));
        const items = Array.isArray(of) ? of : typeof of === "string" ? [...of] : undefined;
        if (!items || !step) throw new JinjaError("the prompt takes a part of something that is no list or text");
        // as Python counts: from the end when below 0, and [::-1] turns it round
        const place = (n: number | undefined, open: number) => (n === undefined ? open : Math.min(Math.max(n < 0 ? n + items.length : n, step < 0 ? -1 : 0), step < 0 ? items.length - 1 : items.length));
        const [first, end] = [place(from, step < 0 ? items.length - 1 : 0), place(to, step < 0 ? -1 : items.length)];
        const kept: unknown[] = [];
        for (let n = first; step < 0 ? n > end : n < end; n += step) kept.push(items[n]);
        return Array.isArray(of) ? kept : kept.join("");
      }
      case "choice":
        return isNo(read(e.when, scope)) ? (e.no ? read(e.no, scope) : "") : read(e.yes, scope);
      case "is":
        return (e.test === "defined" ? find((e.of as { name: string }).name, scope) !== undefined : TESTS[e.test](parsed(read(e.of, scope)), e.with && parsed(read(e.with, scope)))) !== e.not;
    }
  };
  const repeat = (node: Node & { kind: "for" }, scope: Scope): string => {
    // a name that a case gives something else is a mistake in the case, and the message says what it should be
    const pairs = node.of.kind === "call" && node.of.method === "items" && node.of.of.kind === "name";
    const from = pairs ? (node.of as { of: Expression }).of : node.of;
    const value = parsed(read(from, scope));
    const isMap = !!value && typeof value === "object" && !Array.isArray(value);
    const items = pairs && isMap ? pairsOf(value) : value === "" || value === null ? [] : isMap && !pairs ? Object.keys(value) : value;
    if (from.kind === "name" && (!Array.isArray(items) || (pairs && !isMap && items.length)))
      throw new JinjaError(`the prompt repeats a part for each of "${from.name}", so give it a ${pairs ? "map" : "list"}, e.g. ${from.name}: ${pairs ? "{ a: 1 }" : "[a, b]"}`);
    const scopes = itemsOf(items).map((item: unknown): Scope => {
      if (node.names.length === 1) return { ...scope, [node.names[0]]: item };
      if (Array.isArray(item) && item.length === node.names.length) return { ...scope, ...Object.fromEntries(node.names.map((name, n) => [name, item[n]])) };
      throw new JinjaError(`the prompt reads ${node.names.join(", ")} from each of "${node.label}", so give it a list of lists with ${node.names.length} values each`);
    });
    const kept = scopes.filter((own) => !node.when || !isNo(read(node.when, own)));
    if (!kept.length) return write(node.none, { ...scope });
    const itemAt = (i: number) => (node.names.length === 1 ? kept[i][node.names[0]] : node.names.map((name) => kept[i][name]));
    const last: { changed?: string } = {};
    const loopAt = (i: number): Scope => ({
      index: i + 1,
      index0: i,
      first: i === 0,
      last: i === kept.length - 1,
      length: kept.length,
      revindex: kept.length - i,
      revindex0: kept.length - i - 1,
      // it counts only in a loop that calls itself
      depth: 1,
      depth0: 0,
      ...(i ? { previtem: itemAt(i - 1) } : {}),
      ...(i < kept.length - 1 ? { nextitem: itemAt(i + 1) } : {}),
      [LAST]: last,
    });
    return kept.map((own, i) => write(node.body, { ...own, loop: loopAt(i) })).join("");
  };
  const write = (nodes: Node[], scope: Scope): string =>
    nodes
      .map((node) => {
        if (node.kind === "text") return node.text;
        if (node.kind === "value") return printed(node.of && !Object.hasOwn(vars, node.name) ? read(node.of, scope) : get(node.name, scope));
        if (node.kind === "for") return repeat(node, scope);
        // the values are read before any of the names is there, as Jinja does
        if (node.kind === "with") return write(node.body, { ...scope, ...Object.fromEntries(node.names.map(([name, to]) => [name, read(to, scope)])) });
        if (node.kind === "macro") {
          scope[node.name] = { [MACRO]: { node, scope } };
          return "";
        }
        if (node.kind === "import") {
          const own: Scope = {};
          write(node.macros, own);
          for (const [name, as] of node.names) scope[as] = own[name];
          return "";
        }
        if (node.kind === "sets") {
          const value = parsed(read(node.to, scope));
          const values = node.names.length === 1 ? [value] : itemsOf(value);
          if (values.length !== node.names.length) throw new JinjaError(`the prompt sets ${node.names.join(", ")} from ${values.length} values`);
          for (const [n, name] of node.names.entries()) {
            const [first, key] = name.split(".");
            if (key === undefined) scope[name] = values[n];
            // the same namespace is seen in the loop and after it
            else if (scope[first] && typeof scope[first] === "object") (scope[first] as Scope)[key] = values[n];
            else throw new JinjaError(`the prompt sets ${name}, and ${first} is no namespace`);
          }
          return "";
        }
        if (node.kind === "space") {
          scope[node.name] = Object.fromEntries(node.names.map(([name, to]) => [name, read(to, scope)]));
          return "";
        }
        if (node.kind === "kept") {
          const text = write(node.body, { ...scope });
          const value = node.of ? read(node.of, { ...scope, [BODY]: text }) : text;
          if (!node.name) return printed(value);
          scope[node.name] = value;
          return "";
        }
        if (node.kind === "set") {
          scope[node.name] = read(node.to, scope);
          return "";
        }
        const branch = node.branches.find((b) => !b.when || !isNo(read(b.when, scope)));
        return branch ? write(branch.body, scope) : "";
      })
      .join("");
  return { text: write(JSON.parse(marked.slice(MARK.length)) as Node[], { ...vars }), missing: [...missing] };
}
