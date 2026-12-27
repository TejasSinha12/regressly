import { z } from "zod";

// A comment with replies: zod 4 writes a schema that holds itself with a getter.
export const Comment = z.object({
  text: z.string().max(200).describe("What it says"),
  get replies() {
    return z.array(Comment);
  },
});

// z.lazy(), the way zod 3 code does it
export const Folder = z.object({
  name: z.string(),
  parent: z.lazy(() => Folder.nullable()),
  size: z.number().int().default(0),
});

// one inside another schema, used twice
export const Post = z.object({ title: z.string(), top: Comment, all: z.array(Comment).describe("Every comment") });

// two that hold each other
export const Person = z.object({
  name: z.string(),
  get team() {
    return Team.nullable();
  },
});
export const Team = z.object({
  title: z.string(),
  get members() {
    return z.array(Person);
  },
});

// a choice of two, one of them a list of itself
export const Rule = z.object({
  all: z.lazy(() => z.array(z.union([Rule, z.string()]))),
});

// more fields on top
export const Reply = Comment.extend({ to: z.string() });
