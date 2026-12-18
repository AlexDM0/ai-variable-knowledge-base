#!/usr/bin/env python3
"""Measure what the batch pipeline's document agents cost, from Claude Code's own transcripts.

Reads the subagent transcripts under
``~/.claude/projects/<project slug>/<session>/subagents/**/agent-<id>.jsonl`` (with their
``.meta.json`` sidecars), keeps the batch pipeline's agents, and reports per phase: API turns, tool
calls, tokens by kind, cost-weighted tokens, context size, wall time, rendered pages opened, and
whether the restricted ``vkb-document`` agent was used.

The transcript writes several lines per API response, each with a usage snapshot, so usage is kept
per ``message.id`` with the largest ``output_tokens`` seen. An agent's self-reported ``turnsUsed``
is shown beside the measured count, never instead of it.

    python3 py/measure_batch_runs.py --corpus <working directory> [--since YYYY-MM-DD] [--json]

``--corpus`` defaults to the current directory. Standard library only; a developer tool.
"""

from __future__ import annotations

import argparse
import datetime
import glob
import json
import os
import statistics
import sys

# The first sentence of the card prompt in skill/process-batch.workflow.js, pinned by
# lib/ProcessBatchWorkflow.spec.ts.
CARD_PROMPT_MARKER = "Write the summary card for ONE document"
# The retired verify prompt's first sentence, kept so older transcripts still classify.
VERIFY_PROMPT_MARKER = "Adversarially verify a card that another agent just wrote"
PROMPT_MARKERS = (CARD_PROMPT_MARKER, VERIFY_PROMPT_MARKER)
# Every batch prompt opens with this sentence; a transcript merely quoting a marker does not.
BATCH_PROMPT_MARKER = "You are working inside the vkb working directory"

# How much of a transcript's head is read to classify it; batch prompts embed packets of up to 200 KB.
CLASSIFICATION_PREFIX_BYTES = 300_000

# Price multipliers relative to fresh input: cache read 0.1, cache write 1.25, output 5.
CACHE_READ_WEIGHT = 0.1
CACHE_WRITE_WEIGHT = 1.25
OUTPUT_WEIGHT = 5.0

RESTRICTED_AGENT_TYPE = "vkb-document"

# Fallback when no sidecar names the agent type: the restricted agent starts with far less context
# than the default one.
FALLBACK_AGENT_CONTEXT_THRESHOLD = 45_000


def derive_project_slug(working_directory: str) -> str:
    return os.path.abspath(working_directory).replace("/", "-")


def parse_timestamp(value: str) -> datetime.datetime:
    return datetime.datetime.fromisoformat(value.replace("Z", "+00:00"))


def parse_iso_day(value: str) -> str:
    try:
        return datetime.date.fromisoformat(value).isoformat()
    except ValueError as error:
        raise argparse.ArgumentTypeError(f"expected a day as YYYY-MM-DD, got {value!r}") from error


def classify_transcript(transcript_path: str) -> str | None:
    """Decide from the transcript's head which batch phase it belongs to, or None when it is neither."""
    with open(transcript_path, encoding="utf-8", errors="replace") as transcript_file:
        head = transcript_file.read(CLASSIFICATION_PREFIX_BYTES)
    if not any(marker in head for marker in PROMPT_MARKERS):
        return None
    for line in head.splitlines():
        if '"type":"user"' not in line and '"type": "user"' not in line:
            continue
        try:
            entry = json.loads(line)
        except json.JSONDecodeError:
            continue
        if entry.get("type") != "user":
            continue
        content = (entry.get("message") or {}).get("content")
        prompt_text = content if isinstance(content, str) else json.dumps(content)
        if BATCH_PROMPT_MARKER not in prompt_text:
            return None
        if VERIFY_PROMPT_MARKER in prompt_text:
            return "verify"
        if CARD_PROMPT_MARKER in prompt_text:
            return "card"
        return None
    return None


def read_agent_metadata(transcript_path: str) -> dict:
    metadata_path = transcript_path[: -len(".jsonl")] + ".meta.json"
    try:
        with open(metadata_path, encoding="utf-8") as metadata_file:
            return json.load(metadata_file)
    except (OSError, json.JSONDecodeError):
        return {}


def self_reported_turns_of(structured_output_input: dict) -> float | None:
    """The `turnsUsed` an agent put in its StructuredOutput call (the object itself, or a JSON string
    under `input`). A float is accepted; a bool is not a count.
    """
    result = structured_output_input
    nested = structured_output_input.get("input")
    if isinstance(nested, str):
        try:
            result = json.loads(nested)
        except json.JSONDecodeError:
            return None
    elif isinstance(nested, dict):
        result = nested
    if not isinstance(result, dict):
        return None
    reported = result.get("turnsUsed")
    if isinstance(reported, bool) or not isinstance(reported, (int, float)):
        return None
    return reported


def new_response_record() -> dict:
    return {"fresh_input": 0, "cache_read": 0, "cache_write": 0, "output": 0, "tool_calls": 0, "pages_opened": 0}


def measure_run(transcript_path: str, phase: str) -> dict | None:
    """One transcript, streamed line by line, reduced to one record per API response."""
    responses_by_message_id: dict[str, dict] = {}
    seen_tool_call_ids: set[str] = set()
    first_timestamp = last_timestamp = None
    self_reported_turns = None

    with open(transcript_path, encoding="utf-8", errors="replace") as transcript_file:
        for line in transcript_file:
            try:
                entry = json.loads(line)
            except json.JSONDecodeError:
                continue
            timestamp = entry.get("timestamp")
            if timestamp:
                first_timestamp = first_timestamp or timestamp
                last_timestamp = timestamp
            if entry.get("type") != "assistant":
                continue
            message = entry.get("message") or {}
            message_id = message.get("id")
            if message_id is None:
                continue
            record = responses_by_message_id.setdefault(message_id, new_response_record())
            usage = message.get("usage") or {}
            record["fresh_input"] = usage.get("input_tokens", record["fresh_input"])
            record["cache_read"] = usage.get("cache_read_input_tokens", record["cache_read"])
            record["cache_write"] = usage.get("cache_creation_input_tokens", record["cache_write"])
            record["output"] = max(record["output"], usage.get("output_tokens", 0))
            for block in message.get("content") or []:
                if not isinstance(block, dict) or block.get("type") != "tool_use":
                    continue
                block_id = block.get("id")
                if block_id in seen_tool_call_ids:
                    continue
                seen_tool_call_ids.add(block_id)
                record["tool_calls"] += 1
                tool_input = block.get("input") or {}
                tool_name = block.get("name")
                if tool_name == "Read" and str(tool_input.get("file_path", "")).lower().endswith(".png"):
                    record["pages_opened"] += 1
                if tool_name == "StructuredOutput" and isinstance(tool_input, dict):
                    reported = self_reported_turns_of(tool_input)
                    if reported is not None:
                        self_reported_turns = reported

    if not responses_by_message_id:
        return None

    responses = list(responses_by_message_id.values())

    def context_of(record: dict) -> int:
        return record["fresh_input"] + record["cache_read"] + record["cache_write"]

    def total_of(field: str) -> int:
        return sum(record[field] for record in responses)

    fresh_input, cache_read, cache_write, output = (
        total_of("fresh_input"),
        total_of("cache_read"),
        total_of("cache_write"),
        total_of("output"),
    )
    wall_seconds = None
    if first_timestamp and last_timestamp:
        wall_seconds = (parse_timestamp(last_timestamp) - parse_timestamp(first_timestamp)).total_seconds()

    metadata = read_agent_metadata(transcript_path)
    agent_type = metadata.get("agentType")
    first_turn_context = context_of(responses[0])
    if agent_type is None:
        ran_on_fallback_agent = first_turn_context > FALLBACK_AGENT_CONTEXT_THRESHOLD
    else:
        ran_on_fallback_agent = agent_type != RESTRICTED_AGENT_TYPE

    return {
        "phase": phase,
        "agent_type": agent_type,
        "day": (first_timestamp or "")[:10],
        "turns": len(responses),
        "tool_calls": total_of("tool_calls"),
        "self_reported_turns": self_reported_turns,
        "raw_billed": fresh_input + cache_read + cache_write + output,
        "cache_read": cache_read,
        "cache_write": cache_write,
        "output": output,
        "fresh_input": fresh_input,
        "cost_weighted": fresh_input
        + cache_read * CACHE_READ_WEIGHT
        + cache_write * CACHE_WRITE_WEIGHT
        + output * OUTPUT_WEIGHT,
        "first_turn_context": first_turn_context,
        "last_turn_context": context_of(responses[-1]),
        "ran_on_fallback_agent": ran_on_fallback_agent,
        "pages_opened": total_of("pages_opened"),
        "wall_seconds": wall_seconds,
        "transcript": transcript_path,
    }


def collect_runs(project_root: str, since_day: str | None) -> list[dict]:
    runs = []
    # Only `subagents/` trees hold agent runs.
    for transcript_path in glob.glob(os.path.join(project_root, "**", "subagents", "**", "*.jsonl"), recursive=True):
        phase = classify_transcript(transcript_path)
        if phase is None:
            continue
        run = measure_run(transcript_path, phase)
        if run is None or run["raw_billed"] == 0:
            continue
        if since_day and run["day"] < since_day:
            continue
        runs.append(run)
    return runs


def ninetieth_percentile(values: list[float]) -> float:
    if len(values) < 2:
        return values[0]
    return statistics.quantiles(values, n=10, method="inclusive")[8]


REPORT_FIELDS = [
    ("turns", "API turns"),
    ("tool_calls", "tool calls"),
    ("raw_billed", "raw tokens billed"),
    ("cache_read", "  cache read"),
    ("cache_write", "  cache write"),
    ("output", "  output"),
    ("cost_weighted", "cost-weighted (input-equivalent)"),
    ("first_turn_context", "context at turn 1"),
    ("last_turn_context", "context at last turn"),
    ("pages_opened", "rendered pages opened"),
    ("wall_seconds", "wall seconds"),
]


def print_phase_report(phase: str, runs: list[dict]) -> None:
    print(f"\n=== {phase} — {len(runs)} run(s) ===")
    for field, label in REPORT_FIELDS:
        values = [run[field] for run in runs if run.get(field) is not None]
        if not values:
            continue
        print(
            f"  {label:34s} median {statistics.median(values):>12,.0f}"
            f"   p90 {ninetieth_percentile(values):>12,.0f}   max {max(values):>12,.0f}"
        )
    fallback_runs = sum(1 for run in runs if run["ran_on_fallback_agent"])
    if fallback_runs:
        print(
            f"  !! {fallback_runs} run(s) did not run on the `{RESTRICTED_AGENT_TYPE}` agent"
            " and paid for the default agent's context instead."
        )
    reported = [(run["self_reported_turns"], run["turns"]) for run in runs if run["self_reported_turns"] is not None]
    if reported:
        understated = sum(1 for self_reported, measured in reported if self_reported < measured)
        print(
            f"  self-reported turnsUsed available for {len(reported)} run(s);"
            f" {understated} understated the measured count."
        )
    agent_types = sorted({str(run["agent_type"]) for run in runs})
    days = sorted({run["day"] for run in runs if run["day"]})
    print(f"  agent types: {', '.join(agent_types)}   days: {days[0] if days else '?'} .. {days[-1] if days else '?'}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--corpus", default=os.getcwd(), help="the vkb working directory whose transcripts to read (default: cwd)")
    parser.add_argument("--since", type=parse_iso_day, help="only runs whose first message is on or after this day (YYYY-MM-DD)")
    parser.add_argument("--json", action="store_true", help="emit every run as JSON lines instead of the summary")
    arguments = parser.parse_args()

    project_root = os.path.join(os.path.expanduser("~/.claude/projects"), derive_project_slug(arguments.corpus))
    if not os.path.isdir(project_root):
        print(f"No transcript directory at {project_root}", file=sys.stderr)
        return 1

    runs = collect_runs(project_root, arguments.since)
    try:
        if arguments.json:
            for run in runs:
                print(json.dumps(run))
            return 0
        print(f"Transcripts under {project_root}: {len(runs)} document-agent run(s) with usage.")
        for phase in ("card", "verify"):
            phase_runs = [run for run in runs if run["phase"] == phase]
            if phase_runs:
                print_phase_report(phase, phase_runs)
        if not runs:
            print(
                "No card-writing agent runs found (nor verifying ones, which only batches before"
                " 2026-09-11 have). If a batch did run, check that the card prompt still opens with"
                f" the sentence this script keys on: {CARD_PROMPT_MARKER!r}"
            )
    except BrokenPipeError:
        # The reader went away (`| head`); redirect stdout so the final flush does not raise again.
        os.dup2(os.open(os.devnull, os.O_WRONLY), sys.stdout.fileno())
        return 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
