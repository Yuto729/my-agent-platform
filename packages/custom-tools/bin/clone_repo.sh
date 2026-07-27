#!/usr/bin/env bash
set -euo pipefail

REPO="${ARG_REPO:?repo is required, e.g. octocat/hello-world}"
if [[ ! "$REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]; then
  echo "invalid repo format: '$REPO' (expected owner/name)" >&2
  exit 1
fi

DEST_ROOT="${CLONE_ROOT:-/tmp/repos}"
DEST="$DEST_ROOT/$REPO"

if [ -d "$DEST/.git" ]; then
  echo "already cloned at $DEST"
  exit 0
fi

mkdir -p "$(dirname "$DEST")"

if [ -n "${CLONE_REMOTE_URL:-}" ]; then
  # Test-only escape hatch: clone from an arbitrary local/remote URL, skipping GitHub auth
  # entirely. CLONE_REMOTE_URL is never a model-controlled parameter (see functions.yaml).
  git clone --depth 1 -q "$CLONE_REMOTE_URL" "$DEST"
  echo "cloned to $DEST"
  exit 0
fi

: "${GITHUB_TOKEN:?GITHUB_TOKEN is not set}"

# GIT_ASKPASS keeps the token out of argv and out of git's own error output, both of
# which end up in this platform's tool_result logs (see docs/architecture.md logging policy).
ASKPASS_SCRIPT="$(mktemp)"
trap 'rm -f "$ASKPASS_SCRIPT"' EXIT
cat > "$ASKPASS_SCRIPT" <<'ASKPASS'
#!/usr/bin/env bash
echo "$GITHUB_TOKEN"
ASKPASS
chmod +x "$ASKPASS_SCRIPT"

GIT_ASKPASS="$ASKPASS_SCRIPT" GIT_TERMINAL_PROMPT=0 \
  git clone --depth 1 -q "https://x-access-token@github.com/${REPO}.git" "$DEST"

echo "cloned to $DEST"
