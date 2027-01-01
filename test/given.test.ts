import { describe, expect, it } from "vitest";
import { linksIn, madeUp, siteOf } from "../src/given.js";
import { run } from "../src/run.js";
import { parseSuite } from "../src/suite.js";

const numbers = (answer: string, given: string) => madeUp(answer, given, ["numbers"]);
const links = (answer: string, given: string) => madeUp(answer, given, ["links"]);

describe("made-up numbers", () => {
  it("finds one the prompt doesn't have, once", () => {
    expect(numbers("It costs $45, yes 45, for 2 days.", "The price is $40 for 2 days")).toEqual(["45"]);
  });

  it("knows the same number in another spelling", () => {
    expect(numbers("1200 and 1,200 and 1.200,00", "a total of $1,200.00")).toEqual([]);
    expect(numbers("₹120000", "₹1,20,000")).toEqual([]);
    expect(numbers("3 days", "within three days")).toEqual([]);
    expect(numbers("30 days", "३० दिन")).toEqual([]);
    expect(numbers("May 5, 2026 at 9:05", "2026-05-05T09:05")).toEqual([]);
    expect(numbers("2.5 stars", "2.50 stars")).toEqual([]);
  });

  it("reads the numbers a prompt has in words", () => {
    expect(numbers("24 hours, 3rd floor, 12 eggs, 99 items", "within twenty-four hours, on the third floor, a dozen eggs, ninety-nine items")).toEqual([]);
    expect(numbers("45 days", "forty days, five people")).toEqual(["45"]);
    expect(numbers("34", "thirty or four")).toEqual(["34"]);
  });

  it("knows 1.5 million, 40k and 2 crore in full, both ways", () => {
    expect(numbers("$1.5 million, $1.5M, 40k users and 2 crore", "1,500,000 dollars, 40,000 users, ₹2,00,00,000")).toEqual([]);
    expect(numbers("1,500,000 and 40,000 and 1100000", "$1.5 million, 40K and 1.1M")).toEqual([]);
    expect(numbers("$1.6 million", "1,500,000 dollars")).toEqual(["1.6"]);
    // 5 meters and 5 bytes are no millions
    expect(numbers("5000000", "5m wide, 5b")).toEqual(["5000000"]);
  });

  it("knows the same time in another spelling", () => {
    expect(numbers("Open 9:00 AM to 5:00 PM, or 09:00-17:00", "Open 9am-5pm")).toEqual([]);
    expect(numbers("until 5 p.m. or 5:30 PM", "until 17:00, on Friday 17:30")).toEqual([]);
    expect(numbers("9:00 to 5:00", "from 9 to 5")).toEqual([]);
    expect(numbers("at 12 AM", "at 00:00")).toEqual([]);
  });

  it("does not take one time for another", () => {
    expect(numbers("until 6 pm", "until 17:00")).toEqual(["6"]);
    expect(numbers("until 18:00", "until 5pm")).toEqual(["18", "00"]);
    expect(numbers("at 9:45", "at 9:30")).toEqual(["45"]);
    expect(numbers("5 pm", "open at 5:30 pm")).toEqual([]);
    expect(numbers("a ratio of 16:9", "HD")).toEqual(["16", "9"]);
  });

  it("does not take one number for another", () => {
    expect(numbers("35 and 1.5 and 12", "3,5 and 15 and 1.2")).toEqual(["35", "1.5", "12"]);
    expect(numbers("version 1.2.3", "version 1.2.4")).toEqual(["1.2.3"]);
  });

  it("leaves out the numbers of a list, and those inside a link", () => {
    expect(numbers("1. Pack it\n2) Send it\n**3.** Wait 7 days, see https://acme.com/v9", "")).toEqual(["7"]);
  });
});

describe("made-up links", () => {
  it("reads them out of sentences and Markdown", () => {
    expect(linksIn("See [help](https://acme.com/help), https://en.wikipedia.org/wiki/Tide_(sea). Or **www.acme.com**!")).toEqual(["https://acme.com/help", "https://en.wikipedia.org/wiki/Tide_(sea)", "www.acme.com"]);
    expect(linksIn("[https://acme.com](https://acme.com) or acme.com/help.")).toEqual(["https://acme.com", "https://acme.com", "acme.com/help"]);
    expect(linksIn("Mail hi@acme.com, open index.js and e.g. this. Node.js is fine")).toEqual([]);
    expect(siteOf("https://user@www.Acme.com:80/a")).toBe("acme.com");
  });

  it("knows the sites of other countries", () => {
    expect(linksIn("See acme.co.uk/help, shop.acme.com.au, acme.co.in. or acme.de")).toEqual(["acme.co.uk/help", "shop.acme.com.au", "acme.co.in", "acme.de"]);
    expect(links("Go to acme.co.uk", "Our site: www.acme.co.uk")).toEqual([]);
    expect(links("Go to acme.co.uk", "Our site: acme.co")).toEqual(["acme.co.uk"]);
    expect(linksIn("Open main.cs, notes.txt, config.es6 and setup.cfg, or hi@acme.co.uk")).toEqual([]);
  });

  it("compares the page, not how it is written", () => {
    const given = "Returns: https://www.acme.com/returns/";
    expect(links("Go to acme.com/returns or acme.com", given)).toEqual([]);
    expect(links("Go to https://acme.com/refunds", given)).toEqual(["https://acme.com/refunds"]);
  });

  it("finds email addresses", () => {
    expect(madeUp("Write to Help@acme.com or sales@acme.com.", "help@acme.com", ["emails"])).toEqual(["sales@acme.com"]);
  });
});

describe("the no-new check", () => {
  const parse = (more: string, expect = "[{ no-new: [numbers, links] }]") => parseSuite(`model: fake:a\nprompt: "Order {{id}}"\ncases:\n  - { name: one, vars: { id: 77 }, ${more} expect: ${expect} }`, "a.yaml", { read: () => Buffer.from("\x89PNG\r\n\x1a\nphoto", "latin1").toString("base64") });

  it("looks at everything the model was sent", async () => {
    const s = parse("history: [{ user: I paid 12 }, { assistant: Thanks }],");
    const answer = (text: string) => run([s], { providerFor: (id) => ({ id, complete: async () => ({ text, ms: 1 }) }) }).then((r) => r.suites[0].cases[0].checks[0]);
    expect((await answer("Order 77, 12 paid")).pass).toBe(true);
    expect(await answer("Order 77, 13 paid, see https://acme.com/77")).toEqual({
      check: "no-new numbers, links",
      pass: false,
      reason: "answer has https://acme.com/77, 13, which the model was not sent",
    });
  });

  it("refuses an unknown kind, and files it can't read", () => {
    expect(() => parse("", "[{ no-new: names }]")).toThrow(/numbers, links, emails/);
    expect(() => parse("attach: a.png,")).toThrow(/can't read the attached files/);
  });
});

it("stays fast on a very long answer", () => {
  const long = ["a.".repeat(30_000), "1,".repeat(30_000), `https://${")".repeat(30_000)}`, "\n".repeat(30_000), `${"-".repeat(30_000)}@`].join(" ");
  const start = performance.now();
  madeUp(long, long, ["numbers", "links", "emails"]);
  expect(performance.now() - start).toBeLessThan(2000);
});
