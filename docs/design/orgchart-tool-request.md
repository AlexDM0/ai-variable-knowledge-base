# What vkb asks of the org-chart tool

**Status: delivered, 2026-09-15** (requested 2026-09-11). The org-chart tool (the `teams-org`
command) shipped the command family this document asks for, and its own QUERY.md, in the tool's
repository, is the contract now: where the two differ, QUERY.md is right, and vkb's fakes answer as it
documents (`lib/corpus/Orgchart.spec.ts`, `lib/tooling/dev/OpenPageHarness.ts`). What follows stays as
vkb's side of the request — what vkb and the agents working in a vkb corpus need to call, what they
need back, and the guarantees they rely on — and says nothing about how the tool built it.

Where the delivered tool differs from this request:

- **An ambiguous query is exit 4 too**: `AMBIGUOUS` beside `NOT_FOUND`, both carrying `candidates`
  (up to ten, in the shape of what was looked for). The codes are upper case — `USAGE_ERROR`,
  `DATASET_UNREADABLE`, `NOT_A_DATASET`, `NOT_FOUND`, `AMBIGUOUS` — and a bug in the tool is
  `INTERNAL_ERROR` at exit 1, outside the set §2 defines.
- **A `person` search matching nobody is exit 0**, with `result.matches: []` and a `totalMatchCount`
  beside the truncated page; exit 4 belongs to the questions that name one subject.
- **A team member's `role` is the source's own label** (`"Tech Lead"`, or null), with `roleKind` —
  `member`, `lead`, `productOwner` or `productManager` — and `roleKindWasDeclared` beside it, rather
  than `"member"`.
- **`unit` carries `level`, `headcount`, `headcountBelow` and `isSynthesized`** as well as code, name
  and ancestry, and a unit nothing named has `name: null` rather than its code.
- **There are extra questions**: `teams`, `path` and `peers`.

§6's number is answered — a cold `person` query takes about half a second on a synthetic 50 000-person
dataset, and the tool's own figures are 0.73 s, and 0.95 s
enriched, so per-call is fine ([`docs/design/open-ui.md`](./open-ui.md) §11) — and §7's "`describe` feeds the status block" is
**not built on vkb's side**: `vkb status` prints what vkb records about its own copy and runs no
`describe`. Since 2026-09-17 `describe` has one use in vkb that §7 did not ask for: `vkb source add`
runs it over a file before attaching it, and attaches only on exit 0 (`checkOrgchartDataset` in
`lib/corpus/Orgchart.ts`).

## 1. The situation

A vkb corpus can have an **org chart attached**: a copy of one of the tool's dataset files, taken
from a path the user gives, kept under the corpus's knowledge base and refreshed by `vkb sync` when
the file's content hash changes. vkb never parses the dataset. Two callers query it:

- **An AI agent** answering questions or filling out a deliverable inside the corpus. It works in a
  terminal, one command per turn, and pays for every turn. It needs deterministic answers it can
  cite: "who is X", "who does X report to", "who reports to X", "who is in unit Y", "what is the
  headcount under Z".
- **vkb's own local UI**, which shows the attached chart's facts and offers a person lookup box.

Both call the tool as a subprocess with a folder and get JSON back. Neither runs the tool's viewer.

## 2. The invocation

One command family, headless, machine-readable:

```
teams-org query <question> --folder <dataset folder> [--file <dataset file>] --json [options]
```

- `--folder` is the folder holding the dataset. vkb keeps **one dataset file per folder**, next to a
  small `snapshot.json` of its own that is not a dataset. `--file` names the dataset explicitly when
  a folder holds more than one; vkb always passes it.
- `--json` is required for every question below. Human-formatted output may exist; nothing here
  depends on it.
- The process must **write nothing** anywhere: no sidecar, no cache, no registry, no log file beside
  the dataset. The folder it reads from is rebuilt by vkb's next sync, and anything written there is
  deleted without notice. If the tool needs a cache to be fast, it belongs under the user's home
  directory and must be optional.
- No network, ever. No dependency on the viewer or any other process running.
- Exit codes: `0` answered (an empty result is an answer), `2` usage error, `3` dataset unreadable or
  not a dataset, `4` the question named a person or unit that does not exist. Errors are JSON on
  stdout too, `{ "error": { "code": "...", "message": "..." } }`, so a caller parses one stream.

## 3. The questions

Each returns the envelope in §5. Names in the examples are placeholders.

| Question | Arguments | Returns |
|---|---|---|
| `person <query>` | a name, an email address, an employee number or the tool's person id; `--limit N` (default 10) | matching people, best match first, each in the person shape of §5; `matchedOn` says which field matched |
| `chain <person>` | one person (id, or a query that must match exactly one, else exit 4 with the candidates) | the manager chain from the person to the top, nearest first |
| `reports <person>` | `--depth N` (default 1), `--all` for every level | direct reports, or the subtree to the depth, each row carrying `depth` and the person's own report counts |
| `unit <query>` | a unit code or unit name text; `--include-subunits`; `--limit`, `--offset` for paging | the unit (code, name, ancestry) and its members |
| `units` | `--under <code>` to scope, `--depth N` | the unit tree with `headcount` (direct) and `headcountBelow` (transitive) per unit |
| `team <query>` | a team name or id | the team and its members with roles, when the dataset carries teams |
| `describe` | none | dataset facts: person count, edge count, team count, which fields are present and for how many people, the sources and provenance notes the dataset itself records, the content hash |

Everything else the tool can do is welcome but not needed by vkb.

## 4. Batch mode

An agent asks several questions at once and each call costs a turn. Also, if loading a large dataset
costs seconds per process, one load per question is the cost that matters. So:

```
teams-org query batch --folder <dir> --file <f> --json < requests.jsonl > answers.jsonl
```

- stdin: one request per line, `{ "id": "<caller's id>", "question": "reports", "args": {...} }`,
  the same questions and arguments as §3.
- stdout: one answer per line, in input order, `{ "id": ..., "ok": true, ...envelope }` or
  `{ "id": ..., "ok": false, "error": {...} }`. One bad request fails that line, never the batch.
- The dataset is loaded once. Exit code `0` when the batch ran, whatever the individual answers.

## 5. The shapes

The **envelope** every answer carries, so a fact can be cited and re-run:

```json
{
  "schemaVersion": 1,
  "dataset": { "file": "<basename only>", "contentHash": "<sha256>", "personCount": 0, "edgeCount": 0 },
  "question": { "name": "reports", "args": { "person": "...", "depth": 2 } },
  "result": { ... }
}
```

The **person** shape, used everywhere a person appears:

```json
{
  "id": "<stable id from the dataset>",
  "name": "Alex Example",
  "position": "Product Manager",
  "jobTitle": "Senior Product Manager",
  "unit": { "code": "EXA-PM", "name": "Product", "ancestry": [{ "code": "EXA", "name": "Example Agency" }] },
  "company": "Example Agency",
  "location": { "office": "", "city": "Amsterdam", "country": "Netherlands" },
  "isExternal": false,
  "manager": { "id": "...", "name": "..." },
  "directReports": 3,
  "peopleBelow": 42,
  "teams": [{ "id": "...", "name": "...", "role": "member" }]
}
```

- Fields the dataset does not carry are `null`, never omitted, so a caller can tell "unknown" from
  "not asked".
- **Contact details** (email, phone numbers, employee number) are **not returned by default**.
  `--contact` includes them as a `contact` object. Agents copy answers into deliverables, and a
  phone number should not travel unless the task is about reaching someone.
- `schemaVersion` moves when a shape changes incompatibly. vkb pins the shapes it reads against a
  fixture and will fail its own tests when they move, which is the intended signal.

## 6. Performance, and one number we need

vkb's agents call the tool per question; the UI calls it per keystroke with a debounce. Please
measure and report, for a 50 000-person dataset of about 35 MB:

- the wall clock of one `person` query from a cold process, and
- the same after any cache the tool keeps under the home directory.

If a cold query is under about two seconds, per-call is fine and nothing else is needed. If it is
much more, batch mode is the agent's answer and the lookup box will live with the latency, or the
tool may offer a long-lived mode a caller starts and stops explicitly — but the per-call form must
still work with nothing running, because that is what vkb documents to agents.

## 7. What vkb does with it

- `vkb status` prints, per attached chart, the snapshot version, the content hash prefix, whether the
  tool was found on PATH, and the exact `teams-org query … --folder … --file …` line to run.
- The corpus's agent instructions tell the agent to cite an org fact as the question that produced it
  (mount, person id, dataset content hash), because it has no page anchor and no card.
- The UI's person lookup runs `person` and shows the result as returned — since delivery, as a card
  per person when the answer is the documented shape, and as returned otherwise.
- `describe` feeds the status block; nothing else reshapes the tool's output. *(Not built: `vkb
  status` runs no `describe` — see the status at the top. Built instead, 2026-09-17: the attach runs
  it once, as the check that the file is a dataset at all.)*
