import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { probeNativeProcessStart, readNativePeerRecords } from './native-session-activity.mjs';

const fail = code => Object.assign(new Error(code), { code });
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const PHONE_LOCK_HOOK = 'leileios-phone-lock.sh';
export const PHONE_LOCK_EVENTS = ['UserPromptSubmit', 'PreCompact'];

/** One empty file per session that is on the phone. The hook refuses Desktop's
 * prompts for these; LeileiOS's own turns pass. */
export const phoneLockDirectory = (home = homedir()) => path.join(home, '.leileios', 'phone-sessions');

function lockFile(directory, sessionId) {
  const id = String(sessionId).toLowerCase();
  if (!uuid.test(id)) throw fail('INVALID_SESSION_ID');
  return path.join(directory, id);
}

/** Returns whether this call created the lock. */
export async function lockForPhone(sessionId, directory = phoneLockDirectory()) {
  const file = lockFile(directory, sessionId);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try { await writeFile(file, '', { flag: 'wx', mode: 0o600 }); return true; }
  catch (error) { if (error.code === 'EEXIST') return false; throw error; }
}

export async function unlockForDesktop(sessionId, directory = phoneLockDirectory()) {
  await rm(lockFile(directory, sessionId), { force: true });
}

/** Without the hook nothing stops a running Desktop from writing to a session
 * the phone continues, so Desktop then still has to be quit. */
export function phoneLockInstalled(configDirectory = path.join(homedir(), '.claude')) {
  try {
    const script = path.join(configDirectory, PHONE_LOCK_HOOK);
    const { hooks, disableAllHooks } = JSON.parse(readFileSync(path.join(configDirectory, 'settings.json'), 'utf8'));
    return existsSync(script) && disableAllHooks !== true && PHONE_LOCK_EVENTS.every(event => hooks?.[event]?.some(group =>
      (group.matcher === undefined || group.matcher === '') && group.hooks?.some(hook => hook.type === 'command' && hook.command?.includes(script))));
  } catch { return false; }
}

/** Ends the idle Claude process behind one Desktop window. Desktop starts a new
 * one from the whole transcript when the window is used again. A process that
 * kept running would not see what the phone adds, and would write past it. */
export async function closeDesktopWindow(peerDirectory, sessionId, { probeProcessStart = probeNativeProcessStart,
  terminate = pid => process.kill(pid, 'SIGTERM'), sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), attempts = 100 } = {}) {
  const peers = async () => {
    // Any Claude process may remove its own record while the directory is read.
    for (let index = 0; ; index++) {
      try { return await readNativePeerRecords(peerDirectory); }
      catch (error) { if (error.reason || index >= 4) throw fail(error.reason ?? 'NATIVE_OWNER_FILES_UNAVAILABLE'); await sleep(20); }
    }
  };
  const windows = async () => (await peers()).filter(record => record.entrypoint === 'claude-desktop' && String(record.sessionId).toLowerCase() === sessionId.toLowerCase());
  const open = await windows();
  for (const record of open) {
    let started;
    try { started = await probeProcessStart(record.pid); } catch { throw fail('NATIVE_OWNER_PROBE_FAILED'); }
    if (record.pidDomain !== 'darwin' || !record.procStart || started !== record.procStart) throw fail('NATIVE_OWNER_IDENTITY_UNCONFIRMED');
    if (record.status !== 'idle') throw fail('NATIVE_DESKTOP_WINDOW_BUSY');
  }
  for (const record of open) terminate(record.pid);
  const ended = new Set(open.map(record => record.pid));
  for (let index = 0; (await windows()).some(record => ended.has(record.pid)); index++) {
    if (index >= attempts) throw fail('NATIVE_SESSION_STILL_OPEN');
    await sleep(100);
  }
  return open.length;
}
