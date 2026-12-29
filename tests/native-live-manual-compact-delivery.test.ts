import assert from "node:assert/strict";
import test from "node:test";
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
