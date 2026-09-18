/**
 * Gmail client - DRAFTS ONLY, by construction.
 *
 * Blast radius this file enforces: the single endpoint called is
 * users.drafts.create. There is no send, no delete, no read here, and therefore
 * none exposed as a tool. `npm test` asserts no send-capable tool exists, and
 * `npm run mutate` proves that assertion bites.
 */
import { accessToken } from "./auth.js";

export type DraftInput = { to: string; subject: string; body: string };
export type DraftResult = { draftId: string; messageId?: string };

export interface GmailApi {
  createDraft(input: DraftInput): Promise<DraftResult>;
}

function mimeMessage(input: DraftInput, from: string): string {
  const headers: string[] = [];
  // From is explicit when a mailbox is configured, so the draft is attributed to the
  // account declared in .env rather than to whoever the token happens to belong to.
  if (from) headers.push("From: " + from);
  headers.push(
    "To: " + input.to,
    "Subject: " + input.subject,
    'Content-Type: text/plain; charset="UTF-8"',
  );
  return headers.concat(["", input.body]).join("\r\n");
}

export class GmailClient implements GmailApi {
  /** @param from the configured mailbox (LAB_MAILBOX); becomes the From header. */
  constructor(private readonly from: string = "") {}

  async createDraft(input: DraftInput): Promise<DraftResult> {
    const token = await accessToken();
    const raw = Buffer.from(mimeMessage(input, this.from), "utf8").toString("base64url");
    const response = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/drafts", {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify({ message: { raw } }),
    });
    const text = await response.text();
    if (!response.ok) throw new Error("Gmail refused the draft: HTTP " + response.status);
    const json = JSON.parse(text) as { id?: string; message?: { id?: string } };
    return { draftId: String(json.id ?? "(unknown)"), messageId: json.message?.id };
  }
}