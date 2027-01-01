import type { Attachment } from "./attach.js";
import { formatToolCall, type CheckResult } from "./checks.js";
import type { Completion, Request, ToolCall, ToolResult } from "./providers.js";
import type { Turn } from "./suite.js";

/**
 * The `judge` check: a model grades the answer against a rule written in plain words, for things exact checks
 * can't see ("answers politely", "doesn't invent a refund policy"). It is slower and costs money, so use exact
 * checks where they work and a judge only for the rest.
 */

export const JUDGE_SYSTEM = `You check one answer from an AI assistant against one rule.
Judge only the rule, not the answer's general quality. Be strict: if the rule is not clearly met, it fails.
Reply with PASS or FAIL on the first line, then one short sentence that says why.`;

/** Text put between our tags, with any such tag inside it broken, so an answer can't close its own part and add a rule. */
const inside = (text: string) => text.replace(/<(\/?)(rule|question|answer|earlier_messages|tool_calls|tool_results)>/gi, "<$1 $2>");

/**
 * `history` is the chat before the question, so the judge can grade a reply that depends on earlier turns.
 * `toolCalls` are the tools the assistant asked to call, so a rule like "looks the order up before answering" can
 * be graded. `toolResults` are what the tools already gave back, so it can see whether an answer sticks to them.
 * `attachments` are the images and PDFs the question came with: the judge must see them to say if they were read right.
 * Those of earlier messages come before them, and each message names its own.
 */
export function judgeRequest(rule: string, prompt: string, answer: string, history: Turn[] = [], toolCalls: ToolCall[] = [], toolResults: ToolResult[] = [], attachments: Attachment[] = []): Request {
  const names = (list: Attachment[]) => list.map((a) => inside(a.name)).join(", ");
  const before = history.flatMap((t) => t.attachments ?? []);
  const all = [...before, ...attachments];
  const looked = (list: ToolResult[]) => list.map((t) => inside(`${formatToolCall(t, 2000)} ${t.failed ? "failed with" : "returned"}:\n${t.result}`)).join("\n\n");
  const earlier = history.length
    ? `<earlier_messages>\n${history.map((t) => `${t.role}${t.attachments?.length ? ` (sent ${names(t.attachments)})` : ""}: ${inside(t.content)}${t.toolResults?.length ? `\n\n(assistant called) ${looked(t.toolResults)}` : ""}`).join("\n\n")}\n</earlier_messages>\n\n`
    : "";
  const calls = toolCalls.length ? `\n\n<tool_calls>\n${toolCalls.map((c) => inside(formatToolCall(c, 2000))).join("\n")}\n</tool_calls>` : "";
  const results = toolResults.length ? `<tool_results>\n${looked(toolResults)}\n</tool_results>\n\n` : "";
  const sent = before.length ? `You see the ${before.length === 1 ? "file" : `${before.length} files`} of the earlier messages too${attachments.length ? ", first" : ""}: ${names(before)}.\n\n` : "";
  const files = attachments.length ? `The question came with ${attachments.length === 1 ? "this file" : `these ${attachments.length} files`}, which you see too: ${names(attachments)}.\n\n` : "";
  return {
    system: JUDGE_SYSTEM,
    ...(all.length ? { attachments: all } : {}),
    prompt: `<rule>\n${rule}\n</rule>\n\n${earlier}${sent}${files}<question>\n${inside(prompt)}\n</question>\n\n${results}<answer>\n${inside(answer)}\n</answer>${calls}\n\nDoes the answer follow the rule? PASS or FAIL, then why.`,
    temperature: 0,
    // room for thinking models to reason before the verdict
    maxTokens: 8000,
    effort: "low",
  };
}

const SIGN = String.raw`[\s*#_>\`]*`;
const VERDICT = String.raw`(PASS|FAIL)(?:ED)?\b`;
/** "**Verdict:** PASS", "Result: FAIL", "PASS/FAIL: FAIL" */
const BEFORE = String.raw`${SIGN}(?:[✅❌✔✖✗✘]\uFE0F?${SIGN})?(?:(?:(?:final|overall)\s+)?(?:verdict|answer|result|grade|pass(?:\/|\s+or\s+)fail)${SIGN}[:?]${SIGN})?(?:[✅❌✔✖✗✘]\uFE0F?${SIGN})?`;
const FIRST = new RegExp(String.raw`^${BEFORE}${VERDICT}(?!\/|\s+or\s+fail)[*_]*[\s.:\-–—]*`, "i");
const LAST = new RegExp(String.raw`^${BEFORE}${VERDICT}[\s*_\`.]*$`, "i");
/** A verdict and its label take no more than this, and looking no further keeps a long reply fast to read. */
const ROOM = 120;

/**
 * Read the verdict: PASS or FAIL at the start of the reply (markdown bold and "Verdict:" are fine). Smaller models
 * often think out loud first, so a last line with only the verdict counts too.
 */
export function parseVerdict(text: string): { pass: boolean; why: string } | undefined {
  const reply = text.trim();
  const tidy = (why: string) => why.replace(/\s+/g, " ").trim();
  const first = FIRST.exec(reply.slice(0, ROOM));
  if (first) return { pass: first[1].toUpperCase() === "PASS", why: tidy(reply.slice(first[0].length)) };
  const end = reply.lastIndexOf("\n");
  const last = end >= 0 && reply.length - end <= ROOM ? LAST.exec(reply.slice(end + 1)) : undefined;
  return last ? { pass: last[1].toUpperCase() === "PASS", why: tidy(reply.slice(0, end)) } : undefined;
}

/** Turn the judge model's reply into a check result. */
export function judgeResult(name: string, reply: Completion): CheckResult {
  if (reply.refused) return { check: name, pass: false, reason: "the judge model refused to grade" };
  const verdict = parseVerdict(reply.text);
  if (!verdict) {
    const start = reply.text.replace(/\s+/g, " ").trim().slice(0, 60);
    return { check: name, pass: false, reason: `the judge gave no PASS or FAIL (it said "${start}")` };
  }
  if (verdict.pass) return { check: name, pass: true };
  return { check: name, pass: false, reason: `judge: ${verdict.why || "the rule is not met"}` };
}
