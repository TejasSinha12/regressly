import { describe, expect, it } from "vitest";
import { schemaErrors, validateSchema } from "../src/schema.js";

// cases from the official JSON-Schema-Test-Suite that regressly once got wrong
const fits = (schema: Record<string, unknown>, value: unknown) => {
  validateSchema(schema);
  return schemaErrors(schema, value).length === 0;
};
function format(name: string, good: string[], bad: string[]) {
  it(name, () => {
    for (const text of good) expect(fits({ format: name }, text), text).toBe(true);
    for (const text of bad) expect(fits({ format: name }, text), text).toBe(false);
  });
}

describe("the formats", () => {
  format(
    "email",
    ["joe.bloggs@example.com", "te~st+tag@example.co.uk", '"joe bloggs"@example.com', '"joe@bloggs"@example.com', "joe@[127.0.0.1]", "joe@[IPv6:::1]"],
    [".test@example.com", "test.@example.com", "te..st@example.com", "test@iana.org.", "test@iana..com", "test@-iana.org", "test@iana-.com", "a,b@iana.org", "Joe (sales)@iana.org", "<joe@iana.org>", '"test@iana.org', "joe@[127.0.0.300]", "joe@example"],
  );
  format(
    "uri",
    ["https://example.com/a?b=c&d[]=1#top", "http://[::1]:8080/x", "https://user:pw@example.com:443/", "mailto:joe@example.com", "urn:isbn:0451450523", "https://example.com/caf%C3%A9", "https://example.com/café", "data:text/plain,hi", "file:///etc/hosts"],
    ["https://example.com:abc/path", "https://example.com/%zz", "https://example.com/100%", "https://example.com/a\\b", "https://example.com/<id>", "https://example.com/{id}", "http://2001:db8::7334", "https://[@example.com/", "http:/[::1]", "https://example.com/a#b#c", "//example.com/x"],
  );
  format("uri-reference", ["/a/b?c#d", "#top", "", "../x.png", "//example.com/p", "https://example.com"], ["\\\\WINDOWS\\share", "/%A", '/a"b', "/[::1]", "//example.com:abc/p"]);
  format("ipv6", ["::1", "2001:db8::7334", "::ffff:1.2.3.4"], ["fe80::a%eth1", "12345::", "1::2::3"]);
  format("time", ["12:00:00Z", "12:00", "08:30:06.28+05:30", "23:59:60Z", "15:59:60-08:00"], ["12:00:00+24:00", "12:00:00+00:60", "22:59:60Z", "12:00:60"]);
  format("date-time", ["2027-01-01T10:00:00Z", "2027-01-01 10:00", "1998-12-31T23:59:60Z", "1998-12-31T15:59:60.123-08:00"], ["1990-12-31T15:59:59-24:00", "1990-12-31T10:00:00+10:60", "1998-12-31T23:58:60Z", "2027-02-29T10:00:00Z"]);
  format("duration", ["P1W", "P4DT12H30M5S", "PT0.5S", "P1Y", "PT36H"], ["P1Y2W", "P1W2D", "P1WT1H", "P", "P1DT", "PT1D"]);
});

describe("multipleOf", () => {
  it("is exact for decimals, and for very large and small numbers", () => {
    for (const [of, good, bad] of [
      [0.1, [0.3, 0.7, 1, 0, -0.3], [0.35]],
      [0.01, [19.99, 4.35, 1e21], [19.995]],
      [0.25, [8.75], [8.75000000000001]],
      [1, [3, 1e300], [1e-20, 2.5]],
      [1e-8, [0.00000012], [1.5e-9]],
    ] as [number, number[], number[]][]) {
      for (const n of good) expect(fits({ multipleOf: of }, n), `${n} of ${of}`).toBe(true);
      for (const n of bad) expect(fits({ multipleOf: of }, n), `${n} of ${of}`).toBe(false);
    }
  });
});

describe("true and false as schemas", () => {
  it("allow anything, and nothing", () => {
    const schema = { type: "object", properties: { any: true, gone: false } };
    expect(fits(schema, { any: [1, "x"] })).toBe(true);
    expect(schemaErrors(schema, { gone: 1 })).toEqual(["$.gone is 1, where the schema allows nothing"]);
    expect(fits({ prefixItems: [true, { type: "string" }, false] }, [1, "a"])).toBe(true);
    expect(fits({ prefixItems: [true, { type: "string" }, false] }, [1, "a", 2])).toBe(false);
    expect(fits({ anyOf: [false, { type: "string" }] }, "a")).toBe(true);
    expect(fits({ not: true }, 1)).toBe(false);
    expect(fits({ $ref: "#/$defs/any", $defs: { any: true } }, 1)).toBe(true);
    expect(fits({ if: { type: "string" }, then: false }, "a")).toBe(false);
  });
});

describe("a key that brings rules with it", () => {
  const rule = { required: ["address"], properties: { address: { type: "string" } } };
  it("is read from dependentSchemas, and from draft 7's dependencies", () => {
    for (const schema of [{ dependentSchemas: { card: rule } }, { dependencies: { card: rule } }]) {
      expect(fits(schema, { name: "a" })).toBe(true);
      expect(fits(schema, { card: 1, address: "x" })).toBe(true);
      expect(schemaErrors(schema, { card: 1 })).toEqual(['$ is missing "address"']);
      expect(fits(schema, { card: 1, address: 2 })).toBe(false);
    }
    expect(schemaErrors({ dependencies: { card: ["address"] } }, { card: 1 })).toEqual(['$ has "card", so it needs "address" too']);
    expect(() => validateSchema({ dependentSchemas: { card: { requird: [] } } })).toThrow('dependentSchemas.card uses "requird"');
  });
});
