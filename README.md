<p align="center">
  <img src="docs/images/readme-app-icon.svg" width="112" height="112" alt="vkb icon: a stack of documents and an orange magnifier on a blue rounded square">
</p>

<h1 align="center">vkb</h1>

<p align="center">
  <b>Any folder of documents, made searchable for AI.</b><br>
  Point it at a synced SharePoint or Drive folder. vkb mirrors it into a disposable working copy, extracts
  and renders every document, and builds a search index Claude Code works in, without ever touching the source.
</p>

<div align="center">
<table>
  <tr>
    <td align="center"><sub>PLATFORMS</sub><br><b>3</b><br><sub>macOS · Linux · Windows</sub></td>
    <td align="center"><sub>FORMATS</sub><br><b>8+</b><br><sub>pptx docx pdf xlsx msg…</sub></td>
    <td align="center"><sub>SEARCH</sub><br><b>Hybrid</b><br><sub>BM25 + embeddings</sub></td>
    <td align="center"><sub>LANGUAGES</sub><br><b>EN · NL</b><br><sub>one phrasing each</sub></td>
    <td align="center"><sub>NETWORK</sub><br><b>1 action</b><br><sub>opt-in model download</sub></td>
    <td align="center"><sub>SOURCE</sub><br><b>Read-only</b><br><sub>never written to</sub></td>
  </tr>
</table>
</div>

<br>

<p align="center">
  <img src="docs/images/readme-panel-corpus.png" width="100%" alt="The Corpus tab of vkb open for the VWO Example Corpus in dark mode: counts of documents, cards, changes since the checkpoint, cards awaiting prose and search chunks; the changes since the checkpoint; documents per category; and the catalog of summary cards with status, kind and confidential badges">
</p>

<p align="center">
  <img src="docs/images/readme-panel-worklist.png" width="100%" alt="What is left to do: the Worklist tab with the review checkpoint, a changed spreadsheet whose card is stale with a one-anchor diff, an image awaiting a read decision, and a picture awaiting a description">
</p>

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/images/readme-panel-themes.png" width="100%" alt="Light or dark: the Corpus tab split diagonally, light theme on the left and dark on the right">
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/readme-panel-coverage.png" width="100%" alt="Find what a draft missed: the Coverage tab with a pasted outline and the documents it does not cite, each with the rankers that found it, its status and its reliability stars">
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/images/readme-panel-quality.png" width="100%" alt="Know what needs fixing: the Quality tab with the card lint's one error and one warning, and the corpus notices for language, extraction gaps, images, extractions and the dense index">
    </td>
    <td width="50%" valign="top">
      <img src="docs/images/readme-panel-sources.png" width="100%" alt="Sources without their paths: the Sources tab listing two folder sources and an org chart by mount and reachability, with forms to add a folder or attach an org chart">
    </td>
  </tr>
</table>

<p align="center"><sub>Screenshots of <code>vkb open</code> served over the fixture harness, with made-up example data.</sub></p>

## About

A folder of decks, memos, spreadsheets and PDFs is hard for an agent to use well. Text comes out of a
slide in the wrong order, a chart comes out as nothing at all, the same diagram sits in three decks, and an
agent that summarises a summary drifts a little further from the source each time.

vkb gives the agent a corpus it can trust. `vkb sync` mirrors the source into a working copy and never
writes back. Every document gets its own folder of derived files: the extracted text, a JSON sidecar with
its structure, rendered pages, a crop of every picture and the joined full text an agent reads. You open
Claude Code in that working directory; it works through `vkb new`, writes a summary card per document and a
description per picture, and records the terms it learns in the glossary. Then it answers your questions
and drafts your deliverables, citing the documents themselves.

## Highlights

**The source is never touched.** The mirror is a byte-identical copy, identified by SHA-256 and never by a
timestamp. The path of the source lives in a private config outside the working directory: no command
prints it and no page serves it.

**Ground truth, always.** A summary card decides which documents a search finds, but no agent ever reads
one. Every fact, figure and quotation in a deliverable is taken fresh from the extracted text, and from the
rendered page whenever the claim depends on layout.

**Search that holds up.** BM25 over the joined text, glossary-driven query expansion and dense embeddings
fused by default. Ask in English and Dutch at once and each language keeps its best documents. Rate a
source from zero to five stars and it moves up or down the ranking, never out of it.

**Every picture, read once.** A picture is keyed on what the page showed, so a chart pasted into three
decks is described once, checked by a second agent against its crop, and spliced into all three documents'
text. A reading the check calls unsound goes back on the list.

**Built for fan-out.** `vkb batch prepare` writes Claude Code Workflow scripts with every document's packet
embedded, so dozens of agents describe pictures and write cards in parallel. `vkb glossary add` is locked
and atomic, so they can all record terms at once.

**A deleted document leaves nothing behind.** Its card, text, pages, crops and index entries go with it. A
rename moves one folder, and its card and labels follow.

## How it works

| Role | Runs as | Does |
|---|---|---|
| **You** | yourself | Run `vkb sync`, label what counts in `vkb open`, ask questions, read the deliverables. |
| **Claude Code** | a session in the working directory, with the bundled vkb skill | Works through `vkb new`, writes cards and picture descriptions, answers and drafts from the extracted text. |
| **Batch agents** | a Workflow script from `vkb batch prepare` | Describe pictures, check descriptions and write cards in parallel for large corpora. |
| **vkb** | the `vkb` command | Mirrors, extracts, renders, indexes, validates what agents write, and serves `vkb open`. |

<p align="center">
  <img src="docs/images/vkb-overview.png" width="680" alt="From a source folder to a cited answer: ingest mirrors the read-only source into a working copy; understand extracts text and a sidecar per document and writes a card; answer searches the index and answers with a document and anchor in the output folder, and a deliverable saved back is just another document">
</p>

<details>
<summary><b>How a large corpus is processed</b> — the batch fan-out</summary>
<br>
<p align="center">
  <img src="docs/images/batch-fanout.png" width="680" alt="The batch fan-out: vkb batch prepare writes the scripts for one stage, a driver runs them, and agents work in parallel">
</p>
</details>

## Get started

### 1. Install once

```sh
bun run setup            # from a clean checkout (Windows: bun run setup:windows)
```

It checks or installs Bun, a Python environment with the document parsers, `pdftotext`, and optionally
`llama-server` with a local embedding model, and links the `vkb` command.

### 2. Create a corpus

```sh
vkb init
```

`vkb init` asks for a working directory, a source folder and a name, offers to let you label the copy
before anything is processed, links the Claude skill into the working directory and runs the first sync.

### 3. Work in it

```sh
vkb sync                 # mirror the source, extract what changed, rebuild the index
vkb open                 # the local UI
```

Then open Claude Code in the working directory and ask it to process what is new. When `vkb new` reports
nothing left, ask it anything.

> [!TIP]
> Turn on dense retrieval later with `vkb embed install`, then `vkb config set embedding_model qwen3-embedding-0.6b && vkb index`.

## Privacy

<table>
  <tr>
    <td width="33%" valign="top"><b>Local only</b><br><sub>Everything runs on your machine. <code>vkb open</code> listens on 127.0.0.1 behind a one-time token, and every read writes nothing.</sub></td>
    <td width="33%" valign="top"><b>One network action</b><br><sub><code>vkb embed install</code> downloads a pinned model and refuses a file whose SHA-256 does not match. Nothing else goes online.</sub></td>
    <td width="33%" valign="top"><b>Private sources</b><br><sub>Where a source lives is kept outside the working directory, so a working copy can be shared without revealing it.</sub></td>
  </tr>
</table>

## Information

<table>
  <tr>
    <td width="190"><b>Requires</b></td>
    <td>Bun, Python 3, <code>pdftotext</code>; LibreOffice or Microsoft Office to render pages</td>
  </tr>
  <tr>
    <td width="190"><b>Optional</b></td>
    <td><code>llama-server</code> and a local embedding model, for dense retrieval</td>
  </tr>
  <tr>
    <td width="190"><b>Formats</b></td>
    <td>.pptx .pptm .docx .docm .pdf .xlsx .msg and images</td>
  </tr>
  <tr>
    <td width="190"><b>Content languages</b></td>
    <td>English and Dutch</td>
  </tr>
  <tr>
    <td width="190"><b>Works with</b></td>
    <td>Claude Code, through a skill and a batch agent linked into each working directory; Microsoft 365 Copilot, through prompt packs</td>
  </tr>
  <tr>
    <td width="190"><b>Local UI</b></td>
    <td><code>vkb open</code>: Corpus · Search · Worklist · Quality · Coverage · Glossary · Labels · Sources · Config; light, dark or system</td>
  </tr>
  <tr>
    <td width="190"><b>Storage</b></td>
    <td>one self-contained working directory per corpus: the copy, the knowledge base and an output folder</td>
  </tr>
</table>

## Further reading

- **[Install guide and command reference](docs/reference.md)**: every command and flag, the install flow
  and the daily workflow.
- **[Documentation index](docs/README.md)**: one page per subsystem, each with its mechanism drawn and the
  reasons behind it.
- **[The agent workflow](skill/SKILL.md)**: what Claude does inside a corpus.
