/** What Claude Code writes when a window refuses a prompt or runs a command of
 * its own (/compact refused, /context): a record on the chain that nobody said
 * to Claude. A real turn always has other records behind it. */
export function isDesktopWindowNote(entry) {
  if (!entry || entry.entrypoint === 'sdk-ts') return false;
  if (entry.type === 'system') return entry.subtype === 'local_command'
    || (entry.subtype === 'informational' && entry.promptSubmitEnding?.promptKept === false
      && entry.promptSubmitEnding.ending?.kind === 'blocked_by_hook');
  const content = entry.message?.content;
  return entry.type === 'user' && typeof content === 'string'
    && (content.startsWith('<command-name>') || (entry.isMeta === true && content.startsWith('<local-command-caveat>')));
}
