#!/bin/sh
# Claude Code hook (UserPromptSubmit, PreCompact): a session that is on the
# phone refuses new input from Desktop until it is switched back.
# LeileiOS's own turns run as sdk-ts and always pass.
[ "${CLAUDE_CODE_ENTRYPOINT:-}" = sdk-ts ] && exit 0
locks="$HOME/.leileios/phone-sessions"
[ -d "$locks" ] || exit 0
input=$(/bin/cat)
field() { printf '%s' "$input" | /usr/bin/sed -nE "s/.*\"$1\" ?: ?\"([^\"]*)\".*/\\1/p" | /usr/bin/head -n 1; }
session=$(field session_id | /usr/bin/tr 'A-F' 'a-f')
case "$session" in ''|*[!0-9a-f-]*) exit 0 ;; esac
[ -e "$locks/$session" ] || exit 0

# This window's Claude has read the conversation only up to its own start.
pid=$PPID
window=
for _ in 1 2 3; do
  record="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/sessions/$pid.json"
  if [ -f "$record" ] && /usr/bin/grep -qi "\"sessionId\" *: *\"$session\"" "$record"; then window=$pid; break; fi
  pid=$(/bin/ps -o ppid= -p "$pid" | /usr/bin/tr -d ' ')
  [ -n "$pid" ] && [ "$pid" -gt 1 ] || break
done
if [ -n "$window" ]; then
  # The phone has written since: even the refusal would be recorded in the wrong
  # place, so end the window before it writes anything.
  started=$(LC_ALL=C TZ=UTC /bin/ps -o lstart= -p "$window" | LC_ALL=C TZ=UTC /usr/bin/xargs -I{} /bin/date -j -f '%a %b %e %T %Y' '{}' '+%Y-%m-%dT%H:%M:%S' 2>/dev/null)
  phone=$(/usr/bin/tail -n 200 "$(field transcript_path)" 2>/dev/null | /usr/bin/grep '"entrypoint":"sdk-ts"' | /usr/bin/tail -n 1 | /usr/bin/sed -nE 's/.*"timestamp":"([0-9T:-]{19}).*/\1/p')
  if [ -n "$started" ] && [ -n "$phone" ] && [ "$(printf '%s\n%s\n' "$started" "$phone" | /usr/bin/sort | /usr/bin/head -n 1)" = "$started" ]; then
    /bin/kill -TERM "$window"
    for _ in 1 2 3; do /bin/sleep 1; /bin/kill -0 "$window" 2>/dev/null || exit 0; done
  fi
fi
printf '%s\n' '{"decision":"block","reason":"这个对话现在在手机上。要在这里继续，先在终端运行：bash ~/Documents/Codex/leileios-switch.command desktop"}'
# Left running, it would later write past what the phone adds. Desktop starts a
# new one, which reads everything, when the window is used again.
if [ -n "$window" ]; then ( /bin/sleep 1; /bin/kill -TERM "$window" ) </dev/null >/dev/null 2>&1 & fi
exit 0
