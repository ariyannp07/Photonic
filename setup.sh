#!/usr/bin/env bash
#
# Photonic — one-time setup.
#
#   ./setup.sh
#
# Checks you have what you need, installs everything into this folder, and
# builds the interface. Nothing is installed system-wide: it all lives in
# .venv/ and frontend/node_modules/ here, and deleting this folder removes
# every trace.

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$HERE"

bold=$'\033[1m'; green=$'\033[32m'; yellow=$'\033[33m'; red=$'\033[31m'; off=$'\033[0m'
say()  { printf '%s\n' "$*"; }
ok()   { printf '  %s✓%s %s\n' "$green" "$off" "$*"; }
warn() { printf '  %s!%s %s\n' "$yellow" "$off" "$*"; }
die()  { printf '\n%sCannot continue:%s %s\n\n' "$red" "$off" "$*" >&2; exit 1; }

say ""
say "${bold}Photonic setup${off}"
say ""

# ----------------------------------------------------------------- prequisites

say "Checking what you have…"

if ! command -v python3 >/dev/null 2>&1; then
  die "Python 3 is not installed.
  Install it from https://www.python.org/downloads/ (or 'brew install python@3.12'),
  then run ./setup.sh again."
fi

PY_VERSION="$(python3 -c 'import sys; print("%d.%d" % sys.version_info[:2])')"
PY_OK="$(python3 -c 'import sys; print(1 if sys.version_info[:2] >= (3, 11) else 0)')"
if [[ "$PY_OK" != "1" ]]; then
  die "Python $PY_VERSION is too old — Photonic needs 3.11 or newer.
  Install a newer Python from https://www.python.org/downloads/ and run ./setup.sh again."
fi
ok "Python $PY_VERSION"

if ! command -v node >/dev/null 2>&1; then
  die "Node.js is not installed — it is needed once, to build the interface.
  Install it from https://nodejs.org (the LTS button), then run ./setup.sh again."
fi
NODE_MAJOR="$(node -v | sed 's/v\([0-9]*\).*/\1/')"
if (( NODE_MAJOR < 20 )); then
  die "Node $(node -v) is too old — Photonic needs 20 or newer.
  Update from https://nodejs.org and run ./setup.sh again."
fi
ok "Node $(node -v)"

# The chat feature shells out to the Claude Code CLI. Everything else works
# without it, so this is a warning rather than a failure.
CLAUDE_READY=0
if command -v claude >/dev/null 2>&1; then
  ok "Claude Code CLI ($(claude --version 2>/dev/null | head -1))"
  CLAUDE_READY=1
else
  warn "Claude Code CLI not found — everything works except the chat box."
  warn "  To add it later:  npm install -g @anthropic-ai/claude-code && claude auth login"
fi

# ------------------------------------------------------------------- install

say ""
say "Installing (a few minutes the first time)…"

if [[ ! -x ".venv/bin/python" ]]; then
  python3 -m venv .venv
fi
ok "Python environment in .venv/"

# rawpy ships prebuilt wheels for macOS and most Linux; if pip has to build
# LibRaw from source the error is inscrutable, so say what it means.
if ! ./.venv/bin/python -m pip install --quiet --upgrade pip; then
  die "Could not update pip inside .venv."
fi
if ! ./.venv/bin/python -m pip install --quiet -e "./backend[dev]"; then
  die "Installing the Python packages failed.
  The usual cause is 'rawpy', which needs LibRaw.
    macOS:   brew install libraw
    Ubuntu:  sudo apt install libraw-dev
  Then run ./setup.sh again."
fi
ok "Python packages"

(cd frontend && npm install --silent)
ok "Interface packages"

(cd frontend && npm run build >/dev/null)
ok "Interface built"

chmod +x photonic

# --------------------------------------------------------------------- done

say ""
say "${bold}${green}Ready.${off}"
say ""
say "  Point it at a folder of photos:"
say ""
say "      ./photonic ~/Pictures/YourPhotos"
say ""
say "  Next time, ./photonic on its own reopens that folder."
say ""
if [[ "$CLAUDE_READY" == "0" ]]; then
  say "  ${yellow}The chat box needs the Claude Code CLI — see 'Chat' in the README.${off}"
  say ""
fi
