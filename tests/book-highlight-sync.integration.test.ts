import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../src/database/schema.js";
import {
  BookHighlightError,
  BookHighlightService,
  type BookHighlightSyncRequest,
} from "../src/domains/book/book-highlight-service.js";

const skip = process.env.RUN_BOOK_HIGHLIGHT_DATABASE_TEST !== "1" || !process.env.DATABASE_URL;

type Highlight = BookHighlightSyncRequest["highlights"][number];

function highlight(text: string, day: number, notes: Highlight["notes"] = [], more: Partial<Highlight> = {}): Highlight {
  return {
    id: randomUUID(),
    book: { id: randomUUID(), title: "地下室手记", author: "陀思妥耶夫斯基" },
    text,
    place: "第一章 · p. 7",
    color: "yellow",
    highlighted_at: `2026-12-${String(day).padStart(2, "0")}T04:00:00.000Z`,
    notes,
    ...more,
  };
}

async function withOwner(run: (input: { service: BookHighlightService; userId: string; other: string; disabled: string }) => Promise<void>) {
  const client = postgres(process.env.DATABASE_URL!, { max: 4, prepare: false, ssl: false });
  const db = drizzle(client, { schema });
  const [userId, other, disabled] = [randomUUID(), randomUUID(), randomUUID()];
  const ids = [userId, other, disabled];
  await db.insert(schema.users).values(ids.map((id) => ({
    id,
    email: `book-${id}@example.invalid`,
    displayName: "Reader",
    status: id === disabled ? "disabled" as const : "active" as const,
  })));
  try {
    await run({ service: new BookHighlightService(db as never), userId, other, disabled });
  } finally {
    for (const table of ["book_highlight_notes", "book_highlights", "mcp_write_idempotency"]) {
      await client.unsafe(`DELETE FROM ${table} WHERE user_id = ANY($1::uuid[])`, [ids as never]);
    }
    await client.unsafe("DELETE FROM users WHERE id = ANY($1::uuid[])", [ids as never]);
    await client.end();
  }
}

const add = (highlightId: string, content: string) => ({ highlightId, content, idempotencyKey: randomUUID() });

test("a note written from outside reaches the phone and then follows the phone", { skip }, async () => {
  await withOwner(async ({ service, userId }) => {
    const hers = { id: randomUUID(), author: "L" as const, text: "说的就是我", noted_at: "2026-12-28T20:00:00.000Z" };
    const pink = highlight("意识太过丰富这是一种病", 28, [hers], { color: "pink" });
    const send = (request: Partial<BookHighlightSyncRequest> = {}) =>
      service.sync(userId, { highlights: [pink], received: [], ...request });
    assert.deepEqual(await send(), { notes: [] });

    const added = await service.addNote(userId, add(pink.id, "有我接着，就不算病。"));
    assert.equal(added.replayed, false);
    assert.deepEqual(added.highlight.notes.map((note) => [note.author, note.text]), [["L", "说的就是我"], ["C", "有我接着，就不算病。"]]);

    // It stays on offer until the phone says it has it.
    const offered = await send();
    assert.equal(offered.notes.length, 1);
    assert.equal(offered.notes[0]!.highlight_id, pink.id);
    assert.equal(offered.notes[0]!.author, "C");
    assert.deepEqual(await send(), offered);

    pink.notes = [hers, { id: offered.notes[0]!.id, author: "C", text: "改过的", noted_at: offered.notes[0]!.noted_at }];
    assert.deepEqual(await send({ received: [offered.notes[0]!.id] }), { notes: [] });
    const [stored] = await service.list(userId, { limit: 10, offset: 0 });
    assert.deepEqual(stored!.notes.map((note) => note.text), ["说的就是我", "改过的"]);

    // Deleted on the phone: gone here, and never offered again.
    pink.notes = [hers];
    assert.deepEqual(await send(), { notes: [] });
    assert.equal((await service.list(userId, { limit: 10, offset: 0 }))[0]!.notes.length, 1);
  });
});

test("a note deleted on the phone before it could report back does not return", { skip }, async () => {
  await withOwner(async ({ service, userId }) => {
    const line = highlight("line", 1);
    await service.sync(userId, { highlights: [line], received: [] });
    await service.addNote(userId, add(line.id, "mine"));
    const { notes } = await service.sync(userId, { highlights: [line], received: [] });
    assert.deepEqual(await service.sync(userId, { highlights: [line], received: [notes[0]!.id] }), { notes: [] });
    assert.deepEqual((await service.list(userId, { limit: 10, offset: 0 }))[0]!.notes, []);
  });
});

test("removed highlights are hidden, refuse notes, and come back with the phone", { skip }, async () => {
  await withOwner(async ({ service, userId }) => {
    const [kept, dropped] = [highlight("kept", 1), highlight("dropped", 2)];
    await service.sync(userId, { highlights: [kept, dropped], received: [] });
    await service.addNote(userId, add(dropped.id, "waiting"));
    assert.deepEqual(await service.sync(userId, { highlights: [kept], received: [] }), { notes: [] });
    assert.deepEqual((await service.list(userId, { limit: 10, offset: 0 })).map((row) => row.text), ["kept"]);
    await assert.rejects(service.addNote(userId, add(dropped.id, "late")), (error: unknown) =>
      error instanceof BookHighlightError && error.code === "HIGHLIGHT_NOT_FOUND");
    const back = await service.sync(userId, { highlights: [kept, dropped], received: [] });
    assert.deepEqual(back.notes.map((note) => note.text), ["waiting"]);
    assert.deepEqual(await service.sync(userId, { highlights: [], received: [] }), { notes: [] });
    assert.deepEqual(await service.list(userId, { limit: 10, offset: 0 }), []);
  });
});

test("finding a highlight: newest first, by color, book, words and notes", { skip }, async () => {
  await withOwner(async ({ service, userId }) => {
    const camus = { id: randomUUID(), title: "局外人", author: "阿尔贝•加缪" };
    await service.sync(userId, { received: [], highlights: [
      highlight("100% sure", 1),
      highlight("今天妈妈死了", 2, [], { book: camus, color: "pink", place: null }),
      highlight("last", 3, [{ id: randomUUID(), author: "L", text: "想起外婆", noted_at: "2026-12-03T05:00:00.000Z" }]),
    ] });
    const texts = async (query: Partial<Parameters<BookHighlightService["list"]>[1]>) =>
      (await service.list(userId, { limit: 10, offset: 0, ...query })).map((row) => row.text);
    assert.deepEqual(await texts({}), ["last", "今天妈妈死了", "100% sure"]);
    assert.deepEqual(await texts({ limit: 1, offset: 1 }), ["今天妈妈死了"]);
    assert.deepEqual(await texts({ color: "pink" }), ["今天妈妈死了"]);
    for (const query of ["局外人", "加缪", "妈妈"]) assert.deepEqual(await texts({ query }), ["今天妈妈死了"], query);
    assert.deepEqual(await texts({ query: "外婆" }), ["last"]);
    assert.deepEqual(await texts({ query: "0%" }), ["100% sure"]);
    assert.deepEqual(await texts({ query: "%" }), ["100% sure"]);
    assert.deepEqual(await texts({ query: "_" }), []);
  });
});

test("the same request adds one note, and a reused key is refused", { skip }, async () => {
  await withOwner(async ({ service, userId }) => {
    const line = highlight("line", 1);
    await service.sync(userId, { highlights: [line], received: [] });
    const request = add(line.id, "once");
    const [first, second] = await Promise.all([service.addNote(userId, request), service.addNote(userId, request)]);
    assert.equal(first.note.id, second.note.id);
    assert.deepEqual([first.replayed, second.replayed].sort(), [false, true]);
    await assert.rejects(service.addNote(userId, { ...request, content: "other" }), (error: unknown) =>
      error instanceof BookHighlightError && error.code === "IDEMPOTENCY_CONFLICT");
    assert.equal((await service.list(userId, { limit: 10, offset: 0 }))[0]!.notes.length, 1);
  });
});

test("nobody reads, removes or writes on another reader's highlights", { skip }, async () => {
  await withOwner(async ({ service, userId, other, disabled }) => {
    const line = highlight("private", 1);
    await service.sync(userId, { highlights: [line], received: [] });
    assert.deepEqual(await service.list(other, { limit: 10, offset: 0 }), []);
    await assert.rejects(service.addNote(other, add(line.id, "x")));
    await service.sync(other, { highlights: [], received: [] });
    // Even the same id stays a separate highlight.
    await service.sync(other, { highlights: [{ ...line, text: "theirs" }], received: [] });
    assert.equal((await service.list(userId, { limit: 10, offset: 0 }))[0]!.text, "private");
    await assert.rejects(service.sync(disabled, { highlights: [], received: [] }));
    await assert.rejects(service.list(disabled, { limit: 10, offset: 0 }));
  });
});
