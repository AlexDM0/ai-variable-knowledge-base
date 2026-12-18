#!/bin/bash
# Syntax-check a Claude Code Workflow script.
#
#   ./check-workflow-syntax.sh path/to/some.workflow.js
#
# WHY THIS IS NOT JUST `node --check`. A Workflow script is neither ESM nor CJS: the runtime allows
# top-level `await` (legal only in a module) AND top-level `return` (legal only in a CommonJS
# wrapper), so `node --check` rejects every workflow script whichever mode it picks — and rejects a
# correct one exactly as loudly as a broken one. Wrapping the body in an async function makes both
# legal at once, which is the shape the runtime evaluates these scripts in anyway.
#
# WHAT THIS IS FOR. The shipped `process-batch.workflow.js` is compiled AND run against fakes by
# `lib/ProcessBatchWorkflow.spec.ts`, which catches strictly more than this does — use `bun test`
# for that one. This script is for the fan-outs SKILL.md tells you to write by hand, which have no
# test, and for checking an edit without a bun toolchain in reach.
#
# WHAT IT STILL MISSES. It parses; it does not evaluate. Two mistakes this file used to warn about
# are in fact CAUGHT, and are listed here so nobody distrusts a clean run over them: an unescaped
# backtick inside a template literal ends the literal early and the prose after it parses as code
# (`SyntaxError: Unexpected identifier`), and an empty interpolation `${}` is an empty expression
# (`SyntaxError: Unexpected token '}'`). Both exit 1.
#
# The genuine blind spot is a MISSPELLED interpolation — `${workignDirectory}`, or
# `${batch.documnets.length}`. That is syntactically perfect: the parser has no idea the name is
# wrong, so this reports `syntax OK` and the mistake surfaces only when the script runs, as a
# ReferenceError or as the literal text `undefined` reaching an agent inside a rule, silently. Only
# running the script and asserting on the rendered prompts finds those, which is what the test
# file's "interpolate every placeholder" cases do.
set -euo pipefail

if [ $# -ne 1 ]; then
  echo "usage: $(basename "$0") <workflow-script.js>" >&2
  exit 2
fi

sourcePath="$1"
if [ ! -f "$sourcePath" ]; then
  echo "no such file: $sourcePath" >&2
  exit 2
fi

# A temp file, not a sibling of the script: this directory is what every working directory's
# `.claude/skills/vkb` links to, and leaving a scratch .cjs in there means shipping it with the skill.
#
# A DIRECTORY, not `mktemp` plus a suffix. `mktemp -t name` returns `…/name.XXXXXX`; appending `.cjs`
# to that names a *different*, non-existent path, so the trap deleted the empty file mktemp made and
# left the real wrapper behind — ten runs, ten leaked files. Owning a private directory also means
# the `.cjs` path is inside a 0700 directory rather than a predictable name anyone could pre-create.
# INT and TERM as well as EXIT, because a Ctrl-C during `node --check` otherwise leaks the lot.
temporaryDirectory="$(mktemp -d -t vkb-workflow-syntax-check)"
wrappedScriptPath="$temporaryDirectory/wrapped.cjs"
trap 'rm -rf "$temporaryDirectory"' EXIT INT TERM

{
  echo "async function workflowBody() {"
  # `export const meta` is module syntax, illegal inside a function. The runtime reads that block
  # separately from the body, so dropping the keyword checks what the runtime actually evaluates.
  sed 's/^export const meta/const meta/' "$sourcePath"
  echo "}"
} > "$wrappedScriptPath"

node --check "$wrappedScriptPath"
echo "syntax OK: $sourcePath"
