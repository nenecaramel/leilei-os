import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { contentAuthorEnum } from "./shared.js";
import { users } from "./users.js";

/**
 * What the reader marked on the phone. The phone owns these rows: each sync
 * replaces them, and what it no longer has is marked removed.
 */
export const bookHighlights = pgTable(
  "book_highlights",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict", onUpdate: "cascade" }),
    id: uuid("id").notNull(),
    bookId: uuid("book_id").notNull(),
    bookTitle: text("book_title").notNull(),
    bookAuthor: text("book_author").notNull(),
    content: text("content").notNull(),
    /** Chapter and page, worded by the phone. */
    place: text("place"),
    color: varchar("color", { length: 16 }).notNull(),
    highlightedAt: timestamp("highlighted_at", { withTimezone: true }).notNull(),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ name: "book_highlights_pk", columns: [table.userId, table.id] }),
    index("book_highlights_user_highlighted_idx").on(table.userId, table.highlightedAt.desc(), table.id),
    check("book_highlights_content_not_blank", sql`char_length(btrim(${table.content})) > 0`),
  ],
);

/** The phone owns a note as well, once it has received it. */
export const bookHighlightNotes = pgTable(
  "book_highlight_notes",
  {
    userId: uuid("user_id").notNull(),
    id: uuid("id").notNull(),
    highlightId: uuid("highlight_id").notNull(),
    author: contentAuthorEnum("author").notNull(),
    content: text("content").notNull(),
    notedAt: timestamp("noted_at", { withTimezone: true }).notNull(),
    /** Null while a note written here has not reached the phone. */
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ name: "book_highlight_notes_pk", columns: [table.userId, table.id] }),
    foreignKey({
      name: "book_highlight_notes_highlight_fk",
      columns: [table.userId, table.highlightId],
      foreignColumns: [bookHighlights.userId, bookHighlights.id],
    }).onDelete("cascade").onUpdate("cascade"),
    index("book_highlight_notes_highlight_idx").on(table.userId, table.highlightId, table.notedAt),
    check("book_highlight_notes_content_not_blank", sql`char_length(btrim(${table.content})) > 0`),
  ],
);
