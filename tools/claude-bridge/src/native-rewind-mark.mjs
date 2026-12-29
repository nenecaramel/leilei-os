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
