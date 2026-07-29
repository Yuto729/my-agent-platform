#!/usr/bin/env bash
# Used as GIT_ASKPASS for any `git` command the model runs itself via the Bash tool, so a
# configured GITHUB_TOKEN authenticates git's HTTPS operations without the token ever
# appearing in a command the model writes or in tool_use/tool_result logs. Paired with
# gitconfig (credential.https://github.com.username=x-access-token), so this only ever needs
# to answer the "Password for ..." prompt.
set -euo pipefail
echo "${GITHUB_TOKEN:-}"
