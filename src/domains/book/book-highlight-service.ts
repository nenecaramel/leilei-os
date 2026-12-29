import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, exists, ilike, inArray, isNotNull, isNull, notInArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { createDatabase } from "../../database/client.js";
import { bookHighlightNotes, bookHighlights } from "../../database/schema.js";
import {
  hashMcpWriteRequest,
  lockAndReadMcpIdempotency,
  normalizeMcpIdempotencyKey,
  recordMcpIdempotency,
} from "../mcp-write/mcp-write-idempotency.js";
import { requireActiveUserInTransaction } from "../require-active-user-transaction.js";

export const BOOK_HIGHLIGHT_COLORS = ["yellow", "green", "blue", "pink"] as const;
export const HIGHLIGHT_NOTE_MAX_CODE_POINTS = 10_000;

const idSchema = z.guid().transform((value) => value.toLowerCase());
const dateSchema = z.iso.datetime({ offset: true });
const textSchema = z.string().max(100_000).refine((value) => value.trim().length > 0);

/** Every highlight on the phone, with its notes. */
export const bookHighlightSyncRequestSchema = z.object({
  highlights: z.array(z.object({
    id: idSchema,
    book: z.object({ id: idSchema, title: z.string().max(2_000), author: z.string().max(2_000) }),
    text: textSchema,
    place: z.string().max(2_000).nullish(),
    color: z.enum(BOOK_HIGHLIGHT_COLORS),
    highlighted_at: dateSchema,
    notes: z.array(z.object({
      id: idSchema,
      author: z.enum(["L", "C"]),
      text: textSchema,
      noted_at: dateSchema,
    })).max(1_000),
  })).max(20_000),
  /** Notes from here that arrived, including any deleted again since. */
  received: z.array(idSchema).max(20_000),
});

export type BookHighlightSyncRequest = z.output<typeof bookHighlightSyncRequestSchema>;

export type BookHighlightNote = {
  id: string;
  author: "L" | "G" | "C";
  text: string;
  noted_at: string;
};

export type BookHighlight = {
  id: string;
  book: { title: string; author: string };
  text: string;
  place: string | null;
  color: string;
  highlighted_at: string;
  notes: BookHighlightNote[];
};

export type BookHighlightSyncResult = { notes: Array<BookHighlightNote & { highlight_id: string }> };
export type AddHighlightNoteResult = { note: BookHighlightNote; highlight: BookHighlight; replayed: boolean };

export class BookHighlightError extends Error {
  constructor(readonly code: "HIGHLIGHT_NOT_FOUND" | "IDEMPOTENCY_CONFLICT" | "INVALID_NOTE") {
    super(code);
    this.name = "BookHighlightError";
  }
}

type Database = ReturnType<typeof createDatabase>["db"];
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
type HighlightRow = typeof bookHighlights.$inferSelect;
type NoteRow = typeof bookHighlightNotes.$inferSelect;

/** Below Postgres' limit of parameters in one statement. */
const INSERT_BATCH = 1_000;

export class BookHighlightService {
  constructor(private readonly db: Database) {}

  /**
   * Makes the stored highlights match the phone's and returns the notes it
   * has yet to receive. A note counts as received once the phone sends it back
   * or names it; from then on, missing from the phone means deleted there.
   */
  async sync(owner: string, { highlights, received }: BookHighlightSyncRequest): Promise<BookHighlightSyncResult> {
    return this.db.transaction(async (transaction) => {
      const userId = await requireActiveUserInTransaction(transaction, owner);
      await transaction.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`book-highlights:${userId}`}, 0))`);
      const now = new Date();

      for (const batch of batches(highlights)) {
        await transaction.insert(bookHighlights).values(batch.map((highlight) => ({
          userId,
          id: highlight.id,
          bookId: highlight.book.id,
          bookTitle: highlight.book.title,
          bookAuthor: highlight.book.author,
          content: highlight.text,
          place: highlight.place ?? null,
          color: highlight.color,
          highlightedAt: new Date(highlight.highlighted_at),
          updatedAt: now,
        }))).onConflictDoUpdate({
          target: [bookHighlights.userId, bookHighlights.id],
          set: {
            bookId: sql`excluded.book_id`,
            bookTitle: sql`excluded.book_title`,
            bookAuthor: sql`excluded.book_author`,
            content: sql`excluded.content`,
            place: sql`excluded.place`,
            color: sql`excluded.color`,
            highlightedAt: sql`excluded.highlighted_at`,
            removedAt: null,
            updatedAt: now,
          },
        });
      }
      const notes = highlights.flatMap((highlight) =>
        highlight.notes.map((note) => ({ ...note, highlightId: highlight.id })));
      for (const batch of batches(notes)) {
        await transaction.insert(bookHighlightNotes).values(batch.map((note) => ({
          userId,
          id: note.id,
          highlightId: note.highlightId,
          author: note.author,
          content: note.text,
          notedAt: new Date(note.noted_at),
          deliveredAt: now,
          updatedAt: now,
        }))).onConflictDoUpdate({
          target: [bookHighlightNotes.userId, bookHighlightNotes.id],
          set: {
            highlightId: sql`excluded.highlight_id`,
            author: sql`excluded.author`,
            content: sql`excluded.content`,
            notedAt: sql`excluded.noted_at`,
            deliveredAt: sql`coalesce(${bookHighlightNotes.deliveredAt}, excluded.delivered_at)`,
            removedAt: null,
            updatedAt: now,
          },
        });
      }
      if (received.length > 0) {
        await transaction.update(bookHighlightNotes).set({ deliveredAt: now }).where(and(
          eq(bookHighlightNotes.userId, userId),
          inArray(bookHighlightNotes.id, received),
          isNull(bookHighlightNotes.deliveredAt),
        ));
      }

      await transaction.update(bookHighlights).set({ removedAt: now, updatedAt: now }).where(and(
        eq(bookHighlights.userId, userId),
        isNull(bookHighlights.removedAt),
        notInArray(bookHighlights.id, highlights.map((highlight) => highlight.id)),
      ));
      await transaction.update(bookHighlightNotes).set({ removedAt: now, updatedAt: now }).where(and(
        eq(bookHighlightNotes.userId, userId),
        isNull(bookHighlightNotes.removedAt),
        isNotNull(bookHighlightNotes.deliveredAt),
        notInArray(bookHighlightNotes.id, notes.map((note) => note.id)),
      ));

      const waiting = await transaction
        .select({ note: bookHighlightNotes })
        .from(bookHighlightNotes)
        .innerJoin(bookHighlights, and(
          eq(bookHighlights.userId, bookHighlightNotes.userId),
          eq(bookHighlights.id, bookHighlightNotes.highlightId),
        ))
        .where(and(
          eq(bookHighlightNotes.userId, userId),
          isNull(bookHighlightNotes.deliveredAt),
          isNull(bookHighlightNotes.removedAt),
          isNull(bookHighlights.removedAt),
        ))
        .orderBy(asc(bookHighlightNotes.notedAt), asc(bookHighlightNotes.id));
      return { notes: waiting.map(({ note }) => ({ ...toNote(note), highlight_id: note.highlightId })) };
    });
  }

  /** Latest first. The query matches the book, the text and the notes. */
  async list(owner: string, input: {
    query?: string;
    color?: string;
    limit: number;
    offset: number;
  }): Promise<BookHighlight[]> {
    return this.db.transaction(async (transaction) => {
      const userId = await requireActiveUserInTransaction(transaction, owner);
      const query = input.query?.normalize("NFC").trim();
      const pattern = query ? `%${query.replace(/[\\%_]/g, "\\$&")}%` : undefined;
      const rows = await transaction
        .select()
        .from(bookHighlights)
        .where(and(
          eq(bookHighlights.userId, userId),
          isNull(bookHighlights.removedAt),
          input.color ? eq(bookHighlights.color, input.color) : undefined,
          pattern ? or(
            ilike(bookHighlights.bookTitle, pattern),
            ilike(bookHighlights.bookAuthor, pattern),
            ilike(bookHighlights.content, pattern),
            exists(transaction.select({ id: bookHighlightNotes.id }).from(bookHighlightNotes).where(and(
              eq(bookHighlightNotes.userId, bookHighlights.userId),
              eq(bookHighlightNotes.highlightId, bookHighlights.id),
              isNull(bookHighlightNotes.removedAt),
              ilike(bookHighlightNotes.content, pattern),
            ))),
          ) : undefined,
        ))
        .orderBy(desc(bookHighlights.highlightedAt), asc(bookHighlights.id))
        .limit(input.limit)
        .offset(input.offset);
      return withNotes(transaction, userId, rows);
    });
  }

  /** Signed C. The phone takes it over on its next sync. */
  async addNote(owner: string, input: {
    highlightId: string;
    content: string;
    idempotencyKey: string;
  }): Promise<AddHighlightNoteResult> {
    const content = input.content.normalize("NFC").trim();
    if (!content || Array.from(content).length > HIGHLIGHT_NOTE_MAX_CODE_POINTS) {
      throw new BookHighlightError("INVALID_NOTE");
    }
    const highlightId = input.highlightId.toLowerCase();
    const idempotencyKey = normalizeMcpIdempotencyKey(input.idempotencyKey);
    const requestHash = hashMcpWriteRequest({ highlight_id: highlightId, content });

    return this.db.transaction(async (transaction) => {
      const userId = await requireActiveUserInTransaction(transaction, owner);
      const known = await lockAndReadMcpIdempotency(transaction, {
        userId, toolName: "add_highlight_note", idempotencyKey,
      });
      if (known && known.requestHash !== requestHash) throw new BookHighlightError("IDEMPOTENCY_CONFLICT");

      const [highlight] = await transaction.select().from(bookHighlights).where(and(
        eq(bookHighlights.userId, userId),
        eq(bookHighlights.id, highlightId),
        isNull(bookHighlights.removedAt),
      )).for("update").limit(1);
      if (!highlight) throw new BookHighlightError("HIGHLIGHT_NOT_FOUND");

      const [note] = known
        ? await transaction.select().from(bookHighlightNotes).where(and(
            eq(bookHighlightNotes.userId, userId),
            eq(bookHighlightNotes.id, known.resourceId),
          ))
        : await transaction.insert(bookHighlightNotes).values({
            userId, id: randomUUID(), highlightId, author: "C", content, notedAt: new Date(),
          }).returning();
      if (!note) throw new Error("Highlight note is missing.");
      if (!known) {
        await recordMcpIdempotency(transaction, {
          userId,
          toolName: "add_highlight_note",
          idempotencyKey,
          requestHash,
          resourceType: "highlight_note",
          resourceId: note.id,
        });
      }
      const [updated] = await withNotes(transaction, userId, [highlight]);
      return { note: toNote(note), highlight: updated!, replayed: Boolean(known) };
    });
  }
}

async function withNotes(transaction: Transaction, userId: string, rows: HighlightRow[]): Promise<BookHighlight[]> {
  if (rows.length === 0) return [];
  const notes = await transaction.select().from(bookHighlightNotes).where(and(
    eq(bookHighlightNotes.userId, userId),
    inArray(bookHighlightNotes.highlightId, rows.map((row) => row.id)),
    isNull(bookHighlightNotes.removedAt),
  )).orderBy(asc(bookHighlightNotes.notedAt), asc(bookHighlightNotes.id));
  return rows.map((row) => ({
    id: row.id,
    book: { title: row.bookTitle, author: row.bookAuthor },
    text: row.content,
    place: row.place,
    color: row.color,
    highlighted_at: row.highlightedAt.toISOString(),
    notes: notes.filter((note) => note.highlightId === row.id).map(toNote),
  }));
}

function toNote(row: NoteRow): BookHighlightNote {
  return { id: row.id, author: row.author, text: row.content, noted_at: row.notedAt.toISOString() };
}

function* batches<T>(items: T[]): Generator<T[]> {
  for (let start = 0; start < items.length; start += INSERT_BATCH) {
    yield items.slice(start, start + INSERT_BATCH);
  }
}
