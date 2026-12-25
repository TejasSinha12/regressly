// Answers described with zod. scripts/answer-schemas.mjs saves what the real OpenAI and Anthropic SDKs send for them in
// zod.json; test/answer.test.ts checks regressly reads the same from the code.
import { z } from "zod";

export const Ticket = z.object({
  category: z.enum(["billing", "bug", "other"]),
  priority: z.number().int().min(1).max(5).describe("5 is most urgent"),
  summary: z.string().max(120),
  order: z.string().nullable(),
  tags: z.array(z.string()).max(5),
  language: z.string().default("en"),
});

export const Report = z.object({
  title: z.string().min(3),
  sections: z.array(z.object({ heading: z.string(), score: z.number().min(0).max(1) })).min(1),
  author: z.object({ name: z.string(), email: z.string().email() }).describe("Who wrote it"),
  done: z.boolean(),
});
