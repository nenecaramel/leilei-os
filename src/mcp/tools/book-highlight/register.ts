import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  BOOK_HIGHLIGHT_COLORS,
  BookHighlightError,
  HIGHLIGHT_NOTE_MAX_CODE_POINTS,
  type BookHighlight,
  type BookHighlightService,
} from "../../../domains/book/book-highlight-service.js";
import { ActiveUserAuthorizationError } from "../../../domains/require-active-user.js";
import { isoDateTime, optionalWithDefault } from "../../../shared/zod-formats.js";
import { joinMcpContentLines } from "../content-contract.js";
import { createMcpToolError, mcpErrorRecoveryHint, mcpToolErrorDetailsSchema } from "../error-contract.js";
import { mcpIdempotencyKeySchema } from "../idempotency-contract.js";
import {
  mcpMutationOutcomeFromReplay,
  mcpMutationReceipt,
  mcpMutationReceiptFields,
} from "../mutation-contract.js";
import { decodeMcpPaginationCursor, McpPaginationCursorError, paginateMcpRows } from "../pagination.js";
import { invokeMcpWrite } from "../write-context.js";

const noteSchema = z.object({
  id: z.guid(),
  author: z.enum(["L", "G", "C"]),
  text: z.string(),
  noted_at: isoDateTime(),
}).strict();
const highlightSchema = z.object({
  id: z.guid(),
  book: z.object({ title: z.string(), author: z.string() }).strict(),
  text: z.string(),
  place: z.string().nullable(),
  color: z.string(),
  highlighted_at: isoDateTime(),
  notes: z.array(noteSchema),
}).strict();

const listInputSchema = z.object({
  query: z.string().trim().min(1).max(200).optional()
    .describe("Text to find in book title, book author, highlighted text or notes."),
  color: z.enum(BOOK_HIGHLIGHT_COLORS).optional().describe("Highlight color."),
  limit: optionalWithDefault(z.number().int().min(1).max(50), 20),
  cursor: z.string().min(1).max(2_048).optional()
    .describe("next_cursor from the previous list_book_highlights call with the same filters."),
}).strict();
const listOutputSchema = z.object({
  success: z.boolean(),
  data: z.object({
    highlights: z.array(highlightSchema),
    metadata: z.object({
      returned: z.number().int().nonnegative(),
      has_more: z.boolean(),
      next_cursor: z.string().nullable(),
    }).strict(),
  }).strict().optional(),
  error: mcpToolErrorDetailsSchema.optional(),
}).strict();

const addInputSchema = z.object({
  highlight_id: z.string().trim().pipe(z.guid()).describe("Exact highlight id from list_book_highlights."),
  content: z.string().refine((value) => {
    const length = Array.from(value.normalize("NFC").trim()).length;
    return length > 0 && length <= HIGHLIGHT_NOTE_MAX_CODE_POINTS;
  }, `Note must contain 1 to ${HIGHLIGHT_NOTE_MAX_CODE_POINTS} Unicode code points.`).describe("Complete note text."),
  idempotency_key: mcpIdempotencyKeySchema,
}).strict();
const addOutputSchema = z.object({
  success: z.boolean(),
  data: z.object({
    highlight: highlightSchema,
    ...mcpMutationReceiptFields,
  }).strict().optional(),
  error: mcpToolErrorDetailsSchema.optional(),
}).strict();

export type BookHighlightToolService = Pick<BookHighlightService, "list" | "addNote">;

export type BookHighlightToolDependencies = {
  bookHighlightService: BookHighlightToolService;
  getAuthenticatedUserId: () => string;
};

export function registerBookHighlightTools(server: McpServer, dependencies: BookHighlightToolDependencies): void {
  server.registerTool("list_book_highlights", {
    title: "List book highlights",
    description: "List what 蕾蕾 highlighted while reading, newest first, with the notes on each highlight.",
    inputSchema: listInputSchema,
    outputSchema: listOutputSchema,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ query, color, limit = 20, cursor }) => {
    try {
      const context = { query: query ?? null, color: color ?? null };
      const offset = decodeMcpPaginationCursor(cursor, "list_book_highlights", context);
      const rows = await dependencies.bookHighlightService.list(dependencies.getAuthenticatedUserId(), {
        query, color, limit: limit + 1, offset,
      });
      const page = paginateMcpRows({ rows, pageSize: limit, offset, tool: "list_book_highlights", context });
      return {
        content: [{
          type: "text" as const,
          text: joinMcpContentLines([
            page.items.length ? `Book highlights [returned=${page.items.length}]` : "No book highlights found.",
            ...page.items.flatMap(describe),
            ...(page.metadata.next_cursor ? [`More remain. Continue with cursor=${page.metadata.next_cursor}`] : []),
          ]),
        }],
        structuredContent: { success: true as const, data: { highlights: page.items, metadata: page.metadata } },
      };
    } catch (error) {
      return toSafeError(error);
    }
  });

  server.registerTool("add_highlight_note", {
    title: "Add a note to a book highlight",
    description: "Write a note, signed C, under one of 蕾蕾's book highlights. It appears in her book when her phone syncs; only she can edit or delete it there.",
    inputSchema: addInputSchema,
    outputSchema: addOutputSchema,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async ({ highlight_id, content, idempotency_key }) => invokeMcpWrite({
    toolName: "add_highlight_note",
    getAuthenticatedUserId: dependencies.getAuthenticatedUserId,
    operation: async ({ userId }) => {
      const { note, highlight, replayed } = await dependencies.bookHighlightService.addNote(userId, {
        highlightId: highlight_id, content, idempotencyKey: idempotency_key,
      });
      return {
        content: [{
          type: "text" as const,
          text: joinMcpContentLines([
            `${replayed ? "Existing note returned" : "Note added"} [id=${note.id}].`,
            ...describe(highlight),
          ]),
        }],
        structuredContent: {
          success: true as const,
          data: {
            highlight,
            ...mcpMutationReceipt({
              outcome: mcpMutationOutcomeFromReplay(replayed),
              entity_type: "highlight_note",
              entity_id: note.id,
              revision: null,
              detail_tool: null,
              detail_arguments: null,
            }),
          },
        },
      };
    },
    mapError: toSafeError,
  }));
}

function describe(highlight: BookHighlight): string[] {
  const source = [
    highlight.book.author ? `${highlight.book.title}, ${highlight.book.author}` : highlight.book.title,
    ...(highlight.place ? [highlight.place] : []),
  ].join(" · ");
  return [
    `“${highlight.text}” — ${source} · ${highlight.color} · ${highlight.highlighted_at} [id=${highlight.id}]`,
    ...highlight.notes.map((note) => `  ${note.author} · ${note.noted_at}: ${note.text}`),
  ];
}

function toSafeError(error: unknown) {
  if (error instanceof McpPaginationCursorError) {
    return createMcpToolError("INVALID_CURSOR", "The cursor does not belong to this list of highlights.");
  }
  if (error instanceof BookHighlightAuthenticationError) {
    return createMcpToolError("AUTHENTICATION_REQUIRED", "Authentication is required to access book highlights.");
  }
  if (error instanceof ActiveUserAuthorizationError) {
    return createMcpToolError(error.code, "Book highlights are unavailable for the authenticated user.");
  }
  if (error instanceof BookHighlightError) {
    if (error.code === "IDEMPOTENCY_CONFLICT") {
      const message = "This idempotency key was already used for a different note.";
      return createMcpToolError(error.code, message, message, mcpErrorRecoveryHint({
        retryable: false, reason: "idempotency_conflict",
      }));
    }
    return createMcpToolError(error.code, error.code === "HIGHLIGHT_NOT_FOUND"
      ? "Book highlight was not found."
      : "The note is invalid.");
  }
  console.error("Book highlight tool failed", error instanceof Error ? error.name : "UnknownError");
  return createMcpToolError("INTERNAL_ERROR", "Book highlights are temporarily unavailable.");
}

export class BookHighlightAuthenticationError extends Error {
  constructor() {
    super("Authenticated MCP user context is unavailable.");
    this.name = "BookHighlightAuthenticationError";
  }
}
