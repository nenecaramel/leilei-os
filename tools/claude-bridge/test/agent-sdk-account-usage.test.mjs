import assert from "node:assert/strict";
import test from "node:test";
import { AgentSdkClaudeTransport } from "../src/agent-sdk-claude-transport.mjs";
import { normalizeAgentSdkPlanLimits } from "../src/agent-sdk-account-usage.mjs";

const METHOD = "usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET";
const limits = {
  five_hour: { utilization: 1, utilization_precise: 0.6, resets_at: "2026-12-30T05:00:00.123456+00:00" },
  seven_day: { utilization: 79, resets_at: null },
  seven_day_opus: null,
  seven_day_sonnet: { utilization: null, resets_at: null },
  model_scoped: [{ display_name: "Fable 5", utilization: 12, resets_at: null }, { display_name: "!", utilization: 1, resets_at: null }],
};

function transportWith(answer, seen = {}) {
  return new AgentSdkClaudeTransport({
    environment: { HOME: "/synthetic" }, cwd: "/synthetic",
    queryImpl: ({ prompt, options }) => {
      seen.options = options;
      seen.inputs = 0;
      seen.input = (async () => { for await (const _ of prompt) seen.inputs += 1; seen.ended = true; })();
      return {
        async *[Symbol.asyncIterator]() { await seen.input; },
        close() { seen.closed = true; },
        ...(answer ? { [METHOD]: async options => { seen.request = options; return answer(); } } : {}),
      };
    },
  });
}

test("plan limits become fractional windows, 1% included, with per-model weeks named", () => {
  assert.deepEqual(normalizeAgentSdkPlanLimits(limits), [
    { kind: "five_hour", utilization: 0.006, resets_at: "2026-12-30T05:00:00.123Z" },
    { kind: "seven_day", utilization: 0.79, resets_at: null },
    { kind: "seven_day_fable_5", utilization: 0.12, resets_at: null },
  ]);
  assert.deepEqual(normalizeAgentSdkPlanLimits(null), []);
});

test("reading usage sends no input, loads no settings, saves no transcript and closes its query", async () => {
  const seen = {};
  const transport = transportWith(() => ({ rate_limits_available: true, rate_limits: limits }), seen);
  assert.equal((await transport.readAccountUsage()).length, 3);
  await seen.input;
  assert.equal(seen.inputs, 0);
  assert.deepEqual([seen.ended, seen.closed], [true, true]);
  assert.deepEqual(seen.request, { skipBehaviors: true });
  assert.deepEqual(seen.options.settingSources, []);
  assert.equal(seen.options.persistSession, false);
  assert.deepEqual([seen.options.tools, seen.options.mcpServers], [[], {}]);
  assert.equal(transport.activeQuery, null, "a live turn's query is never touched");
});

test("a signed-out login, a renamed SDK method and silence fail with their own code and still close", async () => {
  for (const [answer, options, runtimeCode] of [
    [() => ({ rate_limits_available: false, rate_limits: null }), {}, "CLAUDE_USAGE_UNAVAILABLE"],
    [null, {}, "RUNTIME_UNAVAILABLE"],
    [() => new Promise(() => {}), { timeoutMs: 10 }, "CLAUDE_USAGE_TIMEOUT"],
  ]) {
    const seen = {};
    await assert.rejects(transportWith(answer, seen).readAccountUsage(options), { runtimeCode });
    await seen.input;
    assert.equal(seen.closed, true);
  }
});
