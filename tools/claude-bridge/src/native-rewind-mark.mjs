import { appendFile, access, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

/** Whether the last rewind on record leaves this checkpoint out of the view
 * Claude Code resumes. Records written after a rewind start a branch of their
 * own, and Claude Code then shows that one. */
export function hiddenByRewind(entries, chainEntries, checkpointId) {
  const cut = entries.findLastIndex(entry => entry?.type === "last-prompt" && entry.rewound === true);
  if (cut < 0 || chainEntries(entries.slice(cut + 1)).length > 0) return false;
  const parents = new Map(chainEntries(entries).map(entry => [entry.uuid, entry.parentUuid]));
  let id = entries.findLast(entry => entry?.type === "last-prompt" && typeof entry.leafUuid === "string")?.leafUuid;
  for (const seen = new Set(); id && id !== checkpointId && !seen.has(id); id = parents.get(id)) seen.add(id);
  return id !== checkpointId;
}

/** Points the transcript at one of its own records again, the way Claude Code
 * does. Nothing already in the file changes. */
export async function pointAtRecord({ sessionId, leafUuid, environment }) {
  const projects = join(environment.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "projects");
  const files = [];
  for (const name of await readdir(projects)) {
    const file = join(projects, name, `${sessionId}.jsonl`);
    if (await access(file).then(() => true, () => false)) files.push(file);
  }
  if (files.length !== 1) throw new Error("The session's transcript is not in exactly one place.");
  await appendFile(files[0], `${JSON.stringify({ type: "last-prompt", leafUuid, sessionId })}\n`);
}

/** Asks Claude Code itself to take back everything from one prompt on. It
 * records that in the transcript, and Desktop then hides those messages;
 * resuming at an earlier checkpoint alone leaves them on its screen. The short
 * process sends no prompt. Returns false when the mark was not written: the
 * rewind itself does not depend on it. */
export async function markNativeRewind({ queryImpl, sessionId, targetId, lastId, cwd, environment, timeoutMs = 8_000 }) {
  let query, stop, timer;
  const ended = new Promise(resolve => { stop = resolve; });
  const deadline = new Promise(resolve => { timer = setTimeout(() => resolve(null), timeoutMs); });
  try {
    query = queryImpl({
      prompt: (async function* () { await ended; })(),
      options: { cwd, resume: sessionId, settingSources: [], tools: [], mcpServers: {}, strictMcpConfig: true,
        // Neither a due task nor a hook of hers may run in this process.
        env: { ...environment, CLAUDE_CODE_DISABLE_CRON: '1' }, settings: { disableAllHooks: true } },
    });
    if (typeof query?.request !== 'function') return false;
    const drained = (async () => { for await (const _ of query) { /* start-up messages only */ } })().catch(() => {});
    const answer = await Promise.race([deadline, drained.then(() => null),
      query.request({ subtype: 'rewind_conversation', target_message_uuid: targetId, last_seen_user_message_uuid: lastId })]);
    stop();
    query.close();
    // The next process may only start once this one has stopped writing.
    await Promise.race([deadline, drained]);
    return answer?.response?.rewound === true;
  } catch { return false; }
  finally {
    clearTimeout(timer);
    stop();
    try { query?.close?.(); } catch { /* already closed */ }
  }
}
