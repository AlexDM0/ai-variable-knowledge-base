#!/usr/bin/env bash
# setup.sh — install/verify the vkb tooling (corpus-independent).
#
#   1. Bun ≥ 1.2 (offers the official installer)
#   2. `bun install` (the React the page `vkb open` serves is built from), then `bun link` so the
#      global `vkb` command works everywhere (incl. PATH check)
#   3. Python 3 + the shared venv (.venv) with python-pptx / python-docx / extract-msg / openpyxl
#      / pymupdf / pillow (the last two for the picture crops)
#   4. pdftotext (poppler) for PDF extraction
#   5. llama-server (llama.cpp) for dense retrieval, and — once it is there — the offer to download
#      the default embedding model into ~/.vkb/models/. OPTIONAL, and the only step that never
#      exits: `embedding_model` is `none` by default, so a corpus without it behaves exactly as
#      it always has and `vkb search --hybrid` simply answers lexically and says so.
#   6. Shell completion for zsh/bash (offered, not forced — it adds a line to your rc file)
#
# The Windows equivalent is setup.ps1; the two must stay in step, except for step 6 —
# `vkb completion` generates zsh and bash scripts only, so PowerShell has nothing to install.
# Working-directory setup (paths, config, CLAUDE.md, and the Claude skill and batch agent linked
# into the working directory's own .claude/) is handled by `vkb init`.
# Usage: ./setup.sh [--instruct-only]
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INSTRUCT_ONLY=0
FROM_INIT=0   # invoked by `vkb init`, which continues on its own — no closing instructions
for argument in "$@"; do
  case "$argument" in
    --instruct-only) INSTRUCT_ONLY=1 ;;
    --from-init) FROM_INIT=1 ;;
  esac
done

ok()   { printf "  \033[32m✔\033[0m %s\n" "$1"; }
warn() { printf "  \033[33m•\033[0m %s\n" "$1"; }
fail() { printf "  \033[31m✘\033[0m %s\n" "$1"; }
step() { printf "\n\033[1m%s\033[0m\n" "$1"; }

# offer "prompt" → 0 to proceed. In --instruct-only mode always declines.
offer() {
  [[ "$INSTRUCT_ONLY" == "1" ]] && return 1
  local answer
  read -r -p "  $1 [y/N] " answer
  [[ "$answer" == "y" || "$answer" == "Y" ]]
}

step "1/6 Bun"
export PATH="$HOME/.bun/bin:$PATH"
if command -v bun >/dev/null 2>&1; then
  BUN_VERSION="$(bun --version)"
  ok "bun $BUN_VERSION found ($(command -v bun))"
  if [[ "$(printf '%s\n' "1.2.0" "$BUN_VERSION" | sort -V | head -1)" != "1.2.0" ]]; then
    warn "bun ≥ 1.2 is recommended (you have $BUN_VERSION) — consider: bun upgrade"
  fi
else
  fail "bun not found"
  if offer "Install Bun now via the official installer (curl -fsSL https://bun.sh/install | bash)?"; then
    curl -fsSL https://bun.sh/install | bash
    export PATH="$HOME/.bun/bin:$PATH"
    command -v bun >/dev/null 2>&1 || { fail "bun still not found after install — open a new terminal and re-run ./setup.sh"; exit 1; }
    ok "bun $(bun --version) installed"
  else
    fail "Bun is required. Install it from https://bun.sh and re-run ./setup.sh"
    exit 1
  fi
fi

step "2/6 Dependencies and the global vkb command (bun install, bun link)"
# The page `vkb open` serves is built from React, which lives in node_modules like any dependency:
# without it `vkb open` cannot build its page, and `vkb init`'s label-first flow stops there. Run on
# every setup, so a checkout brought up to date with `git pull` gets what it now needs.
if ( cd "$HERE" && bun install >/dev/null 2>&1 ); then
  ok "dependencies installed (bun install in $HERE)"
else
  fail "bun install failed — run it yourself in $HERE; vkb open cannot build its page without it"
fi
if ! ( cd "$HERE" && bun link >/dev/null 2>&1 ); then
  warn "bun link failed — you can still run: bun \"$HERE/vkb.ts\" <command>"
fi
if command -v vkb >/dev/null 2>&1; then
  ok "vkb is on your PATH ($(command -v vkb))"
else
  warn "vkb linked, but ~/.bun/bin is not on your PATH in this shell"
  SHELL_RC="$HOME/.zshrc"; [[ "${SHELL:-}" == */bash ]] && SHELL_RC="$HOME/.bashrc"
  if ! grep -qs '\.bun/bin' "$SHELL_RC" 2>/dev/null; then
    if offer "Add 'export PATH=\"\$HOME/.bun/bin:\$PATH\"' to $SHELL_RC?"; then
      printf '\nexport PATH="$HOME/.bun/bin:$PATH"\n' >> "$SHELL_RC"
      ok "Added to $SHELL_RC — takes effect in new terminals"
    else
      warn "Then use: bun \"$HERE/vkb.ts\" <command>, or add ~/.bun/bin to PATH yourself"
    fi
  else
    ok "$SHELL_RC already exports ~/.bun/bin — open a new terminal to pick it up"
  fi
fi

step "3/6 Python venv + extraction libraries"
if ! command -v python3 >/dev/null 2>&1; then
  fail "python3 not found — install Python 3 (e.g. 'brew install python') and re-run ./setup.sh"
  exit 1
fi
VENV_PY="$HERE/.venv/bin/python"
if [[ ! -x "$VENV_PY" ]]; then
  warn "vkb venv missing at $HERE/.venv"
  if offer "Create it now (python3 -m venv + pip install python-pptx python-docx extract-msg openpyxl pymupdf pillow)?"; then
    python3 -m venv "$HERE/.venv"
    "$VENV_PY" -m pip install --quiet python-pptx python-docx extract-msg openpyxl pymupdf pillow
  else
    fail "The venv is required for extraction (sync/extract). Create it with:"
    fail "  python3 -m venv \"$HERE/.venv\" && \"$VENV_PY\" -m pip install python-pptx python-docx extract-msg openpyxl pymupdf pillow"
    exit 1
  fi
fi
if "$VENV_PY" -c "import pptx, docx, extract_msg, openpyxl, pymupdf, PIL" >/dev/null 2>&1; then
  ok "venv OK: $VENV_PY (python-pptx, python-docx, extract-msg, openpyxl, pymupdf, pillow)"
else
  warn "venv exists but libraries are missing"
  if offer "Install them now (pip install python-pptx python-docx extract-msg openpyxl pymupdf pillow)?"; then
    "$VENV_PY" -m pip install --quiet python-pptx python-docx extract-msg openpyxl pymupdf pillow
    "$VENV_PY" -c "import pptx, docx, extract_msg, openpyxl, pymupdf, PIL"
    ok "libraries installed"
  else
    fail "Extraction needs these libraries. Install with:"
    fail "  \"$VENV_PY\" -m pip install python-pptx python-docx extract-msg openpyxl pymupdf pillow"
    exit 1
  fi
fi

step "4/6 pdftotext (poppler)"
if command -v pdftotext >/dev/null 2>&1; then
  ok "pdftotext found ($(command -v pdftotext))"
else
  fail "pdftotext not found — PDF extraction would silently miss every PDF"
  if command -v brew >/dev/null 2>&1 && offer "Install poppler via Homebrew now (brew install poppler)?"; then
    brew install poppler
    command -v pdftotext >/dev/null 2>&1 || { fail "pdftotext still not found after install"; exit 1; }
    ok "poppler installed"
  else
    fail "pdftotext is required. Install it (macOS: brew install poppler; Linux: apt install poppler-utils) and re-run ./setup.sh"
    exit 1
  fi
fi

step "5/6 llama-server (llama.cpp) — optional, for dense retrieval"
# The one step here that NEVER exits. Every other tool above is required: without pdftotext a PDF
# is silently missed, which is a corpus that lies about itself. Dense retrieval is opt-in per
# corpus (`embedding_model`, `none` by default), so a machine without llama-server has a vkb that
# behaves exactly as it always has — `vkb search --hybrid` answers lexically, says so on one line,
# and exits 0. Failing setup over it would make an optional feature a required install.
# The model is offered here rather than left to `vkb embed install` for one reason: it is machine
# state, not corpus state — one GGUF in ~/.vkb/models/ serves every corpus on this device — so the
# machine-wide script is where it belongs, and `vkb embed install` needs no working directory for
# exactly that reason. `vkb init` asks the per-corpus question (whether to switch dense retrieval on)
# only when both halves are already here, so the download offered here is what makes that question
# answerable at all.
DEFAULT_EMBEDDING_MODEL_ID="qwen3-embedding-0.6b"
DEFAULT_EMBEDDING_MODEL_FILE="${VKB_HOME:-$HOME/.vkb}/models/Qwen3-Embedding-0.6B-Q8_0.gguf"
if command -v llama-server >/dev/null 2>&1; then
  ok "llama-server found ($(command -v llama-server))"
else
  warn "llama-server not found — dense retrieval (\`vkb search --hybrid\`, \`vkb coverage --hybrid\`) will be unavailable"
  if command -v brew >/dev/null 2>&1 && offer "Install llama.cpp via Homebrew now (brew install llama.cpp)?"; then
    brew install llama.cpp
    if command -v llama-server >/dev/null 2>&1; then
      ok "llama.cpp installed"
    else
      warn "llama-server still not found after install; open a new terminal, then: vkb embed status"
    fi
  else
    warn "Skipped. Everything else works without it; run 'vkb embed status' later to see what is missing and how to install it."
  fi
fi
if command -v llama-server >/dev/null 2>&1; then
  if [[ -f "$DEFAULT_EMBEDDING_MODEL_FILE" ]]; then
    ok "embedding model $DEFAULT_EMBEDDING_MODEL_ID is already installed ($DEFAULT_EMBEDDING_MODEL_FILE)"
  elif offer "Download the default embedding model $DEFAULT_EMBEDDING_MODEL_ID now (639 MB, into ~/.vkb/models/)?"; then
    # Never fatal: a download that fails leaves a machine with no model, which is the state this
    # step started in, and the command below is the one that retries it.
    if bun "$HERE/vkb.ts" embed install "$DEFAULT_EMBEDDING_MODEL_ID"; then
      ok "embedding model $DEFAULT_EMBEDDING_MODEL_ID installed"
    else
      warn "The model download did not complete — retry it later with: vkb embed install $DEFAULT_EMBEDDING_MODEL_ID"
    fi
  else
    warn "No embedding model downloaded — install it later with: vkb embed install $DEFAULT_EMBEDDING_MODEL_ID"
  fi
fi

step "6/6 Shell completion (optional)"
# Static completion for commands, subcommands and options: `vkb completion install` writes the
# script to ~/.vkb/completions/ and adds one source line to the rc file. Offered rather than done,
# because it edits a file the user owns; `vkb update` later refreshes the script but never
# installs it by itself.
COMPLETION_SHELL=""
case "${SHELL:-}" in
  */zsh)  COMPLETION_SHELL="zsh" ;;
  */bash) COMPLETION_SHELL="bash" ;;
esac
if [[ -z "$COMPLETION_SHELL" ]]; then
  warn "No completion for ${SHELL:-your shell} — vkb ships zsh and bash scripts only"
elif [[ -f "$HOME/.vkb/completions/vkb.$COMPLETION_SHELL" ]]; then
  bun "$HERE/vkb.ts" completion install "$COMPLETION_SHELL" >/dev/null
  ok "$COMPLETION_SHELL completion is installed and up to date"
elif [[ "$INSTRUCT_ONLY" == "1" ]]; then
  warn "Would install $COMPLETION_SHELL completion (vkb completion install)"
elif offer "Install $COMPLETION_SHELL tab-completion for vkb (writes ~/.vkb/completions/ and one line in your rc file)?"; then
  bun "$HERE/vkb.ts" completion install "$COMPLETION_SHELL"
  ok "Completion installed — open a new terminal to pick it up"
else
  warn "Skipped — install it later with: vkb completion install"
fi

if [[ "$FROM_INIT" == "1" ]]; then
  printf "\n\033[1mTooling ready.\033[0m\n"
else
  printf "\n\033[1mTooling ready.\033[0m Next:  vkb init   (set up a working directory)\n"
fi
