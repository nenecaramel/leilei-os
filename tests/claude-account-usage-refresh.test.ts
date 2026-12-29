import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import test from "node:test";
import {
  mergeClaudeAccountUsage,
  type ClaudeAccountUsageRuntimeSnapshot,
  type ClaudeAccountUsageWindow,
} from "../src/domains/runtime/shared/claude-account-usage.js";
import { ClaudeAccountUsageRefreshService } from "../src/domains/runtime/shared/claude-account-usage-refresh.js";
import { SystemService } from "../src/domains/system/system-service.js";
import { createNativeLiveRelayInternalRouter } from "../src/web-api/native-live-internal/router.js";
import { NativeLiveMacHttpRelayClient } from "../src/domains/bridge/mac/native-live-mac-http-relay-client.js";
import { runDaemonMaintenance } from "../src/domains/bridge/mac/native-live-mac-daemon-maintenance.js";

const userId = "00000000-0000-4000-8000-000000000099";
const listenerInstanceId = "00000000-0000-4000-8000-000000000098";
const windows: ClaudeAccountUsageWindow[] = [
  { kind: "five_hour", utilization: 0.25, resets_at: "2026-12-30T05:00:00.000Z" },
];

function harness(options: { online?: boolean; timeoutMs?: number; fail?: boolean } = {}) {
  const saved: unknown[] = [];
  const wakes: unknown[] = [];
  const service = new ClaudeAccountUsageRefreshService(
    { async recordLiveUsage(input) { if (options.fail) throw new Error("database"); saved.push(input); } },
    { async notify(input) { wakes.push(input); } },
    { async isListenerOnline() { return options.online ?? true; } },
    options.timeoutMs ?? 5_000,
  );
  return { service, saved, wakes };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test("a refresh wakes the Mac once and answers every waiting page with the saved result", async () => {
  const { service, saved, wakes } = harness();
  const first = service.refresh({ userId });
  const second = service.refresh({ userId });
  await tick();
  assert.deepEqual(wakes, [{ userId, kind: "foreground" }]);

  const reservation = service.reserveNext({ userId });
  assert.ok(reservation);
  assert.equal(service.reserveNext({ userId }), null, "one request is worked on once");
  assert.equal(await service.complete({ userId, ...reservation, outcome: { status: "success", windows } }), "completed");
  assert.deepEqual(await Promise.all([first, second]), ["updated", "updated"]);
  assert.deepEqual(saved, [{ userId, windows }]);
  assert.equal(service.reserveNext({ userId }), null);
});

test("an offline Mac, a refusal, a failed save and silence all leave the stored snapshot", async () => {
  const offline = harness({ online: false });
  assert.equal(await offline.service.refresh({ userId }), "unavailable");
  assert.deepEqual(offline.wakes, []);

  const refused = harness();
  const refusal = refused.service.refresh({ userId });
  await refused.service.complete({ userId, ...refused.service.reserveNext({ userId })!,
    outcome: { status: "failure", failureCode: "CLAUDE_USAGE_UNAVAILABLE" } });
  assert.equal(await refusal, "unavailable");
  assert.deepEqual(refused.saved, []);

  const broken = harness({ fail: true });
  const lost = broken.service.refresh({ userId });
  await assert.rejects(broken.service.complete({ userId, ...broken.service.reserveNext({ userId })!, outcome: { status: "success", windows } }));
  assert.equal(await lost, "unavailable");

  const silent = harness({ timeoutMs: 20 });
  const waiting = silent.service.refresh({ userId });
  const reservation = silent.service.reserveNext({ userId })!;
  assert.equal(await waiting, "unavailable");
  assert.equal(await silent.service.complete({ userId, ...reservation, outcome: { status: "success", windows } }), "stale");
  assert.deepEqual(silent.saved, [], "an answer after the page gave up cannot overwrite newer data");
});

test("an event that names one limit keeps the others until they reset", () => {
  const snapshot = (rows: ClaudeAccountUsageWindow[], overage: ClaudeAccountUsageRuntimeSnapshot["overage"] = null): ClaudeAccountUsageRuntimeSnapshot =>
    ({ kind: "claude_account_usage", provider: "claude_code", status: "allowed", active_window: null, windows: rows, overage, surpassed_threshold: null });
  const now = new Date("2026-12-30T00:00:00.000Z");
  const ended = { kind: "seven_day_opus", utilization: 0.9, resets_at: "2026-12-29T00:00:00.000Z" };
  const weekly = { kind: "seven_day", utilization: 0.6, resets_at: "2027-01-02T00:00:00.000Z" };
  const overage = { status: "allowed", resets_at: null, disabled_reason: null, is_using: false };
  const previous = snapshot([windows[0]!, ended, { ...weekly, utilization: 0.5 }], overage);

  const merged = mergeClaudeAccountUsage(previous, snapshot([weekly]), { now, windowsComplete: false });
  assert.deepEqual(merged.windows, [windows[0], weekly]);
  assert.deepEqual(merged.overage, overage);
  assert.deepEqual(mergeClaudeAccountUsage(previous, snapshot([]), { now, windowsComplete: false }).windows.length, 2,
    "a status-only event erases nothing");
  assert.deepEqual(mergeClaudeAccountUsage(previous, snapshot([weekly]), { now, windowsComplete: true }).windows, [weekly]);
  assert.deepEqual(mergeClaudeAccountUsage(null, snapshot([weekly]), { now, windowsComplete: false }).windows, [weekly]);
});

async function withRelay(service: ClaudeAccountUsageRefreshService | null, run: (relay: NativeLiveMacHttpRelayClient) => Promise<void>) {
  const app = express();
  app.use(express.json());
  app.use((request, _response, next) => { request.mcpUserId = userId; next(); });
  app.use("/internal/native-live-relay", createNativeLiveRelayInternalRouter({
    relayService: {} as never, ...(service ? { claudeUsageRefreshService: service } : {}),
  }));
  const server = await new Promise<import("node:http").Server>(resolve => { const instance = app.listen(0, "127.0.0.1", () => resolve(instance)); });
  try { await run(new NativeLiveMacHttpRelayClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, "test-token")); }
  finally { await new Promise(resolve => server.close(resolve)); }
}
const maintain = (relay: unknown, readClaudeUsage: () => Promise<ClaudeAccountUsageWindow[]>) => runDaemonMaintenance({
  listenerInstanceId, relay: relay as never, claudeUsageExecutor: { readClaudeUsage },
  externalSessionExecutor: null, manualCompactExecutor: null, providerSessionCleanupExecutor: null, persistentExecutor: null,
});

test("phone, server and Mac daemon complete one refresh over the real routes", async () => {
  const { service, saved } = harness();
  await withRelay(service, async relay => {
    let reads = 0;
    const read = async () => { reads += 1; return windows; };
    assert.equal(await maintain(relay, read), null, "nothing is asked of Claude until a page asks");
    assert.equal(reads, 0);

    const system = new SystemService({ async findUserById() { return { status: "active" }; } } as never, {
      claudeUsageRefresher: service,
      claudeUsageReader: { async readLatest() { return { provider: "claude_code", windows: (saved.at(-1) as { windows: ClaudeAccountUsageWindow[] }).windows, overage: null, observed_at: "2026-12-30T00:00:00.000Z" }; } },
    });
    const page = system.refreshClaudeUsage(userId);
    let outcome: Awaited<ReturnType<typeof maintain>> = null;
    for (let i = 0; i < 20 && !outcome; i += 1) { await tick(); outcome = await maintain(relay, read); }
    assert.equal(outcome?.outcome, "claude_usage_refreshed");
    assert.deepEqual((await page)?.windows, windows);
    assert.equal(reads, 1);

    const refused = service.refresh({ userId });
    const failure = await maintain(relay, async () => { throw Object.assign(new Error("signed out"), { runtimeCode: "CLAUDE_USAGE_UNAVAILABLE" }); });
    assert.equal(failure?.outcome === "claude_usage_refresh_failed" && failure.code, "CLAUDE_USAGE_UNAVAILABLE");
    assert.equal(await refused, "unavailable");
  });
});

test("a Mac newer than its server skips the missing route and goes on with its work", async () => {
  await withRelay(null, async relay => {
    assert.equal(await maintain(relay, async () => { throw new Error("must not be read"); }), null);
  });
});
