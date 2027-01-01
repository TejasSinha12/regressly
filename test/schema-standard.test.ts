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
});
