import { extname } from "node:path";

export class DatasetError extends Error {}

/** One case read from a data file, in the shape a test file's own cases have. */
export type DataCase = Record<string, unknown>;

/**
 * Split CSV text into rows of cells: quoted cells may hold commas, line breaks and "" for a quote. Each row keeps
 * the line it starts on, for error messages.
 */
export function parseCsv(text: string, separator = ","): { line: number; cells: string[] }[] {
  const rows: { line: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  let wasQuoted = false;
  let line = 1;
  let start = 1;
  const endRow = () => {
    // a blank line is not a row
    if (cells.length || cell || wasQuoted) rows.push({ line: start, cells: [...cells, cell] });
    cells = [];
    cell = "";
    wasQuoted = false;
  };
  const input = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (c === "\n") line++;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (input[i + 1] === '"') cell += input[++i];
      else quoted = false;
    } else if (c === '"' && !cell && !wasQuoted) quoted = wasQuoted = true;
    else if (c === separator) {
      cells.push(cell);
      cell = "";
      wasQuoted = false;
    } else if (c === "\n") {
      endRow();
      start = line;
    } else cell += c;
  }
  if (quoted) throw new DatasetError(`the row starting on line ${start} has a quote (") that is never closed`);
  endRow();
  return rows;
}

/** Excel writes ; between cells in countries that write 1,5 for 1.5, and a copied table has tabs. The first row tells. */
function separatorOf(text: string): string {
  const line = text.split(/\r?\n/, 1)[0].replace(/"[^"]*"/g, "");
  return line.includes(",") ? "," : line.includes("\t") ? "\t" : line.includes(";") ? ";" : ",";
}

function fromCsv(text: string, separator = separatorOf(text)): DataCase[] {
  // a sheet keeps the rows and columns somebody emptied, and saves them as ",,,"
  const blank = (cell: string) => !cell.trim();
  const [header, ...rows] = parseCsv(text, separator).filter((row) => !row.cells.every(blank));
  if (!header) return [];
  const names = header.cells.map((n) => n.trim());
  while (!names.at(-1) && rows.every(({ cells }) => cells.slice(names.length - 1).every(blank))) names.pop();
  for (const { cells } of rows) while (cells.length > names.length && blank(cells.at(-1)!)) cells.pop();
  const empty = names.findIndex((n) => !n);
  if (empty >= 0) throw new DatasetError(`column ${empty + 1} has no name in the first row`);
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice) throw new DatasetError(`two columns are called "${twice}"`);
  return rows.map(({ line, cells }) => {
    if (cells.length !== names.length) {
      throw new DatasetError(`line ${line} has ${cells.length} cell${cells.length === 1 ? "" : "s"}, but the first row names ${names.length} column${names.length === 1 ? "" : "s"} (put quotes around text with a ${separator === "," ? "comma" : separator === ";" ? "semicolon" : "tab"})`);
    }
    return Object.fromEntries(names.map((n, i) => [n, cells[i]]));
  });
}

function fromJsonLines(text: string): unknown[] {
  return text.replace(/^\uFEFF/, "").split("\n").flatMap((line, i) => {
    if (!line.trim()) return [];
    try {
      return [JSON.parse(line)];
    } catch {
      throw new DatasetError(`line ${i + 1} is not valid JSON`);
    }
  });
}

/**
 * The cases in a .csv, .tsv, .jsonl or .json file, or the list a .yaml file holds (`yaml`, which the caller has read). An entry with vars, expect, history, a list to attach, tool-results or then is a case as in a test file; any
 * other is a row of data, whose fields are the case's vars. A row is named by its `name`, or else by its first
 * field, so a case keeps its name (and its baseline) when rows are added above it.
 */
export function readDataset(text: string, file: string, yaml?: unknown): DataCase[] {
  const kind = extname(file).toLowerCase();
  let entries: unknown;
  if (kind === ".csv") entries = fromCsv(text);
  else if (kind === ".tsv") entries = fromCsv(text, "\t");
  else if (kind === ".jsonl" || kind === ".ndjson") entries = fromJsonLines(text);
  else if (kind === ".json") {
    try {
      entries = JSON.parse(text.replace(/^\uFEFF/, ""));
    } catch (error) {
      throw new DatasetError(`not valid JSON: ${(error as Error).message}`);
    }
  } else if (yaml !== undefined) entries = yaml;
  else throw new DatasetError("cases can be read from a .csv, .tsv, .jsonl, .json or .yaml file");
  if (!Array.isArray(entries)) throw new DatasetError("must hold a list of cases");
  if (!entries.length) throw new DatasetError("has no cases");
  const taken = new Map<string, number>();
  return entries.map((entry, i): DataCase => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new DatasetError(`entry ${i + 1} is not a map of fields`);
    const row = entry as Record<string, unknown>;
    if (["vars", "expect", "history", "attach", "tool-results", "then"].some((k) => row[k] && typeof row[k] === "object")) return row;
    // null is an empty field
    const vars = Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v ?? ""]));
    if (typeof row.name === "string" && row.name.trim()) return { name: row.name, vars };
    const first = Object.entries(vars).find(([k, v]) => k !== "name" && v !== "");
    if (!first) throw new DatasetError(`entry ${i + 1} is empty`);
    const label = (typeof first[1] === "string" ? first[1] : JSON.stringify(first[1])).replace(/\s+/g, " ").trim();
    const short = label.length > 60 ? label.slice(0, 59).trimEnd() + "…" : label;
    const n = (taken.get(short) ?? 0) + 1;
    taken.set(short, n);
    return { name: n > 1 ? `${short} (${n})` : short, vars };
  });
}
