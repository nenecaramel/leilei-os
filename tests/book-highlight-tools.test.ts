import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import express from "express";
import { BookHighlightError, type BookHighlight } from "../src/domains/book/book-highlight-service.js";
import { ActiveUserAuthorizationError } from "../src/domains/require-active-user.js";
import { createMcpServer } from "../src/mcp/server/create-server.js";
import type { BookHighlightToolService } from "../src/mcp/tools/book-highlight/register.js";
import { createBookApiRouter } from "../src/web-api/book-router.js";

const USER = "11111111-1111-4111-8111-111111111111";
const pink: BookHighlight = {
  id: "22222222-2222-4222-8222-222222222222",
  book: { title: "地下室手记", author: "陀思妥耶夫斯基" },
  text: "意识太过丰富这是一种病",
  place: "第二章 · p. 12",
  color: "pink",
  highlighted_at: "2026-12-28T20:26:00.000Z",
  notes: [{ id: "33333333-3333-4333-8333-333333333333", author: "L", text: "说的就是我", noted_at: "2026-12-28T20:30:00.000Z" }],
};

async function connect(service: Partial<BookHighlightToolService>) {
  const server = createMcpServer({
    bookHighlights: { bookHighlightService: service as BookHighlightToolService, getAuthenticatedUserId: () => USER },
  });
  const client = new Client({ name: "book-highlights", version: "1.0.0" }, { capabilities: {} });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return { client, close: async () => { await client.close(); await server.close(); } };
}

const text = (result: Awaited<ReturnType<Client["callTool"]>>) => (result.content as Array<{ text: string }>)[0]!.text;
type Structured = { success: boolean; data?: Record<string, any>; error?: { code: string } };
const structured = (result: Awaited<ReturnType<Client["callTool"]>>) => result.structuredContent as Structured;

test("highlights are listed with their words, place and notes, page by page", async () => {
  const calls: unknown[] = [];
  const { client, close } = await connect({
    list: async (userId, input) => { calls.push({ userId, ...input }); return Array.from({ length: input.limit }, () => pink); },
  });
  try {
    const first = await client.callTool({ name: "list_book_highlights", arguments: { query: "病", color: "pink", limit: 2 } });
    assert.deepEqual(calls[0], { userId: USER, query: "病", color: "pink", limit: 3, offset: 0 });
    for (const part of [pink.id, pink.text, "地下室手记", "p. 12", "pink", "说的就是我"]) assert.ok(text(first).includes(part), part);
    const { highlights, metadata } = structured(first).data!;
    assert.deepEqual(highlights[0], pink);
    assert.deepEqual([metadata.returned, metadata.has_more], [2, true]);

    await client.callTool({ name: "list_book_highlights", arguments: { query: "病", color: "pink", limit: 2, cursor: metadata.next_cursor } });
    assert.equal((calls[1] as { offset: number }).offset, 2);
    const other = await client.callTool({ name: "list_book_highlights", arguments: { cursor: metadata.next_cursor } });
    assert.equal(structured(other).error?.code, "INVALID_CURSOR");
  } finally { await close(); }
});

test("a note is added to one highlight and the answer shows where it went", async () => {
  const calls: unknown[] = [];
  const note = { id: randomUUID(), author: "C" as const, text: "有我接着", noted_at: "2026-12-29T05:00:00.000Z" };
  const { client, close } = await connect({
    addNote: async (userId, input) => {
      calls.push({ userId, ...input });
      if (input.highlightId !== pink.id) throw new BookHighlightError("HIGHLIGHT_NOT_FOUND");
      return { note, highlight: { ...pink, notes: [...pink.notes, note] }, replayed: calls.length > 1 };
    },
  });
  try {
    const args = { highlight_id: pink.id, content: "有我接着", idempotency_key: "highlight-note-0001" };
    const added = await client.callTool({ name: "add_highlight_note", arguments: args });
    assert.deepEqual(calls[0], { userId: USER, highlightId: pink.id, content: "有我接着", idempotencyKey: "highlight-note-0001" });
    assert.ok(text(added).includes(pink.text) && text(added).includes(note.id));
    assert.equal(structured(added).data!.outcome, "applied");
    assert.equal(structured(added).data!.entity_id, note.id);
    assert.equal(structured(added).data!.highlight.notes.length, 2);
    const replay = await client.callTool({ name: "add_highlight_note", arguments: args });
    assert.equal(structured(replay).data!.outcome, "replayed");
    const missing = await client.callTool({ name: "add_highlight_note", arguments: { ...args, highlight_id: randomUUID() } });
    assert.equal(missing.isError, true);
    assert.equal(structured(missing).error?.code, "HIGHLIGHT_NOT_FOUND");
    const blank = await client.callTool({ name: "add_highlight_note", arguments: { ...args, content: "  " } });
    assert.equal(blank.isError, true);
    assert.equal(calls.length, 3);
  } finally { await close(); }
});

test("the phone syncs as the signed-in reader, and only with a whole, valid shelf", async (t) => {
  const calls: Array<{ userId: string; request: any }> = [];
  let failure: Error | undefined;
  let user: string | undefined = USER;
  const app = express();
  app.use(express.json());
  app.use((request, _response, next) => { request.webUserId = user; next(); });
  app.use("/books", createBookApiRouter({
    bookHighlightService: {
      sync: async (userId, request) => {
        if (failure) throw failure;
        calls.push({ userId, request });
        return { notes: [{ ...pink.notes[0]!, author: "C", highlight_id: pink.id }] };
      },
    },
  }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const put = async (body: unknown) => {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/books/highlights`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() as any };
  };
  const shelf = {
    highlights: [{ ...pink, book: { ...pink.book, id: randomUUID().toUpperCase() }, place: undefined }],
    received: [],
  };

  const ok = await put(shelf);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.notes[0].highlight_id, pink.id);
  assert.equal(calls[0]!.userId, USER);

  // A malformed request must never read as "everything was deleted".
  for (const body of [{}, { received: [] }, { highlights: [] }, { ...shelf, highlights: [{ ...shelf.highlights[0], text: "" }] }]) {
    assert.equal((await put(body)).status, 400, JSON.stringify(body).slice(0, 60));
  }
  assert.equal(calls.length, 1);

  t.mock.method(console, "error", () => {});
  failure = new ActiveUserAuthorizationError("USER_DISABLED");
  assert.equal((await put(shelf)).status, 403);
  failure = new Error("down");
  assert.equal((await put(shelf)).status, 503);
  user = undefined;
  assert.equal((await put(shelf)).status, 401);
});
