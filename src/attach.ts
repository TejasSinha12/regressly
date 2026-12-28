import { createHash } from "node:crypto";

/** An image or a PDF sent with the prompt, for apps that read receipts, screenshots or contracts. */
export interface Attachment {
  /** Its name without the folder. OpenAI passes a PDF's name on to the model. */
  name: string;
  type: "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "application/pdf";
  /** The file's bytes as base64, which is how both APIs take them. */
  data: string;
}

/** What a file is by its first bytes. The ending can be wrong (a JPEG saved as .png), and the APIs refuse such a file. */
export function mediaType(data: string): Attachment["type"] | undefined {
  const start = Buffer.from(data.slice(0, 24), "base64").toString("latin1");
  if (start.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (start.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (/^GIF8[79]a/.test(start)) return "image/gif";
  if (/^RIFF[\s\S]{4}WEBP/.test(start)) return "image/webp";
  if (start.startsWith("%PDF-")) return "application/pdf";
  return undefined;
}

export const bytesOf = (a: Attachment) => Buffer.byteLength(a.data, "base64");

/** What tells one file from another in the key of a saved answer: a new photo under the old name is a new question. */
export const fingerprint = (a: Attachment) => ({ name: a.name, type: a.type, sha256: createHash("sha256").update(a.data).digest("hex") });
