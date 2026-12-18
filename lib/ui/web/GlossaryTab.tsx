/**
 * The Glossary tab: search on the left, opened entries stacked on the right, newest on top. Enter opens
 * the highlighted match, so the keyboard never leaves the search box. *Uncertain* (a still-to-verify
 * section) and *disputed* (one of two filed readings, both badged) are separate states.
 */
import {
  useEffect,
  useMemo,
  useState,
  type KeyboardEvent
} from 'react';
import type { GlossaryEntry }                   from '../Contracts';
import { getGlossary }                          from './Api';
import { EmptyState, ErrorNotice, LoadingLine } from './SharedComponents';
import { useApiResource }                       from './UseApiResource';

interface IndexedEntry extends GlossaryEntry {
  id: number;
}

const normalize = (text: string): string => text.toLowerCase();
const tokenize = (text: string): string[] => normalize(text).split(/[^a-z0-9]+/).filter(Boolean);

/** Lower is better: abbreviation token, prefix, substring, then the same over the meaning, then context or section. */
function relevance(entry: GlossaryEntry, term: string): number {
  const abbreviation = normalize(entry.abbreviation);
  const meaning = normalize(entry.meaning);
  if (tokenize(entry.abbreviation).includes(term)) return 0;
  if (abbreviation.startsWith(term)) return 1;
  if (abbreviation.includes(term)) return 2;
  if (tokenize(entry.meaning).includes(term)) return 3;
  if (meaning.startsWith(term)) return 4;
  if (meaning.includes(term)) return 5;
  return 6;
}

export function searchGlossary(entries: readonly IndexedEntry[], rawQuery: string): IndexedEntry[] {
  const query = normalize(rawQuery).trim();
  if (!query) return [...entries];
  const terms = query.split(/\s+/);
  return entries.filter((entry) => {
    const abbreviation = normalize(entry.abbreviation);
    const meaning = normalize(entry.meaning);
    const section = normalize(entry.section);
    const contextTokens = tokenize(entry.context);
    return terms.every((term) => abbreviation.includes(term) || meaning.includes(term) || section.includes(term) || contextTokens.includes(term));
  }).sort((a, b) => {
    const rankDifference = relevance(a, query) - relevance(b, query);
    return rankDifference || normalize(a.abbreviation).localeCompare(normalize(b.abbreviation));
  });
}

function OpenedEntry({ entry, onClose }: { entry: IndexedEntry; onClose: () => void }) {
  return (
    <article className="glossary-entry" aria-labelledby={`glossary-entry-${entry.id}`}>
      <button type="button" className="icon-button" aria-label={`Close ${entry.abbreviation}`} onClick={onClose}>×</button>
      <div className="glossary-entry-top">
        <h3 id={`glossary-entry-${entry.id}`} className="glossary-entry-abbreviation">{entry.abbreviation}</h3>
        {/* The unnamed main table has no section, and an empty pill says nothing. */}
        {entry.section ? <span className="pill">{entry.section}</span> : null}
        {entry.uncertain ? <span className="pill pill-uncertain">uncertain</span> : null}
        {entry.disputed ? <span className="pill pill-disputed">disputed</span> : null}
      </div>
      {entry.uncertain ? <p className="glossary-entry-label">Best hypothesis</p> : null}
      {entry.disputed ? <p className="glossary-entry-label">One of several readings recorded for this term</p> : null}
      <p className="glossary-entry-meaning">{entry.meaning}</p>
      {entry.context ? (
        <>
          <p className="glossary-entry-label">{entry.uncertain ? 'Source context' : 'Context'}</p>
          <p className="glossary-entry-context">{entry.context}</p>
        </>
      ) : null}
    </article>
  );
}

export function GlossaryTab() {
  const glossary = useApiResource(getGlossary, []);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [openIds, setOpenIds] = useState<number[]>([]);

  const entries = useMemo<IndexedEntry[]>(() => (glossary.data?.entries ?? []).map((entry, index) => ({ ...entry, id: index })), [glossary.data]);
  const sectionOrder = useMemo(() => {
    const declared = glossary.data?.sectionOrder ?? [];
    return [...declared, ...new Set(entries.map((entry) => entry.section).filter((section) => !declared.includes(section)))];
  }, [glossary.data, entries]);
  const filtered = useMemo(() => searchGlossary(entries, query), [entries, query]);
  // Grouped by section in the glossary's order; the highlight walks the shown order, not the ranking.
  const groups = useMemo(
    () => sectionOrder.map((section) => ({ section, entries: filtered.filter((entry) => entry.section === section) })).filter((group) => group.entries.length),
    [sectionOrder, filtered],
  );
  const shownOrder = useMemo(() => groups.flatMap((group) => group.entries), [groups]);
  const activeEntry = shownOrder[Math.min(activeIndex, shownOrder.length - 1)] ?? null;
  const openEntries = openIds.map((id) => entries.find((entry) => entry.id === id)).filter((entry): entry is IndexedEntry => entry !== undefined);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (activeEntry) document.getElementById(`glossary-option-${activeEntry.id}`)?.scrollIntoView({ block: 'nearest' });
  }, [activeEntry]);

  function openEntry(entry: IndexedEntry): void {
    setOpenIds((current) => [entry.id, ...current.filter((id) => id !== entry.id)]);
  }

  function handleSearchKeys(keyEvent: KeyboardEvent<HTMLInputElement>): void {
    if (keyEvent.key === 'Enter') {
      keyEvent.preventDefault();
      if (activeEntry) openEntry(activeEntry);
    } else if (keyEvent.key === 'ArrowDown') {
      keyEvent.preventDefault();
      setActiveIndex((index) => Math.min(index + 1, shownOrder.length - 1));
    } else if (keyEvent.key === 'ArrowUp') {
      keyEvent.preventDefault();
      setActiveIndex((index) => Math.max(index - 1, 0));
    }
  }

  if (!glossary.data) return glossary.error ? <ErrorNotice error={glossary.error} onRetry={glossary.reload} /> : <LoadingLine label="Reading the glossary…" />;

  return (
    <div className="glossary-layout">
      <div className="glossary-search">
        <div className="glossary-search-head">
          <label className="visually-hidden" htmlFor="glossary-query">Search the glossary</label>
          <input
            id="glossary-query"
            type="search"
            className="text-input"
            placeholder="Search abbreviation or meaning…"
            autoComplete="off"
            spellCheck={false}
            role="combobox"
            aria-expanded="true"
            aria-controls="glossary-results"
            aria-autocomplete="list"
            aria-activedescendant={activeEntry ? `glossary-option-${activeEntry.id}` : undefined}
            value={query}
            onChange={(changeEvent) => setQuery(changeEvent.target.value)}
            onKeyDown={handleSearchKeys}
          />
          <span className="glossary-count" aria-live="polite">{filtered.length} of {entries.length} entries</span>
        </div>
        <div id="glossary-results" className="glossary-results" role="listbox" aria-label="Glossary entries">
          {!entries.length ? (
            <EmptyState>The glossary has no entries yet. Fill it from the corpus — <code>vkb glossary scan</code> suggests candidates.</EmptyState>
          ) : null}
          {entries.length && !filtered.length ? <EmptyState>No matches.</EmptyState> : null}
          {groups.map((group) => (
            <div key={group.section} role="group" aria-labelledby={`glossary-section-${sectionOrder.indexOf(group.section)}`}>
              <div id={`glossary-section-${sectionOrder.indexOf(group.section)}`} className="glossary-section-label">{group.section}</div>
              {group.entries.map((entry) => (
                <div
                  key={entry.id}
                  id={`glossary-option-${entry.id}`}
                  role="option"
                  aria-selected={activeEntry?.id === entry.id}
                  className="glossary-row"
                  onMouseDown={(mouseEvent) => mouseEvent.preventDefault()}
                  onClick={() => {
                    setActiveIndex(shownOrder.indexOf(entry));
                    openEntry(entry);
                  }}
                >
                  <span className="glossary-abbreviation">
                    {entry.abbreviation}
                    {entry.uncertain ? <span className="mark-uncertain" title="uncertain">?</span> : null}
                    {entry.disputed ? <span className="mark-disputed" title="disputed">≠</span> : null}
                  </span>
                  <span className="glossary-meaning">{entry.meaning}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
      <div className="glossary-stack" aria-live="polite">
        {openEntries.length ? (
          <>
            <div className="glossary-toolbar">
              <span>{countOf(openEntries.length)}</span>
              <button type="button" className="button button-quiet button-small" onClick={() => setOpenIds([])}>Close all</button>
            </div>
            {openEntries.map((entry) => <OpenedEntry key={entry.id} entry={entry} onClose={() => setOpenIds((current) => current.filter((id) => id !== entry.id))} />)}
          </>
        ) : (
          <div className="glossary-hint">
            <p className="lead">Search on the left and pick an entry.</p>
            <p>Opened entries stack here, newest on top. <kbd>Enter</kbd> opens the highlighted match; <kbd>↑</kbd> and <kbd>↓</kbd> move the highlight.</p>
          </div>
        )}
      </div>
    </div>
  );
}

function countOf(openCount: number): string {
  return `${openCount} open`;
}
