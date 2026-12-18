# CLAUDE.md — lib/utils/

Pure functions that **more than one feature** needs, grouped by domain. One object per file:
`lib/utils/TemplateUtil.ts` exports `TemplateUtil`, and callers write `TemplateUtil.substituteTemplate(…)`
so a util is greppable as one name wherever it is used.

Every function here is unit-tested in `<Name>.spec.ts` beside it, against **its own** contract
rather than through a caller. A util's whole claim is that it behaves the same for everybody, and a
test that reaches it through one feature only ever checks the one way that feature calls it.

## Files

- `lib/utils/TemplateUtil.ts` — `substituteTemplate`: `{{VARIABLE}}` replacement, with an unknown
  variable **left standing verbatim**. Rendering templates is the one grammar `vkb init`,
  `vkb update` and the copilot prompt packs all share, and it lived in `lib/tooling/Init.ts` until
  `lib/publish/copilot/Template.ts` reaching three lines of string replacement was making
  `vkb copilot pack` load the whole working-directory scaffolder — the single back-edge of a
  `lib/publish <-> lib/tooling` cycle.
- `lib/utils/TemplateUtil.spec.ts` — the passthrough for an unknown variable, an explicitly empty
  value winning over it, and the narrowness of `\w+`. Also pins the **prototype leak, now closed**:
  `{{constructor}}`, `{{toString}}`, `{{valueOf}}`, `{{hasOwnProperty}}` and `{{__proto__}}` each
  stand verbatim, and an inherited name a caller genuinely supplied still wins.
- **`ExtractionArtifactUtil` and its spec are gone, and the way they went is the useful part.**
  (Named without its extension, deliberately: `lib/DocumentedPaths.spec.ts` reads any `<Name>.ts` in
  the documentation as a claim that such a module exists, and this paragraph says the opposite.)
  They answered "which names in the extraction tree belong to one document", by name alone, because
  a document's derived files were spread over two trees under four name patterns and the two sweeps
  that delete them — `applySourceLabels` for an ignored document, `removeExtractionArtifactsOf` for
  a deleted one — had each owned a copy of that list and agreed only by coincidence (the sidecar was
  missing from both). Promoting the predicate here made the two agree. The layout change that gave
  every document **one folder** made the question itself disappear: both sweeps now remove that
  folder, so there is no set of names for them to disagree about, and a util whose whole job was
  keeping two lists in step is a util with nothing left to keep. It was also the first tenant here
  to exercise the `lib/constants/` permission below, reaching `SIDECAR_SUFFIX`; that constant is
  gone too, and the sidecar's basename is `lib/platform/ExtractionLayout.ts`'s. `TemplateUtil.ts`
  imports nothing at all.
- **`LocalSessionUtil` is gone too, and it left in the other direction — *down*.** It held the
  credential mechanics a loopback server on a shared desktop needs (`tokensMatch`,
  `readSessionCookie`, `sessionCookieHeaderValue`, `bootstrapUrlFor`, `bootstrapTokenOfferedIn`,
  `originIsThisServer`, `declaresJsonBody`) as pure functions over strings, and it was promoted here
  the day a **second** long-lived local process appeared beside the label server. On 2026-09-11 both
  of those servers were replaced by the one `vkb open` starts, so the second reader was gone and the
  module went down to `lib/ui/server/util/`, beside the only one left. That is the promotion ladder
  run backwards and it is the rule rather than an exception to it: a leaf holds what a *second*
  feature needs, so when the second feature goes, the module goes with it. Do not promote it back on
  the strength of the sentence that first justified it — count the readers.


**Index a `Record<string, …>` by outside text through `Object.hasOwn`, never a bare lookup.** A
plain `variables[key]` walks the prototype chain, so `substituteTemplate` rendered the source text
of the `Object` constructor into a file wherever a template wrote `{{constructor}}`. That is the
**third** instance of this hazard in the repository. The other two are the command surface: a bare
index into the command table made `vkb constructor` find `Object` — truthy *and* callable — which is
why `commandLoaderFor` in `cli/CommandTable.ts` exists, and why `cli/card/CardCommand.ts` decides a
subcommand by *membership in a list* rather than by indexing its usage table with the word it was
handed. The bag being prototype-less at one call site does not close it; the guard belongs at the
lookup.

## The bar for putting something here

Two tests, and a candidate has to pass both.

**Already pure, and already used by ≥2 features.** Pure means no filesystem, no process, no
module-level state — `resolveInsideRoot` reads real paths through `realpathSync` and so belongs in
`lib/platform/Platform.ts` however generic its signature looks. Two *features*, not two files: a
function used by `lib/publish/copilot/` and by `cli/copilot/` is used by one feature and its own
command, and a function with a single consumer belongs with that consumer. Promoting early is how a
folder of one-caller helpers accumulates, and each one costs every reader an extra file to open.

**It has to stop being about the feature.** A function whose point is a feature's policy — *why a
card's `sourceVersion` may not be compared against a clock* — is not util material; an algorithm is.
When a function passes the first test and fails this one, the finding is that it is well placed.

Two candidates were rejected on the first test and are worth not re-proposing: `escapeHtml` /
`trustedHtml` / `escapeForInlineScriptElement` (every consumer was inside the dashboard layer, the
glossary page included, and all three went with the generated pages on 2026-09-11) and `compareByCodePoint` (every consumer is inside `lib/corpus/` — `lib/corpus/SourceLabels.ts`,
`lib/corpus/label/LabelEnforcement.ts` and `lib/corpus/label/server/LabelRoutes.ts`).
The second of those shows where a rejection here is supposed to lead: it was not left in place, it
went to a `util/` beside the code that uses it, tested against its own contract. "Not a
`lib/utils/` candidate" and "not a util" are different findings.

It has since been promoted once more, and by the same rule rather than a different one: it left the
label feature's own `util/` for `lib/corpus/util/LabelKeyUtil.ts`. Splitting the
scope question out of the label feature into `lib/corpus/SourceLabels.ts` gave `normalizeLabelKey`
a second consumer at the flat level of `lib/corpus/`, and a feature's `util/` is not reachable from
its parent — so the leaf moved up one, to the layer's own `util/`, which both may reach. That is the
promotion ladder working: a helper rises exactly as far as the highest folder that needs it, and no
further. It is still not a `lib/utils/` candidate, because only `lib/corpus/` speaks it.

`sortFindings` and `countErrors` were rejected on a third ground that is really the second one
restated: they are inseparable from the `Finding` record they sort and count, so moving the
functions without the type would leave a util importing a knowledge-domain record — a layer
inversion in exchange for nothing. That rejection was right and it was also a signpost: the record
*was* shared by two features and did belong one level up from where it sat. It went up **one**
level, not four — to a shared leaf at `lib/knowledge/`'s own flat level, taking both functions with
it. "Not a `lib/utils/` candidate" and "already well placed" are different findings, and this was
the first.

That promotion has since been **undone, by the rule that made it rather than against it**: the
second of the two features sharing the record was the graph check, and when the graph was removed on
2026-09-08 the record came back to `lib/knowledge/lint/FindingUtil.ts`, beside the one check that
still writes one. (`cli/lint/` reads it too, and a command importing down into a feature has never
been a second feature.) The whole shared leaf went in the same move, its other module down to *its*
one reader; `lib/knowledge/CLAUDE.md` carries what that did and did not change. The rejection
recorded *here* is untouched by either trip, and that is the point of writing it down separately:
the objection was the layer inversion a `lib/utils/` module holding these functions would need, and
that is a property of this folder rather than of how many callers the record has. A helper rises
exactly as far as the highest folder that needs it and falls back when that folder stops needing it;
neither direction is a correction of the other.

`ExtractionArtifactUtil` was the second tenant, and the first admitted by both tests at once: two
features in two layers asked which files one document had left in the extraction tree, and what its
docblock explained was the naming contract between `py/extract.py` and `py/sync.py` rather than
either sweep's policy. **It has since left, and not by the ladder — the question it answered stopped
existing**, because a document's derived files became one folder and both sweeps now delete that.
Two things about it are still worth reading. The alternative it replaced:
`lib/knowledge/card/Card.ts` had the predicate by importing it out of
`lib/corpus/label/LabelEnforcement.ts` — a `knowledge/card -> corpus/label` edge that is **downward
by layer order and so refused by nothing**, which means `lib/ImportDirection.spec.ts` would have
carried it indefinitely; a copy would have been worse still, since a set that drifts is a set where
one caller silently stops deleting a file. And the ending: the strongest fix for two callers who
must agree about a list is to leave them nothing to list. So the bar above is not only for
candidates that look like utils — it is the hand check for the case no guard reports, and the shape
to watch for is one feature reaching into another feature's module for a *predicate* rather than for
that feature's answer.

`LocalSessionUtil` was the third tenant, and the first admitted before its second consumer existed:
`vkb serve` was designed and not yet written, so the promotion was made at the moment the second
feature was committed to rather than after the copy had been taken — the one shape in which promoting
early is not the accumulation this file warns about, since the alternative was not "leave it with its
one caller" but "write the second copy and then find out it drifted", which is what the
`ExtractionArtifactUtil` entry above records happening. It was admitted with the condition for undoing
it written beside it: if the second consumer went, the module would fall back by the same ladder. On
2026-09-11 both consumers went at once — `vkb serve` and the label server were replaced by one
server — and it fell to `lib/ui/server/util/LocalSessionUtil.ts`, beside the one reader
left, with the exact-contents pin below edited in the same change. It is the ladder running down, as
the shared leaf inside `lib/knowledge/` did on 2026-09-08, and it is the precedent for the next
promotion made ahead of its second consumer: write the fall-back condition down when admitting it.

## Rules that only matter in here

**This folder is pinned by exact contents, and it never was before 2026-09-08.** The
`describe('the global leaf lib/utils/')` block at the bottom of `lib/ImportDirection.spec.ts` asserts
two things: that the folder holds exactly `TemplateUtil.ts` and its spec, and that every module in
it imports nothing but `lib/constants/` — after first asserting
the scan found those modules, so that an empty folder or a path that stopped resolving cannot
satisfy the import rule by finding nothing. That is the mechanical half of the bar this file states:
nothing can count what "≥2 features" means, so what is enforced instead is that arriving here is an
**edit to a list somebody has to justify** and never a file that merely appears — and the specs being
on the list is what stops a module landing here untested. The block reached this folder by
inheritance: it was written for a shared leaf inside `lib/knowledge/`, and when that leaf was
dissolved it was repointed here rather than deleted, because losing it would have left the promotion
bar with no mechanical support anywhere in the tree.

**A util imports `lib/constants/` or nothing.** Everything else — `lib/platform/`, any feature —
would give the util layer an upward edge, and every feature imports *this*, so an edge the other way
is a cycle. That constraint is doing real work rather than decorating: it is exactly why
`toPosixPath` is **not** here despite being the most widely shared pure function in the tool.
`lib/platform/Paths.ts` uses it, so a `PathUtil` holding it would be imported *by* `lib/platform/`,
while its body is one `IS_WINDOWS` branch that would have to be imported *from* `lib/platform/` —
`lib/platform <-> lib/utils`, a cycle traded for a cycle. Moving it needs `IS_WINDOWS` to move to
`lib/constants/` first, and that contradicts the "one platform branch, one place" rule stated in
`lib/platform/CLAUDE.md`. Settle that rule before proposing the move; do not settle it by
duplicating the branch.

**No barrel file.** Nothing here re-exports its siblings, and no folder-level module stands in front
of them. A caller imports the one object it wants, from the file named after it, so what a module
depends on is visible in its own import block rather than behind a hop.

**Feature-local utils do not live here, and five folders now hold them.** A helper only one feature
uses goes in that feature's own `util/` — singular, beside the feature, deliberately spelled
differently from this folder so the two are never confused in a path:
`lib/knowledge/search/util/`, `lib/content/extraction/util/`, `lib/publish/copilot/util/`,
`lib/ui/server/util/` (where `LocalSessionUtil` fell to) — and
`lib/corpus/util/`, which is the one sitting at a *layer's* flat level rather than beside a feature,
because two things in `lib/corpus/` need it and a feature's `util/` cannot be reached from the
folder above it.

They differ from this folder in one further way that matters, and it is not a relaxation of the bar
but of the *layering*: a feature util may import whatever its feature may import, so
`lib/corpus/util/LabelKeyUtil.ts` reaches `lib/platform/Platform.ts` for `toPosixPath` and that
is downward and fine. The zero-import rule above is this folder's alone, and it exists because
*every* feature imports this one. The second bar — the function has to stop being about the feature —
applies to a feature util unchanged: a corpus measurement or a policy decision stays with the code it
governs however pure its body looks.
