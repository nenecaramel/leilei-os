import assert from "node:assert/strict";
import test from "node:test";
import {
  NativeLiveMacSilenceWakeScheduler,
  type NativeLiveMacSilenceWakeClient,
} from "../src/domains/bridge/mac/native-live-mac-silence-wake-scheduler.js";

const epochId = "44444444-4444-4444-8444-444444444444";
const conversationId = "33333333-3333-4333-8333-333333333333";

class FakeClient implements NativeLiveMacSilenceWakeClient {
  schedule = {
    epochId,
    conversationId,
    longIdleDueAt: "2026-10-04T02:40:00.000Z",
    longIdleConsumed: false,
  };
  fired: unknown[] = [];

  async readSilenceWakeSchedule() {
    return this.schedule;
  }

  async fireSilenceWake(input: { epochId: string; slot: "long_idle" }) {
    this.fired.push(input);
    // Firing one wake moves the due time to the next.
    this.schedule = { ...this.schedule, longIdleDueAt: "2026-10-04T04:20:00.000Z" };
    return { outcome: "queued" as const, schedule: this.schedule };
  }
}

test("Mac silence scheduler wakes at the deadline and then waits for the next one", async () => {
  let now = Date.parse("2026-10-04T02:39:00.000Z");
  const client = new FakeClient();
  const scheduler = new NativeLiveMacSilenceWakeScheduler(client, () => now);
  await scheduler.refresh();

  assert.equal(scheduler.nextDeadlineAt(), Date.parse("2026-10-04T02:40:00.000Z"));
  assert.deepEqual(await scheduler.fireDue(), { outcome: "not_due" });
  now = Date.parse("2026-10-04T02:40:00.000Z");
  assert.deepEqual(await scheduler.fireDue(), { outcome: "queued", slot: "long_idle" });
  assert.deepEqual(client.fired, [{ epochId, slot: "long_idle" }]);
  assert.equal(scheduler.nextDeadlineAt(), Date.parse("2026-10-04T04:20:00.000Z"));
});

test("a Mac that slept through the deadline fires one wake, not several", async () => {
  const client = new FakeClient();
  const scheduler = new NativeLiveMacSilenceWakeScheduler(
    client,
    () => Date.parse("2026-10-04T04:00:00.000Z"),
  );
  await scheduler.refresh();
  assert.equal(scheduler.nextDeadlineAt(), Date.parse("2026-10-04T04:00:00.000Z"));
  assert.equal((await scheduler.fireDue()).outcome, "queued");
  assert.deepEqual(await scheduler.fireDue(), { outcome: "not_due" });
  assert.equal(client.fired.length, 1);
});

test("new epoch from the backend replaces all old local deadlines", async () => {
  const client = new FakeClient();
  const scheduler = new NativeLiveMacSilenceWakeScheduler(
    client,
    () => Date.parse("2026-10-04T01:00:00.000Z"),
  );
  await scheduler.refresh();

  client.schedule = {
    epochId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    conversationId,
    longIdleDueAt: "2026-10-04T05:40:00.000Z",
    longIdleConsumed: false,
  };
  await scheduler.refresh();
  assert.equal(scheduler.nextDeadlineAt(), Date.parse("2026-10-04T05:40:00.000Z"));
});


test("Mac silence scheduler propagates backend ignored reason", async () => {
  const schedule = {
    epochId,
    conversationId,
    longIdleDueAt: "2026-10-04T02:40:00.000Z",
    longIdleConsumed: false,
  };
  const client: NativeLiveMacSilenceWakeClient = {
    async readSilenceWakeSchedule() {
      return schedule;
    },
    async fireSilenceWake() {
      return {
        outcome: "ignored",
        reason: "foreground_active",
        schedule: null,
      };
    },
  };
  const scheduler = new NativeLiveMacSilenceWakeScheduler(
    client,
    () => Date.parse("2026-10-04T02:40:00.000Z"),
  );
  await scheduler.refresh();

  assert.deepEqual(await scheduler.fireDue(), {
    outcome: "ignored",
    slot: "long_idle",
    reason: "foreground_active",
  });
  assert.equal(scheduler.nextDeadlineAt(), null);
});

test("local switch blocks due wake and resumes without replacing the epoch", async () => {
  let enabled=true;
  const client=new FakeClient();
  const scheduler=new NativeLiveMacSilenceWakeScheduler(client,()=>Date.parse("2026-10-04T02:40:00Z"),{isEnabled:()=>enabled,watch:()=>()=>{}});
  await scheduler.refresh();
  enabled=false;
  assert.equal(scheduler.nextDeadlineAt(),null);
  assert.deepEqual(await scheduler.fireDue(),{outcome:"not_due"});
  assert.equal(client.fired.length,0);
  enabled=true;
  assert.deepEqual(await scheduler.fireDue(),{outcome:"queued",slot:"long_idle"});
  assert.deepEqual(client.fired,[{epochId,slot:"long_idle"}]);
});

test("an ignored fire that still looks due locally backs off instead of spinning", async () => {
  let now = Date.parse("2026-10-04T06:00:00.000Z");
  let calls = 0;
  const schedule = {
    epochId,
    conversationId,
    longIdleDueAt: "2026-10-04T02:40:00.000Z",
    longIdleConsumed: false,
  };
  const client: NativeLiveMacSilenceWakeClient = {
    async readSilenceWakeSchedule() { return schedule; },
    async fireSilenceWake() {
      calls += 1;
      return { outcome: "ignored", reason: "slot_not_due", schedule };
    },
  };
  const scheduler = new NativeLiveMacSilenceWakeScheduler(client, () => now);
  await scheduler.refresh();
  assert.deepEqual(await scheduler.fireDue(), {
    outcome: "ignored", slot: "long_idle", reason: "slot_not_due",
  });
  assert.equal(scheduler.nextDeadlineAt(), now + 60_000);
  assert.deepEqual(await scheduler.fireDue(), { outcome: "not_due" });
  assert.equal(calls, 1);
  now += 60_000;
  await scheduler.fireDue();
  assert.equal(calls, 2);
});
