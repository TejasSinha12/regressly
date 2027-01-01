import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseCsv, readDataset } from "../src/dataset.js";
import { findSuiteFiles, parseSuite } from "../src/suite.js";

describe("cases from a data file", () => {
  it("reads CSV with quotes, commas, line breaks, a BOM and Windows line ends", () => {
    const rows = parseCsv('\uFEFFq,a\r\n"Hi, ""you""\r\nthere",1\r\n\r\nplain,"" \n');
    expect(rows).toEqual([
      { line: 1, cells: ["q", "a"] },
      { line: 2, cells: ['Hi, "you"\nthere', "1"] },
      { line: 5, cells: ["plain", " "] },
    ]);
    expect(() => parseCsv('q\n"open')).toThrow(/line 2 has a quote/);
  });

  it("names a row by its name column, or by its first field, and keeps names apart", () => {
    const cases = readDataset("question,expected\nRefund?,30 days\nRefund?,a month\n" + "x".repeat(80) + ",y", "q.csv");
    expect(cases.map((c) => c.name)).toEqual(["Refund?", "Refund? (2)", "x".repeat(59) + "…"]);
    expect(cases[0].vars).toEqual({ question: "Refund?", expected: "30 days" });
    expect(readDataset("name,q\nrefund,Refund?", "q.csv")).toEqual([{ name: "refund", vars: { name: "refund", q: "Refund?" } }]);
  });

  it("reads JSON lines and JSON, as rows of data or as full cases", () => {
    const text = '{"q":"Hi","n":3,"note":null}\n\n{"name":"full","vars":{"q":"Yo"},"expect":[{"contains":"x"}]}\n';
    expect(readDataset(text, "q.jsonl")).toEqual([
      { name: "Hi", vars: { q: "Hi", n: 3, note: "" } },
      { name: "full", vars: { q: "Yo" }, expect: [{ contains: "x" }] },
    ]);
    expect(readDataset('[{"q":"Hi"}]', "q.json")).toHaveLength(1);
  });

  it("says what is wrong with a data file, and on which line", () => {
    expect(() => readDataset("q,a\nHi, there,1", "q.csv")).toThrow("line 2 has 3 cells, but the first row names 2 columns");
    expect(() => readDataset("q,q\n1,2", "q.csv")).toThrow('two columns are called "q"');
    expect(() => readDataset("q,a", "q.csv")).toThrow("has no cases");
    expect(() => readDataset('{"q":1}\n{oops', "q.jsonl")).toThrow("line 2 is not valid JSON");
    expect(() => readDataset('{"q":1}', "q.json")).toThrow("must hold a list");
    expect(() => readDataset("q", "q.txt")).toThrow(".csv, .tsv, .jsonl, .json or .yaml");
  });

  it("fills a test file's cases, alone or next to written ones, with paths relative to the data file", () => {
    const files: Record<string, string> = {
      "regressly/data/q.csv": "question,expected\nRefund?,30 days\n",
      "regressly/data/full.jsonl": '{"name":"long","vars":{"question":{"file":"long.txt"},"expected":"x"}}',
      "regressly/data/long.txt": "A long question",
    };
    const read = (path: string) => {
      if (!(path in files)) throw new Error("missing");
      return files[path];
    };
    const suite = (cases: string) => parseSuite(`prompt: "{{question}}"\nexpect: [{ icontains: "{{expected}}" }]\ncases: ${cases}`, "regressly/bot.yaml", { read });
    expect(suite("{ file: data/q.csv }").cases[0]).toMatchObject({ name: "Refund?", expect: [{ type: "contains", value: "30 days" }] });
    const mixed = suite("[{ file: data/q.csv }, { file: data/full.jsonl }, { name: own, vars: { question: Hi, expected: y } }]");
    expect(mixed.cases.map((c) => c.name)).toEqual(["Refund?", "long", "own"]);
    expect(mixed.cases[1].vars.question).toBe("A long question");
    expect(() => suite("{ file: nope.csv }")).toThrow(/"cases" points to nope.csv, which could not be read/);
    expect(() => suite("{ file: ../../secret.csv }")).toThrow(/outside the project/);
    expect(() => suite("[]")).toThrow(/at least one case/);
  });
});

describe("CSV files from a spreadsheet", () => {
  it("reads cells separated by semicolons (Excel in many countries) or tabs", () => {
    const vars = (text: string, file: string) => readDataset(text, file).map((c) => c.vars);
    expect(vars('question;expected\r\n"Refund; how?";30,5\r\n', "q.csv")).toEqual([{ question: "Refund; how?", expected: "30,5" }]);
    expect(vars("question\texpected\nRefund, please?\t30\n", "q.csv")).toEqual([{ question: "Refund, please?", expected: "30" }]);
    expect(vars("question;x,y\ta\nRefund?\t30\n", "q.tsv")).toEqual([{ "question;x,y": "Refund?", a: "30" }]);
    expect(vars("question\nRefund; how?\n", "q.csv")).toEqual([{ question: "Refund; how?" }]);
    expect(() => readDataset("a;b\n1;2;3\n", "q.csv")).toThrow(/line 2 has 3 cells.*text with a semicolon/);
  });
});

describe("what a sheet leaves behind", () => {
  it("skips emptied rows and columns", () => {
    const one = [{ name: "x", vars: { q: "x", a: "y" } }];
    expect(readDataset("q,a\nx,y\n,\n,,\n  \n", "a.csv")).toEqual(one);
    expect(readDataset("q,a,,\nx,y,,\n", "a.csv")).toEqual(one);
    expect(readDataset("q;a;\nx;y\n;;\n", "a.csv")).toEqual(one);
  });

  it("still refuses a column with text and no name, and a row with too many cells", () => {
    expect(() => readDataset("q,a,\nx,y,z\n", "a.csv")).toThrow(/column 3 has no name/);
    expect(() => readDataset("q,,a\nx,,z\n", "a.csv")).toThrow(/column 2 has no name/);
    expect(() => readDataset("q,a\nx,y,z\n", "a.csv")).toThrow(/line 2 has 3 cells/);
    expect(() => readDataset(",,\n", "a.csv")).toThrow(/has no cases/);
  });
});

describe("cases shared in a YAML file", () => {
  const suite = (text: string) => parseSuite('prompt: "{{q}}"\nexpect: [{ contains: x }]\ncases: { file: shared.yaml }\n', "regressly/bot.yaml", { read: () => text });

  it("are written like the cases of a test file", () => {
    const { cases } = suite("- name: version\n  vars: { q: 1.10 }\n  expect:\n    - contains: 007\n");
    expect(cases[0]).toMatchObject({ name: "version", vars: { q: "1.10" }, expect: [{ type: "contains", value: "007" }] });
  });

  it("say which file has the mistake", () => {
    expect(() => suite("- name: a\n  b\n")).toThrow('regressly/bot.yaml: "cases": shared.yaml is not valid YAML');
    expect(() => suite("cases: []\n")).toThrow('"cases": shared.yaml: must hold a list of cases');
    expect(() => suite("- vars: { q: a }\n  expect: [{ contains: no #1 }]\n")).toThrow("shared.yaml");
  });
});

it("a list of shared cases in the tests folder is not a test file", async () => {
  const dir = await mkdtemp(join(tmpdir(), "regressly-shared-"));
  try {
    await writeFile(join(dir, "a.yaml"), "# a test\nprompt: x\ncases: { file: shared.yaml }\n");
    await writeFile(join(dir, "shared.yaml"), "# cases for two prompts\n\n- name: a\n");
    expect(await findSuiteFiles([dir])).toEqual([join(dir, "a.yaml")]);
    expect(await findSuiteFiles([join(dir, "shared.yaml")])).toHaveLength(1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
