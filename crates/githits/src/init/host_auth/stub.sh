#!/bin/sh
set -eu
agent=${0##*/}
echo "$agent $*" >> "$HOME/calls"
test "$CODEX_HOME" = "$HOME/config"
scenario=$GITHITS_STUB_CASE
if [ "$scenario" = project ]; then test "$PWD" = "$HOME"; else test "$PWD" != "$HOME"; fi
case "$*" in
  "mcp --help")
    echo login >&2
    if [ "$scenario" != unsupported ]; then echo list; fi ;;
  "mcp auth --help")
    echo 'kilo mcp auth [name]'
    if [ "$scenario" != unsupported ]; then echo 'kilo mcp auth list'; fi ;;
  "mcp list --json"|"mcp auth list")
    echo PRIVATE >&2
    if [ "$scenario" = unknown ]; then echo PRIVATE; exit; fi
    if [ "$scenario" = already ] || [ -f "$HOME/$agent.done" ]; then
      if [ "$scenario" = recheck ]; then kill -INT "$PPID"; exec /bin/sleep 5; fi
      state=o_auth
      status=authenticated
    else
      state=not_logged_in
      status='not authenticated'
    fi
    if [ "$agent" = codex ]; then
      echo '[{"name":"githits","enabled":true,"transport":{"type":"streamable_http","url":"https://mcp.githits.com"},"auth_status":"'"$state"'"}]'
    else
      echo "GitHits $status"
      echo 'https://mcp.githits.com'
    fi ;;
  "mcp login githits"|"mcp auth GitHits")
    /bin/stty -echo
    if [ "$agent" = codex ]; then
      case "$scenario" in
        interrupt) exit 130 ;;
        signal) kill -INT "$PPID"; kill -TERM "$$" ;;
        handled) kill -INT "$PPID"; exit 1 ;;
        stale) exit 0 ;;
      esac
    fi
    : > "$HOME/$agent.done"
    if [ "$scenario" = failed ] && [ "$agent" = codex ]; then exit 1; fi ;;
  *) exit 2 ;;
esac
