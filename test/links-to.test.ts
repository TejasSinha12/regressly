import { describe, expect, it } from "vitest";
import { parseCheck, runCheck } from "../src/checks.js";

const check = (sites: unknown) => parseCheck({ "links-to": sites }, "a.yaml");
const passes = (sites: unknown, answer: string) => runCheck(check(sites), answer).pass;

describe("links-to", () => {
  it("allows the site, its subdomains and an answer without links", () => {
    expect(passes("acme.com", "See https://www.acme.com/a?b=1, docs.acme.com and [us](http://ACME.com).")).toBe(true);
    expect(passes("https://www.acme.com/", "acme.com/help")).toBe(true);
    expect(passes("acme.com", "Call us.")).toBe(true);
  });

  it("is not fooled by a site that only looks like it", () => {
    for (const link of ["https://acme.com.evil.io", "https://notacme.com", "https://acme.com@evil.io/a", "https://evil.io/acme.com"]) expect(passes("acme.com", link), link).toBe(false);
  });

  it("can allow one part of a site", () => {
    expect(passes("github.com/acme", "https://github.com/acme/app and https://github.com/acme")).toBe(true);
    expect(passes("github.com/acme", "https://github.com/acme-fake/app")).toBe(false);
    expect(passes("github.com/acme", "https://github.com")).toBe(false);
  });

  it("names each link that goes elsewhere once", () => {
    expect(runCheck(check(["acme.com", "acme.org"]), "https://a.io/x https://a.io/x https://b.io").reason).toBe("answer links to https://a.io/x, https://b.io, not acme.com or acme.org");
  });

  it("refuses what is not a site", () => {
    for (const wrong of [true, [], "acme", ["acme.com", 3]]) expect(() => check(wrong)).toThrow(/needs a site or a list of sites/);
  });
});
