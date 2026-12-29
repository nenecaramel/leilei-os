import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { eq, sql } from "drizzle-orm";
import { createDatabase } from "../src/database/client.js";
import { users, conversations, nativeLiveRuntimeListenerLeases as leases, nativeLiveTurnPreparations as preparations } from "../src/database/schema.js";
import { NativeLiveBackendTurnCoordinator } from "../src/domains/bridge/turn/native-live-backend-turn-coordinator.js";
import { DrizzleNativeLiveBackendTurnPort } from "../src/domains/bridge/turn/native-live-backend-turn-repository.js";
import { NativeLiveManualCompactService } from "../src/domains/bridge/turn/native-live-manual-compact.js";
import { DrizzleNativeLiveConversationRepository } from "../src/domains/conversation/native-live-conversation-repository.js";
import { bindNativeLiveInput } from "../src/domains/bridge/relay/native-live-input-binding.js";
import { DrizzleNativeLiveBackendRelayRepository } from "../src/domains/bridge/relay/native-live-backend-relay.js";

import { DrizzleNativeLiveCurrentPathReader } from "../src/domains/conversation/native-live-current-path-read-repository.js";

const enabled = process.env.RUN_NATIVE_LIVE_RELAY_DATABASE_TEST === "1";

async function fixture(t: test.TestContext) {
  const url = process.env.DATABASE_URL; assert.ok(url);
  const { isolatedPostgresTarget, verifyIsolatedPostgresTarget } = await import("../scripts/isolated-postgres-target.mjs");
  await verifyIsolatedPostgresTarget(isolatedPostgresTarget(url));
  const database = createDatabase(url, { ssl: false }), db = database.db;
  const [user] = await db.insert(users).values({ email: `manual-compact-${randomUUID()}@example.com`, displayName: "Synthetic compact" }).returning();
  t.after(async () => {
    try {
      await db.delete(leases).where(eq(leases.userId, user!.id));
      await db.delete(conversations).where(eq(conversations.userId, user!.id));
      await db.execute(sql`DELETE FROM native_live_provider_session_cleanups WHERE user_id = ${user!.id}::uuid`);
      await db.delete(users).where(eq(users.id, user!.id));
    } finally { await database.close(); }
  });
  const userId = user!.id, listenerInstanceId = randomUUID(), session = randomUUID(), base = randomUUID();
  const later = new Date(Date.now() + 600_000);
  await db.insert(leases).values({ userId, dispatchTarget: "claude_code", listenerInstanceId, leaseExpiresAt: later });
  const canonical = new DrizzleNativeLiveConversationRepository(db);
  const coordinator = new NativeLiveBackendTurnCoordinator(new DrizzleNativeLiveBackendTurnPort(db));
  const relay = new DrizzleNativeLiveBackendRelayRepository(db);
  const conversation = await canonical.createConversation({ userId });
  const send = async (head: string | null) => {
    const prepared = await coordinator.prepare(userId, { dispatch_target: "claude_code", request_id: randomUUID(),
      conversation_id: conversation.id, operation: "send", expected_head_message_id: head, text: "synthetic" });
    assert.ok(prepared.ok); if (!prepared.ok) throw new Error("prepare");
    return prepared.command;
  };
  const execute = (id: string) => db.update(preparations).set({ reservedBy: listenerInstanceId, reservedAt: new Date(),
    reservationExpiresAt: later, executionStartedAt: new Date(), dispatchStatus: "executing" }).where(eq(preparations.id, id));
  const answer = async (command: Awaited<ReturnType<typeof send>>, checkpoint: string) => {
    await execute(command.prepare_id);
    const done = await coordinator.finalize(userId, { protocol_version: 4, prepare_id: command.prepare_id, request_id: command.request_id,
      conversation_id: conversation.id, status: "success", provider_session_id: session, provider_checkpoint_id: checkpoint,
      effective_working_directory: "/synthetic", normalized_events: [{ type: "text", payload: { text: "reply" } }] });
    assert.ok(done.ok && done.outcome === "completed"); if (!done.ok || done.outcome !== "completed") throw new Error("finalize");
    await relay.markCompleted({ userId, listenerInstanceId, reservationId: command.prepare_id });
    return done.assistantMessageId!;
  };
  const head = await answer(await send(null), base);
  const compact = new NativeLiveManualCompactService(db);
  const scope = { userId, conversationId: conversation.id };
  const finish = (reservationId: string, checkpoint: string, summary = "synthetic") => compact.complete({ userId, listenerInstanceId, reservationId,
    outcome: { status: "success", result: { providerSessionId: session, providerCheckpointId: checkpoint, contextUsage: null, boundary: null, summary } } });
  const resumePoint = async (id: string) => (await db.select().from(preparations).where(eq(preparations.id, id)))[0]!.parentProviderCheckpointId;
  const admission = async (command: Awaited<ReturnType<typeof send>>, phase: "queued" | "started") => bindNativeLiveInput(db, { userId, listenerInstanceId,
    reservationId: command.prepare_id, requestId: command.request_id, conversationId: conversation.id, runtimeMode: command.runtime_mode,
    canonicalUserMessageId: command.canonical_user_message_id, parentProviderSessionId: session,
    parentProviderCheckpointId: await resumePoint(command.prepare_id) ?? null, phase });
  return { db, userId, listenerInstanceId, conversation, session, base, head, compact, scope, send, answer, execute, finish, resumePoint, admission };
}

test("a message sent while Claude writes the summary continues from the compacted session", { skip: !enabled }, async t => {
  const f = await fixture(t);
  const request = await f.compact.create({ ...f.scope, instructions: "  保留她的原话。\n别写技术细节。 " });
  const reserved = await f.compact.reserveNext(f); assert.equal(reserved?.providerCheckpointId, f.base);
  assert.equal(reserved?.instructions, "保留她的原话。\n别写技术细节。");

  const queued = await f.send(f.head);
  assert.equal(await f.resumePoint(queued.prepare_id), f.base, "sent before the summary is done");
  const compacted = randomUUID();
  assert.equal(await f.finish(request.id, compacted), "completed");
  assert.equal(await f.resumePoint(queued.prepare_id), compacted);
  assert.equal((await f.compact.read({ userId: f.userId, requestId: request.id }))?.status, "completed");

  // The Mac's own start check accepts it, and the turn completes normally.
  await f.execute(queued.prepare_id);
  assert.ok(await f.admission(queued, "queued"));
  assert.equal((await f.admission(queued, "started"))?.parentProviderCheckpointId, compacted);
  await f.answer(queued, randomUUID());

  // The Mac resends a result whose answer was lost; a different one is refused.
  assert.equal(await f.finish(request.id, compacted), "completed");
  await assert.rejects(f.finish(request.id, randomUUID()), { code: "RESERVATION_CONFLICT" });
});

test("a message answered before the Mac starts cancels the compaction instead of rewinding the session", { skip: !enabled }, async t => {
  const f = await fixture(t);
  const request = await f.compact.create(f.scope);
  const reply = randomUUID();
  await f.answer(await f.send(f.head), reply);
  assert.equal(await f.compact.reserveNext(f), null);
  const ended = await f.compact.read({ userId: f.userId, requestId: request.id });
  assert.deepEqual([ended?.status, ended?.failureCode], ["stale", "STALE_HEAD"]);
});

test("a five-minute summary is still accepted, and a Mac that vanished frees the button", { skip: !enabled }, async t => {
  const f = await fixture(t);
  const age = (id: string, interval: string) => f.db.execute(sql`UPDATE native_live_manual_compactions
    SET reservation_expires_at = reservation_expires_at - ${interval}::interval WHERE id = ${id}::uuid`);
  const first = await f.compact.create(f.scope);
  await f.compact.reserveNext(f);
  await age(first.id, "5 minutes");
  assert.equal((await f.compact.read({ userId: f.userId, requestId: first.id }))?.status, "reserved");
  assert.equal(await f.finish(first.id, randomUUID()), "completed");

  const second = await f.compact.create(f.scope);
  await f.compact.reserveNext(f);
  await assert.rejects(f.compact.create(f.scope), { code: "COMPACT_ALREADY_PENDING" });
  await age(second.id, "11 minutes");
  assert.equal((await f.compact.read({ userId: f.userId, requestId: second.id }))?.failureCode, "RESULT_DELIVERY_UNKNOWN");

  // A restarted Mac asks for work again: the interrupted run ends at once.
  const third = await f.compact.create(f.scope);
  await f.compact.reserveNext(f);
  assert.equal(await f.compact.reserveNext(f), null);
  assert.equal((await f.compact.read({ userId: f.userId, requestId: third.id }))?.status, "failed");
  assert.ok(await f.compact.create(f.scope));
});

test("compacting right after a switch from Desktop starts at Desktop's last turn and moves that point", { skip: !enabled }, async t => {
  const f = await fixture(t);
  const desktop = randomUUID();
  const binding = { schemaVersion: 1, mode: "continuation", sessionId: f.session, checkpointId: desktop, nativeRevision: "a".repeat(64),
    previousRevision: null, effectiveWorkingDirectory: "/synthetic", headMessageId: f.head, lineage: [] };
  await f.db.execute(sql`UPDATE conversations SET provider_metadata = jsonb_set(provider_metadata, '{nativeSessionSource}', ${JSON.stringify(binding)}::jsonb)
    WHERE id = ${f.conversation.id}::uuid`);
  const request = await f.compact.create({ ...f.scope, instructions: "   " });
  const reserved = await f.compact.reserveNext(f);
  assert.equal(reserved?.providerCheckpointId, desktop, "never Claude's older phone position");
  assert.equal(reserved?.instructions, null, "blank means a plain /compact");
  const queued = await f.send(f.head);
  const compacted = randomUUID();
  assert.equal(await f.finish(request.id, compacted), "completed");
  assert.equal(await f.resumePoint(queued.prepare_id), compacted);
  await f.db.update(preparations).set({ dispatchStatus: "rejected" }).where(eq(preparations.id, queued.prepare_id));
  assert.equal(await f.resumePoint((await f.send(f.head)).prepare_id), compacted, "later sends resume there too");
});

test("a summary stays on the message it followed, and the newest one wins", { skip: !enabled }, async t => {
  const f = await fixture(t);
  const reader = new DrizzleNativeLiveCurrentPathReader(f.db);
  const summaries = async () => (await reader.readCurrentPath({ ...f.scope, limit: 100 }))!.messages
    .flatMap(message => message.compaction ? [[message.id, message.compaction.summary]] : []);
  const compactWith = async (summary: string) => {
    const request = await f.compact.create(f.scope);
    await f.compact.reserveNext(f);
    assert.deepEqual((await summaries()).map(([, text]) => text).includes(summary), false, "nothing is shown before it is saved");
    assert.equal(await f.finish(request.id, randomUUID(), summary), "completed");
  };
  assert.deepEqual(await summaries(), []);
  await compactWith("<summary>\nfirst\n</summary>");
  await compactWith("<analysis>notes</analysis>\n<summary>\nsecond\n</summary>");
  assert.deepEqual(await summaries(), [[f.head, "second"]]);

  const next = await f.answer(await f.send(f.head), randomUUID());
  assert.deepEqual(await summaries(), [[f.head, "second"]], "a later reply does not move it");
  await compactWith("  ");
  assert.deepEqual(await summaries(), [[f.head, "second"]], "a blank summary shows no line");
  await compactWith("third");
  assert.deepEqual(await summaries(), [[f.head, "second"], [next, "third"]]);
});
