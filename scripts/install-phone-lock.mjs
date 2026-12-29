// Installs the hook that keeps Desktop from writing to a session that is on the
// phone. Unrelated settings and hooks are kept. Undo: `remove`.
import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { PHONE_LOCK_EVENTS, PHONE_LOCK_HOOK } from '../tools/claude-bridge/src/native-session-phone-lock.mjs';

export async function configurePhoneLock({ claudeHome = path.join(homedir(), '.claude'), remove = false } = {}) {
  const settingsFile = path.join(claudeHome, 'settings.json'), script = path.join(claudeHome, PHONE_LOCK_HOOK);
  let settings = {}, mode = 0o600;
  try { settings = JSON.parse(await fs.readFile(settingsFile, 'utf8')); mode = (await fs.stat(settingsFile)).mode & 0o777; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const hooks = { ...settings.hooks };
  for (const event of PHONE_LOCK_EVENTS) {
    const kept = (hooks[event] ?? []).flatMap(group => {
      const others = group.hooks.filter(hook => !hook.command?.includes(PHONE_LOCK_HOOK));
      return others.length === group.hooks.length ? [group] : others.length ? [{ ...group, hooks: others }] : [];
    });
    hooks[event] = remove ? kept : [...kept, { hooks: [{ type: 'command', command: `/bin/sh '${script.replaceAll("'", "'\\''")}'`, timeout: 10 }] }];
    if (!hooks[event].length) delete hooks[event];
  }
  if (!remove) {
    await fs.copyFile(fileURLToPath(new URL(PHONE_LOCK_HOOK, import.meta.url)), script);
    await fs.chmod(script, 0o700);
  }
  const temporary = `${settingsFile}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, JSON.stringify({ ...settings, hooks }, null, 2) + '\n', { mode, flag: 'wx' });
    await fs.rename(temporary, settingsFile);
  } finally { await fs.rm(temporary, { force: true }); }
  if (remove) await fs.rm(script, { force: true });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const remove = process.argv[2] === 'remove';
  await configurePhoneLock({ remove });
  console.log(remove ? 'Phone lock removed; Desktop has to be quit again before switching to LeileiOS.' : 'Phone lock installed.');
}
