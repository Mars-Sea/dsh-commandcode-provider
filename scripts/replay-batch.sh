#!/bin/bash
# Replay a batch of stored sessions and report which ones fail.
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1
if [ -z "${COMMANDCODE_API_KEY:-}" ]; then
  CREDENTIALS_FILE="${DSH_CREDENTIALS_FILE:-$HOME/.dsh/.credentials.yaml}"
  COMMANDCODE_API_KEY=$(python3 -c '
import sys, yaml
d = yaml.safe_load(open(sys.argv[1]))
print(d["refs"]["COMMANDCODE_API_KEY"])
' "$CREDENTIALS_FILE") || exit 1
  export COMMANDCODE_API_KEY
fi
for f in "$@"; do
  name=$(basename "$(dirname "$f")")
  out=$(REPLAY_MAX_TOKENS=1024 REPLAY_SESSION_ID="$name" REPLAY_TRACE=/tmp/replay-trace.jsonl \
    node --import tsx scripts/replay-session.mjs "$f" 2>&1)
  status=$(echo "$out" | grep -E "^outcome:" | head -1)
  hist=$(echo "$out" | grep -E "^history:" | head -1)
  echo "$name | $status | $hist"
done
