import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { closeDesktopWindow, lockForPhone, phoneLockInstalled, unlockForDesktop } from '../src/native-session-phone-lock.mjs';
import { configurePhoneLock } from '../../../scripts/install-phone-lock.mjs';

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const S = id(1), OTHER = id(2), STARTED = 'Tue Dec 29 06:44:41 2026';
const hookScript = new URL('../../../scripts/leileios-phone-lock.sh', import.meta.url).pathname;
const temporary = async (t, name) => { const root = await mkdtemp(path.join(tmpdir(), name)); t.after(() => rm(root, { recursive: true, force: true })); return root; };

test('only the idle window of the switched session is ended', async t => {
  const peers = await temporary(t, 'phone-lock-peers-');
  const peer = (pid, more) => writeFile(path.join(peers, `${pid}.json`), JSON.stringify({ pid, sessionId: S, entrypoint: 'claude-desktop', pidDomain: 'darwin', procStart: STARTED, status: 'idle', ...more }));
  const ended = [], options = { probeProcessStart: async () => STARTED, sleep: async () => {}, attempts: 3,
    terminate: pid => { ended.push(pid); rm(path.join(peers, `${pid}.json`)); } };
  await peer(11); await peer(12, { sessionId: OTHER }); await peer(13, { entrypoint: 'sdk-ts' });
  assert.equal(await closeDesktopWindow(peers, S, { ...options, attempts: 1000, sleep: () => new Promise(setImmediate) }), 1);
  assert.deepEqual(ended, [11]);
  assert.equal(await closeDesktopWindow(peers, S, options), 0);
  await peer(14, { status: 'busy' });
  await assert.rejects(closeDesktopWindow(peers, S, options), { code: 'NATIVE_DESKTOP_WINDOW_BUSY' });
  await peer(14);
  await assert.rejects(closeDesktopWindow(peers, S, { ...options, probeProcessStart: async () => 'a reused pid' }), { code: 'NATIVE_OWNER_IDENTITY_UNCONFIRMED' });
  await assert.rejects(closeDesktopWindow(peers, S, { ...options, terminate() {} }), { code: 'NATIVE_SESSION_STILL_OPEN' });
  assert.deepEqual(ended, [11]);
});

test('installing keeps other hooks, repeats cleanly, and can be undone', async t => {
  const claudeHome = await temporary(t, 'phone-lock-home-'), settings = path.join(claudeHome, 'settings.json');
  const before = { model: 'x', hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'echo time' }] }], Stop: [{ hooks: [{ type: 'command', command: 'mind' }] }] } };
  await writeFile(settings, JSON.stringify(before));
  assert.equal(phoneLockInstalled(claudeHome), false);
  await configurePhoneLock({ claudeHome }); await configurePhoneLock({ claudeHome });
  assert.equal(phoneLockInstalled(claudeHome), true);
  const { hooks, model } = JSON.parse(readFileSync(settings, 'utf8'));
  assert.equal(model, 'x'); assert.deepEqual(hooks.Stop, before.hooks.Stop);
  assert.deepEqual([hooks.UserPromptSubmit.length, hooks.PreCompact.length], [2, 1]);
  assert.deepEqual(hooks.UserPromptSubmit[0], before.hooks.UserPromptSubmit[0]);
  await writeFile(settings, JSON.stringify({ hooks, disableAllHooks: true }));
  assert.equal(phoneLockInstalled(claudeHome), false, 'a disabled hook protects nothing');
  await writeFile(settings, JSON.stringify({ model, hooks }));
  await configurePhoneLock({ claudeHome, remove: true });
  assert.deepEqual(JSON.parse(readFileSync(settings, 'utf8')), before);
  assert.deepEqual(await readdir(claudeHome), ['settings.json']);
});

test('a failed switch to the phone releases the lock it took, and only that one', async t => {
  const home = await temporary(t, 'phone-lock-switch-'), config = path.join(home, '.claude'), project = path.join(config, 'projects', '-fixture'), locks = path.join(home, '.leileios', 'phone-sessions');
  await mkdir(project, { recursive: true }); await mkdir(path.join(config, 'sessions')); await mkdir(path.join(home, 'desktop'));
  const run = () => new Promise(resolve => execFile(process.execPath, [new URL('../scripts/native-session-switch.mjs', import.meta.url).pathname, '--restore', '--session-id', S, '--config-dir', config, '--desktop-dir', path.join(home, 'desktop')],
    { env: { PATH: process.env.PATH, HOME: home } }, (error, _out, stderr) => resolve({ code: error?.code, stderr })));
  assert.equal((await run()).code, 1);
  assert.deepEqual(await readdir(locks), []);
  await lockForPhone(S, locks);
  assert.equal((await run()).code, 1);
  assert.deepEqual(await readdir(locks), [S], 'already on the phone: stays there');
  await unlockForDesktop(S, locks);
  assert.deepEqual(await readdir(locks), []);
});

const digest = text => createHash('sha256').update(text).digest('hex');
async function switchFixture(t, extra) {
  const root = await temporary(t, 'phone-lock-notes-'), configDirectory = path.join(root, 'config'), projectDirectory = path.join(configDirectory, 'projects', '-fixture'), peerDirectory = path.join(configDirectory, 'sessions');
  await mkdir(projectDirectory, { recursive: true }); await mkdir(peerDirectory);
  const text = [{ type: 'user', uuid: id(11), parentUuid: null, message: { content: 'one' } }, { type: 'assistant', uuid: id(12), parentUuid: id(11), message: { content: 'reply one' } },
    { type: 'user', uuid: id(13), parentUuid: id(12), message: { content: 'two' } }, { type: 'assistant', uuid: id(14), parentUuid: id(13), message: { content: 'reply two' } }, ...extra].map(e => JSON.stringify(e)).join('\n');
  await writeFile(path.join(projectDirectory, `${S}.jsonl`), text);
  const indexFile = path.join(root, 'index.json');
  await writeFile(indexFile, JSON.stringify({ sessionId: `local_${id(9)}`, cliSessionId: S, lastAssistantUuid: id(14), cwd: '/fixture' }));
  return { configDirectory, projectDirectory, peerDirectory, indexFile, recoveryDirectory: path.join(root, 'recovery'), expectedSessionId: S, expectedCheckpointId: id(14), expectedRevision: digest(text), historyMode: 'continuation' };
}
const refused = parentUuid => ({ type: 'system', subtype: 'informational', uuid: id(20), parentUuid, entrypoint: 'claude-desktop', promptSubmitEnding: { ending: { kind: 'blocked_by_hook' }, promptKept: false } });

test("what Desktop records while refused does not hide the phone's last reply", async t => {
  const { readNativeContinuationEvidence } = await import('../src/native-session-inspection.mjs');
  const command = [{ type: 'user', uuid: id(21), parentUuid: id(20), isMeta: true, entrypoint: 'claude-desktop', message: { content: '<local-command-caveat>x' } },
    { type: 'user', uuid: id(22), parentUuid: id(21), entrypoint: 'claude-desktop', message: { content: '<command-name>/compact</command-name>' } },
    { type: 'system', subtype: 'local_command', uuid: id(23), parentUuid: id(22), entrypoint: 'claude-desktop', content: 'refused' }];
  assert.equal((await readNativeContinuationEvidence(await switchFixture(t, [refused(id(14)), ...command]))).checkpointId, id(14));
  // Behind an older reply, Desktop would continue without the phone's last one.
  await assert.rejects(readNativeContinuationEvidence(await switchFixture(t, [refused(id(12))])), { message: 'EXPLICIT_BRANCH_SELECTION_REQUIRED' });
  await assert.rejects(readNativeContinuationEvidence(await switchFixture(t, [{ type: 'user', uuid: id(20), parentUuid: id(14), entrypoint: 'claude-desktop', message: { content: 'a real turn' } }])), { message: 'NATIVE_TURN_UNFINISHED' });
});

test('a lost attach answer counts as on the phone; a refusal does not', async t => {
  const { attachDesktopNativeContinuation } = await import('../src/native-session-continuation.mjs');
  const input = await switchFixture(t, []);
  const attach = answer => attachDesktopNativeContinuation({ input, conversationId: id(30), relayUrl: 'https://fixture.example', relayToken: 'PRIVATE', retryDelaysMs: [], fetchImpl: async url => {
    if (!url.endsWith('continuation-state')) return answer();
    return new Response(JSON.stringify({ success: true, data: { expectedHeadMessageId: null, expectedRevision: null, providerSessionId: null, providerCheckpointId: null, owner: null } }));
  } });
  await assert.rejects(attach(() => { throw new Error('socket closed'); }), { code: 'NATIVE_RESTORE_UNAVAILABLE', mayBeOnPhone: true });
  await assert.rejects(attach(() => new Response(JSON.stringify({ success: false, error: { code: 'NATIVE_CONVERSATION_BUSY' } }), { status: 409 })), error => error.code === 'NATIVE_CONVERSATION_BUSY' && error.mayBeOnPhone === undefined);
});

test('the hook refuses a locked session from Desktop and ends the window that asked', { skip: process.platform !== 'darwin' }, async t => {
  const home = await temporary(t, 'phone-lock-hook-'), locks = path.join(home, '.leileios', 'phone-sessions'), sessions = path.join(home, '.claude', 'sessions'), transcript = path.join(home, 's.jsonl');
  await mkdir(sessions, { recursive: true });
  // Stands in for a window: registers itself like Claude does, runs the hook, stays open.
  const window = `const {writeFileSync}=require('fs'),{spawn}=require('child_process');
    writeFileSync(process.env.HOME+'/.claude/sessions/'+process.pid+'.json',JSON.stringify({pid:process.pid,sessionId:'${S}'}));
    const h=spawn('/bin/sh',['-c',"/bin/sh '${hookScript}'"],{stdio:['pipe','inherit','inherit']});
    h.stdin.end(JSON.stringify({session_id:'${S}',transcript_path:'${transcript}',prompt:'a "quoted" \\n prompt'}));
    h.on('close',()=>setTimeout(()=>{console.log('STILL OPEN');process.exit(0)},2500));`;
  const ask = entrypoint => new Promise(resolve => {
    const child = spawn(process.execPath, ['-e', window], { env: { PATH: process.env.PATH, HOME: home, CLAUDE_CODE_ENTRYPOINT: entrypoint } });
    let out = ''; child.stdout.on('data', data => { out += data; }); child.on('close', (_code, signal) => resolve({ out, signal }));
  });
  const phoneWrote = at => writeFile(transcript, JSON.stringify({ type: 'assistant', entrypoint: 'sdk-ts', timestamp: at }) + '\n');
  await phoneWrote('2020-01-01T00:00:00.000Z');
  assert.deepEqual(await ask('claude-desktop'), { out: 'STILL OPEN\n', signal: null }, 'not on the phone');
  await lockForPhone(S, locks);
  const [phone, desktop] = await Promise.all([ask('sdk-ts'), ask('claude-desktop')]);
  assert.deepEqual(phone, { out: 'STILL OPEN\n', signal: null }, "LeileiOS's own turn");
  assert.equal(JSON.parse(desktop.out).decision, 'block'); assert.equal(desktop.signal, 'SIGTERM');
  await phoneWrote('2100-01-01T00:00:00.000Z');
  assert.deepEqual(await ask('claude-desktop'), { out: '', signal: 'SIGTERM' }, 'a window older than the phone\'s turn records nothing');
  assert.ok(existsSync(path.join(locks, S)));
});
