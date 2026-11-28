import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import test from "node:test";
import { AgentSdkClaudeTransport } from "../src/agent-sdk-claude-transport.mjs";

// Characterization of the production configuration (no SessionStore), recorded on
// main before the store code was removed. The observability object is a protocol
// field the server and the iPhone parse, so it must not change by a single byte.
const GOLDEN = new URL("./fixtures/no-session-store-observability.json", import.meta.url);
const S='00000000-0000-4000-8000-0000000000a1', CP='00000000-0000-4000-8000-0000000000a2', U='00000000-0000-4000-8000-0000000000a3', CH='00000000-0000-4000-8000-0000000000a4', FK='00000000-0000-4000-8000-0000000000a5';
const ok = id => [{type:'system',subtype:'init',session_id:id},{type:'assistant',session_id:id,message:{content:[{type:'text',text:'READY'}]}},{type:'result',subtype:'success',session_id:id,result:'READY'}];
function make({ local = true, fail = false, sid = S } = {}) {
  const entries = [{ type: 'assistant', uuid: CP, parentUuid: null, message: { role: 'assistant', content: 'p' } }];
  return new AgentSdkClaudeTransport({ environment: {}, cwd: '/synthetic/no-store',
    sessionMessagesImpl: async () => local ? [{ type: 'assistant' }] : [],
    importSessionToStoreImpl: async (_id, store) => store.append({}, entries),
    queryImpl: input => ({ close() {}, async *[Symbol.asyncIterator]() {
      const id = input.options.forkSession ? FK : sid;
      yield { type: 'system', subtype: 'init', session_id: id };
      if (input.prompt?.[Symbol.asyncIterator]) await input.prompt[Symbol.asyncIterator]().next();
      if (fail) throw Object.assign(new Error('synthetic failure'), {});
      entries.push({ type: 'user', uuid: U, parentUuid: CP, message: { role: 'user', content: 's' } },
        { type: 'assistant', uuid: CH, parentUuid: U, message: { role: 'assistant', content: 'READY' } });
      yield ok(id)[1]; yield ok(id)[2];
    } }),
  });
}
test("without a SessionStore every turn reports exactly what it did before the store was removed", async () => {
const out = {};
const run = async (name, fn) => { try { const r = await fn(); out[name] = { ok: r.sessionStoreObservability ?? null, keys: Object.keys(r).sort() }; }
  catch (e) { out[name] = { error: e.message, code: e.runtimeCode ?? null, health: e.sessionStoreObservability ?? null }; } };
await run('turn_new', () => make().executeTurn('x', { mode: 'new' }));
await run('turn_resume', () => make().executeTurn('x', { mode: 'resume', parentProviderSessionId: S, parentProviderCheckpointId: CP, requireProviderCheckpoint: true, userMessageUuid: U }));
await run('turn_resume_nocp', () => make().executeTurn('x', { mode: 'resume', parentProviderSessionId: S }));
await run('turn_fork', () => make().executeTurn('x', { mode: 'fork', parentProviderSessionId: S, parentProviderCheckpointId: CP, requireProviderCheckpoint: true }));
await run('turn_resume_fail', () => make({ fail: true }).executeTurn('x', { mode: 'resume', parentProviderSessionId: S, parentProviderCheckpointId: CP, requireProviderCheckpoint: true, userMessageUuid: U }));
await run('turn_resume_nolocal', () => make({ local: false }).executeTurn('x', { mode: 'resume', parentProviderSessionId: S, parentProviderCheckpointId: CP, requireProviderCheckpoint: true, userMessageUuid: U }));
await run('legacy_new', () => make().sendNew('x'));
await run('legacy_resume', () => make().resume(S, 'x'));
await run('legacy_fork', () => make().fork(S, 'x'));
await run('legacy_resume_fail', () => make({ fail: true }).resume(S, 'x'));
await run('legacy_resume_nolocal', () => make({ local: false }).resume(S, 'x'));
if (process.env.RECORD_NO_STORE_GOLDEN === "1") writeFileSync(GOLDEN, JSON.stringify(out, null, 1) + "\n");
assert.deepEqual(out, JSON.parse(readFileSync(GOLDEN, "utf8")));
});
