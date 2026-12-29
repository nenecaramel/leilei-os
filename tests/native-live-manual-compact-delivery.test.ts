import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { NativeLiveMacHttpRelayClient } from "../src/domains/bridge/mac/native-live-mac-http-relay-client.js";
import { createNativeLiveManualCompactHandler } from "../src/web-api/native-live/compact.js";
import { createNativeLiveRelayInternalRouter } from "../src/web-api/native-live-internal/router.js";
import { runDaemonMaintenance } from "../src/domains/bridge/mac/native-live-mac-daemon-maintenance.js";

async function deliver(t: test.TestContext, failures: Array<Error & { httpStatus?: number }>) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const submitted: unknown[] = [];
  const running = runDaemonMaintenance({
    listenerInstanceId: "listener",
    relay: {
      async reserveManualCompact() { return { reservationId: "compact", providerSessionId: "session", effectiveWorkingDirectory: null, providerCheckpointId: "before" }; },
      async submitManualCompactResult(input: { outcome: unknown }) {
        submitted.push(input.outcome);
        const failure = failures.shift();
        if (failure) throw failure;
      },
    } as never,
    manualCompactExecutor: { async compactSession() { return { providerSessionId: "session", providerCheckpointId: "after" }; } } as never,
    externalSessionExecutor: null, providerSessionCleanupExecutor: null, persistentExecutor: null,
  });
  let outcome: Awaited<typeof running> | undefined;
  void running.then(value => { outcome = value; });
  for (let i = 0; i < 20 && !outcome; i += 1) { await new Promise(resolve => setImmediate(resolve)); t.mock.timers.tick(5_000); }
  return { outcome: outcome?.outcome, submitted };
}

test("the owner's instructions reach Claude over the real routes; anything but short text is refused", async () => {
  const userId = "00000000-0000-4000-8000-000000000099", conversationId = "00000000-0000-4000-8000-000000000097";
  const created: Array<{ instructions?: string | null }> = [];
  const service = {
    async create(input: { instructions?: string | null }) {
      created.push(input);
      return { id: conversationId, conversationId, status: "pending", failureCode: null, createdAt: "", completedAt: null };
    },
    async reserveNext() {
      return { reservationId: conversationId, conversationId, expectedHeadMessageId: conversationId, sourceMessageId: conversationId,
        providerSessionId: "session", effectiveWorkingDirectory: null, providerCheckpointId: null, instructions: created.at(-1)!.instructions };
    },
    async complete() { return "completed" as const; },
  };
  const app = express();
  app.use(express.json());
  app.use((request, _response, next) => { request.webUserId = userId; request.mcpUserId = userId; next(); });
  app.post("/conversations/:conversationId/compact", createNativeLiveManualCompactHandler({ manualCompactService: service } as never));
  app.use("/internal/native-live-relay", createNativeLiveRelayInternalRouter({ relayService: {}, manualCompactService: service } as never));
  const server = await new Promise<import("node:http").Server>(resolve => { const instance = app.listen(0, "127.0.0.1", () => resolve(instance)); });
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const press = (body?: unknown) => fetch(`${base}/conversations/${conversationId}/compact`, { method: "POST",
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
    const used: unknown[] = [];
    const run = () => runDaemonMaintenance({
      listenerInstanceId: conversationId, relay: new NativeLiveMacHttpRelayClient(base, "test-token"),
      manualCompactExecutor: { async compactSession(...input: unknown[]) { used.push(input[3]); return { providerSessionId: "session" }; } } as never,
      externalSessionExecutor: null, providerSessionCleanupExecutor: null, persistentExecutor: null,
    });
    assert.equal((await press({ instructions: "保留她的原话。" })).status, 202);
    assert.equal((await run())?.outcome, "manual_compact_completed");
    assert.equal((await press()).status, 202, "a phone from before this field still works");
    await run();
    assert.deepEqual(used, ["保留她的原话。", null]);
    for (const instructions of [7, ["x"], "x".repeat(8_001)]) assert.equal((await press({ instructions })).status, 400);
    assert.equal(created.length, 2);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test("a finished compaction is sent again when the connection drops", async t => {
  const { outcome, submitted } = await deliver(t, [new TypeError("fetch failed"), Object.assign(new Error("bad gateway"), { httpStatus: 502 })]);
  assert.equal(outcome, "manual_compact_completed");
  assert.equal(submitted.length, 3);
  assert.deepEqual(submitted[2], submitted[0]);
});

test("a refusal is final, and a lasting outage stops after three attempts", async t => {
  const refused = await deliver(t, [Object.assign(new Error("conflict"), { httpStatus: 409 })]);
  assert.deepEqual([refused.outcome, refused.submitted.length], ["manual_compact_delivery_unknown", 1]);
  t.mock.timers.reset();
  const outage = await deliver(t, [1, 2, 3, 4].map(() => new TypeError("fetch failed")));
  assert.deepEqual([outage.outcome, outage.submitted.length], ["manual_compact_delivery_unknown", 3]);
});
