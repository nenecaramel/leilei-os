import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { AgentSdkClaudeTransport } from '../src/agent-sdk-claude-transport.mjs';
function fixture({ mode = 'resume', conflicting = false, missing = false } = {}) {
    const a = randomUUID(), b = randomUUID(), cp = randomUUID(), tail = randomUUID();
    const marks = [];
    const map = new Map([[a, [{ type: 'assistant', uuid: cp, parentUuid: null, sessionId: a, message: { role: 'assistant', content: [{ type: 'text', text: 'kept' }] } }]]]);
    let calls = 0, options;
    const id = conflicting ? (mode === 'fork' ? a : b) : (mode === 'fork' ? b : a);
    const transport = new AgentSdkClaudeTransport({ environment: {}, cwd: '/private/tmp/provider-checkpoint-test',
        // The local transcript, read through the SDK importer as in production.
        sessionMessagesImpl: async (id) => map.has(id) ? [{ type: 'assistant' }] : [],
        importSessionToStoreImpl: async (id, sink) => { if (map.has(id)) await sink.append({}, map.get(id)); },
        queryImpl: input => {
            calls++;
            options = input.options;
            return { close() { }, async *[Symbol.asyncIterator]() {
                    yield { type: 'system', subtype: 'init', session_id: id };
                    if(input.prompt==='/compact')yield {type:'system',subtype:'compact_boundary',session_id:id,compact_metadata:{trigger:'manual',pre_tokens:100}};
                    yield { type: 'assistant', uuid: randomUUID(), session_id: id, message: { content: [{ type: 'text', text: 'ok' }] } };
                    // End-turn tool payload may persist AFTER the final assistant event.
                    // A real fork starts its own transcript with a copy of the parent prefix.
                    if (input.options.forkSession && !map.has(id))
                        map.set(id, map.get(a).map(entry => ({ ...entry, sessionId: id })));
                    if (!missing)
                        map.set(id, [...(map.get(id) ?? []), { type: 'user', uuid: tail, parentUuid: cp, sessionId: id, message: { role: 'user', content: [{ type: 'tool_result', content: 'retained output' }] } }]);
                    yield { type: 'result', uuid: randomUUID(), subtype: 'success', session_id: id, result: 'ok' };
                } };
        } });
    return { a, b, cp, tail, marks, transport, run: () => transport.executeTurn('prompt', { mode, parentProviderSessionId: a, parentProviderCheckpointId: cp, requireProviderCheckpoint: true }), get options() { return options; }, get calls() { return calls; } };
}
test('exact historical fork addresses persisted UUID and checkpoints the last carrier, not result UUID', async () => {
    const f = fixture({ mode: 'fork' });
    const result = await f.run();
    assert.equal(f.options.resumeSessionAt, f.cp);
    assert.equal(f.options.forkSession, true);
    assert.equal(result.providerSessionId, f.b);
    assert.equal(result.providerCheckpointId, f.tail);
    assert.equal(f.calls, 1);
});
test('resume keeps branch identity', async () => {
    const f = fixture();
    const result = await f.run();
    assert.equal(f.options.resumeSessionAt, f.cp);
    assert.equal(result.providerSessionId, f.a);
    assert.equal(result.providerCheckpointId, f.tail);
    assert.equal(f.options.forkSession, undefined);
    assert.equal('sessionStore' in f.options, false);
});
test('resume identity mismatch is rejected', async () => {
    await assert.rejects(fixture({ conflicting: true }).run(), e => e.runtimeCode === 'PROVIDER_SESSION_CONFLICT');
});
test('fork identity mismatch is still rejected', async () => {
    await assert.rejects(fixture({ mode: 'fork', conflicting: true }).run(), e => e.runtimeCode === 'PROVIDER_SESSION_CONFLICT');
});
test('missing historical UUID refuses before query and never falls back to latest tail', async () => {
    const f = fixture({ mode: 'fork' });
    await assert.rejects(f.transport.executeTurn('prompt', { mode: 'fork', parentProviderSessionId: f.a, parentProviderCheckpointId: randomUUID(), requireProviderCheckpoint: true }), e => e.runtimeCode === 'NO_PROVIDER_SESSION');
    assert.equal(f.calls, 0);
    assert.deepEqual(f.marks, []);
});
test('successful new fork without a persisted transcript checkpoint is not accepted', async () => { await assert.rejects(fixture({ mode: 'fork', missing: true }).run(), e => e.runtimeCode === 'NO_PROVIDER_SESSION'); });
test('modern compact starts from canonical checkpoint',async()=>{
 const f=fixture();const result=await f.transport.compact(f.a,null,f.cp);
 assert.equal(f.options.resumeSessionAt,f.cp);assert.equal(result.providerCheckpointId,f.tail);assert.equal(result.providerSessionId,f.a);
});

