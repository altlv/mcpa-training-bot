/**
 * gmail-draft - one tool, one endpoint, deliberately narrow.
 *
 * TOOL MAP: create_draft  (the only capability this server has: no send, no read, no delete)
 */
import { McpServer, acceptedContent, createRequestStateCodec, inputRequired } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { GmailApi } from "./gmail.js";

/**
 * Draft templates, exposed BOTH as resources (read-only data) and as prompts
 * (templates that expand into messages), and usable by create_draft_from_template.
 *
 * Shape adapted from the example emails in ShawhinT/YouTube-Blog ->
 * agents/4-mcp/email-examples (3-way-intro.md, call-follow-up.md). The wording here is
 * our own; the structure (three-way intro, bulleted call follow-up) is the borrowed idea.
 * Placeholders in {braces} are substituted by the tool.
 */
const TEMPLATES: Record<string, { title: string; subject: string; placeholders: string[]; body: string }> = {
  "3-way-intro": {
    title: "Three-way introduction",
    subject: "Introducing {recipient_name} and {user_name}",
    placeholders: ["user_name", "recipient_name"],
    body: [
      "Hi both,",
      "",
      "I wanted to connect you because I think there is something useful here for each of you.",
      "",
      "{recipient_name} - meet {user_name}, who works in the area we discussed.",
      "{user_name} - meet {recipient_name}, who is looking at exactly that problem right now.",
      "",
      "I will leave you to it, and I am happy to join a first call if that helps.",
      "",
      "Cheers,",
      "{user_name}",
    ].join("\n"),
  },
  "call-follow-up": {
    title: "Call follow-up",
    subject: "Follow-up from our call",
    placeholders: ["user_name", "recipient_name"],
    body: [
      "Hi {recipient_name},",
      "",
      "Thanks for the conversation - I enjoyed it.",
      "",
      "The points I took away:",
      "- ",
      "- ",
      "- ",
      "",
      "Shout if any of that needs correcting, or if there is anything else I can help with.",
      "",
      "Cheers,",
      "{user_name}",
    ].join("\n"),
  },
};

type ComposeState = { stage: number; to: string; template?: string };

/**
 * requestState travels through the client, so it is attacker-controlled on re-entry: the spec
 * says a server MUST integrity-protect it when it influences behaviour. LAB KEY ONLY.
 */
const stateCodec = createRequestStateCodec<ComposeState>({
  key: "gmail-lab-only-hmac-key-change-me-0123456789abcdef",
  ttlSeconds: 300,
});

const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function fillTemplate(text: string, values: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/g, (whole, key: string) => values[key] ?? whole);
}

export type Deps = { gmail: GmailApi; account?: string };

export function createGmailServer(deps: Deps): McpServer {
  const server = new McpServer(
    { name: "gmail-draft", version: "1.0.0" },
    { requestState: { verify: stateCodec.verify } },
  );

  server.registerTool(
    "create_draft",
    {
      title: "Create a Gmail draft",
      // Writes, but only ever a draft - and nothing can be sent or deleted by this server.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      description:
        "Create a draft email in the lab's throwaway mailbox. This server cannot send, read or delete mail.",
      inputSchema: z.object({
        to: z
          .string()
          .regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/, "must look like an email address")
          .describe("Recipient address"),
        subject: z.string().min(1).describe("Subject line"),
        body: z.string().describe("Plain-text body"),
      }),
    },
    async ({ to, subject, body }) => {
      const draft = await deps.gmail.createDraft({ to, subject, body });
      return {
        content: [
          { type: "text" as const, text: "Draft created (id " + draft.draftId + "). Nothing was sent." },
        ],
      };
    },
  );

  // ------------------------------------------------------------ resources
  // The templates as DATA: readable by any client, no Gmail call, no side effect.

  // Which mailbox this lab acts as - config, not a Gmail API read.
  server.registerResource(
    "account",
    "gmail://account",
    {
      title: "Mailbox this lab acts as",
      description: "The account configured in .env (LAB_MAILBOX): consent is requested for it and drafts carry it as From.",
      mimeType: "text/markdown",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/markdown",
          text: deps.account
            ? "# Account\n\nThis lab acts as **" + deps.account + "** (LAB_MAILBOX). Consent is requested with login_hint set to that address, and every draft carries it as the From header.\n\nIt cannot send, read or delete mail."
            : "# Account\n\nLAB_MAILBOX is not set in .env, so drafts carry no From header and consent cannot pre-select an account.\n",
        },
      ],
    }),
  );
  server.registerResource(
    "draft-templates-index",
    "gmail://templates",
    {
      title: "Draft templates",
      description: "The templates this server can use, with their placeholders.",
      mimeType: "text/markdown",
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: "text/markdown",
          text:
            "# Draft templates\n\n" +
            Object.entries(TEMPLATES)
              .map(
                ([name, template]) =>
                  "- `" + name + "` - " + template.title + " (placeholders: " + template.placeholders.join(", ") + ")",
              )
              .join("\n") +
            "\n\nRead one with resources/read, or use it with the create_draft_from_template tool.\n",
        },
      ],
    }),
  );

  for (const [name, template] of Object.entries(TEMPLATES)) {
    server.registerResource(
      "draft-template-" + name,
      "gmail://templates/" + name,
      {
        title: template.title,
        description: "Subject: " + template.subject + " | placeholders: " + template.placeholders.join(", "),
        mimeType: "text/markdown",
      },
      async (uri) => ({
        contents: [{ uri: uri.href, mimeType: "text/markdown", text: template.body }],
      }),
    );
  }

  // ------------------------------------------------------------- prompts
  // User-invoked templates: they expand into messages for the model.

  server.registerPrompt(
    "intro_email",
    {
      title: "Write a three-way introduction email",
      description: "Drafts an email introducing two people to each other.",
      argsSchema: z.object({
        recipient_name: z.string().describe("The person being introduced"),
        user_name: z.string().describe("How the sender signs off"),
        context: z.string().describe("Why they should meet"),
      }),
    },
    ({ recipient_name, user_name, context }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: `Write a short three-way introduction email.\n\nRecipient: ${recipient_name}\nI sign off as: ${user_name}\nWhy they should meet: ${context}\n\nFollow the shape of the gmail://templates/3-way-intro resource: greet both, one line of reason, one line introducing each person to the other, then sign off. Keep it under 150 words. Return the subject line first, then the body.`,
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    "follow_up_email",
    {
      title: "Write a call follow-up email",
      description: "Drafts a follow-up email that lists the points from a call.",
      argsSchema: z.object({
        recipient_name: z.string().describe("Who the call was with"),
        user_name: z.string().describe("How the sender signs off"),
        points: z.string().describe("The points to list, separated by semicolons"),
      }),
    },
    ({ recipient_name, user_name, points }) => ({
      messages: [
        {
          role: "user" as const,
          content: {
            type: "text" as const,
            text: `Write a call follow-up email.\n\nTo: ${recipient_name}\nI sign off as: ${user_name}\nPoints to include: ${points}\n\nFollow the shape of the gmail://templates/call-follow-up resource: thank them, list the points as bullets, offer to correct anything, sign off. Return the subject line first, then the body.`,
          },
        },
      ],
    }),
  );

  // ------------------------------------------------------- tools (drafts only)

  server.registerTool(
    "create_draft_from_template",
    {
      title: "Create a draft from a template",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      description:
        "Create a draft from one of this server's templates (gmail://templates lists them). This server cannot send, read or delete mail.",
      inputSchema: z.object({
        to: z.string().regex(EMAIL_PATTERN, "must look like an email address").describe("Recipient address"),
        template: z.enum(["3-way-intro", "call-follow-up"]).describe("Template name from gmail://templates"),
        user_name: z.string().min(1).describe("Name used to sign the draft"),
        recipient_name: z.string().min(1).describe("Name used inside the draft"),
        subject: z.string().optional().describe("Override the template's subject line"),
      }),
    },
    async ({ to, template, user_name, recipient_name, subject }) => {
      const chosen = TEMPLATES[template];
      const values = { user_name, recipient_name };
      const finalSubject = subject ?? fillTemplate(chosen.subject, values);
      const draft = await deps.gmail.createDraft({
        to,
        subject: finalSubject,
        body: fillTemplate(chosen.body, values),
      });
      return {
        content: [
          {
            type: "text" as const,
            // The subject is echoed back so a caller (and a test) can see that the
            // template's placeholders were actually substituted.
            text: `Draft created from template "${template}" (id ${draft.draftId}), subject "${finalSubject}". Nothing was sent.`,
          },
        ],
      };
    },
  );

  // --------------------------------------------- MRTR: choose a template, then fill it
  //
  // Two rounds, because the second question DEPENDS on the first answer: the placeholder
  // schema is built from the template the user picked. The choice travels in a sealed
  // requestState, never in a server-side session.
  //
  // Over HTTP (how this lab is deployed) each round is a resultType:"input_required".
  // Over the legacy stdio harness the SDK turns the same code into an elicitation/create
  // REQUEST from server to client - the era difference, on one tool.

  server.registerTool(
    "compose_from_template",
    {
      title: "Compose a draft, asking which template",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      description:
        "Ask which template to use, then ask for that template's placeholders, then create the draft. Still drafts only: no send, read or delete.",
      inputSchema: z.object({
        to: z.string().regex(EMAIL_PATTERN, "must look like an email address").describe("Recipient address"),
      }),
      outputSchema: z.object({
        draftId: z.string().describe("Gmail draft id"),
        template: z.string().describe("Template the draft was built from"),
        subject: z.string().describe("Subject line after substitution"),
      }),
    },
    async ({ to }, ctx) => {
      const state = await ctx.mcpReq.requestState<ComposeState>();
      const recipient = state?.to ?? to;

      // Round 1: which template?
      if (!state || state.stage === 1) {
        const chosen = acceptedContent<{ template: string }>(ctx.mcpReq.inputResponses, "template");
        if (!chosen) {
          return inputRequired({
            inputRequests: {
              template: inputRequired.elicit({
                message: `Which template should the draft to ${recipient} use?`,
                requestedSchema: {
                  type: "object",
                  properties: {
                    template: {
                      type: "string",
                      enum: Object.keys(TEMPLATES),
                      title: "Template",
                      description: Object.entries(TEMPLATES).map(([name, t]) => `${name}: ${t.title}`).join(" | "),
                    },
                  },
                  required: ["template"],
                },
              }),
            },
            requestState: await stateCodec.mint({ stage: 1, to: recipient }),
          });
        }

        const template = TEMPLATES[chosen.template];
        if (!template) {
          return { content: [{ type: "text" as const, text: `Unknown template "${chosen.template}".` }], isError: true };
        }

        // Round 2: the questions the CHOSEN template needs.
        return inputRequired({
          inputRequests: {
            values: inputRequired.elicit({
              message: `Fill in the \"${template.title}\" template for ${recipient}`,
              requestedSchema: {
                type: "object",
                properties: Object.fromEntries(
                  template.placeholders.map((name) => [name, { type: "string", title: name.replace(/_/g, " ") }]),
                ),
                required: template.placeholders,
              },
            }),
          },
          requestState: await stateCodec.mint({ stage: 2, to: recipient, template: chosen.template }),
        });
      }

      // Round 3: both answers in hand - write the draft.
      const template = state.template ? TEMPLATES[state.template] : undefined;
      if (!template || !state.template) {
        return { content: [{ type: "text" as const, text: "Verified state carried no template - start the call again." }], isError: true };
      }
      const values = acceptedContent<Record<string, string>>(ctx.mcpReq.inputResponses, "values");
      if (!values) {
        return { content: [{ type: "text" as const, text: "No values supplied - nothing was drafted." }], isError: true };
      }
      const missing = template.placeholders.filter((name) => !values[name]);
      if (missing.length > 0) {
        return { content: [{ type: "text" as const, text: `Missing ${missing.join(", ")} - nothing was drafted.` }], isError: true };
      }

      const subject = fillTemplate(template.subject, values);
      const draft = await deps.gmail.createDraft({ to: recipient, subject, body: fillTemplate(template.body, values) });
      const result = { draftId: draft.draftId, template: state.template, subject };
      return {
        content: [{ type: "text" as const, text: `Draft created from template "${state.template}" (id ${draft.draftId}), subject "${subject}". Nothing was sent.` }],
        structuredContent: result,
      };
    },
  );

  return server;
}