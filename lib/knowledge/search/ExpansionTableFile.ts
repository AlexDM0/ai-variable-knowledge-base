/**
 * `index/expansion.json`: reading, writing, and deciding whether it still describes the corpus. It is
 * fingerprinted on the glossary's bytes and the index's stopword list (the keys are index-tokenized),
 * never on an mtime. Every failure to answer "is it current?" answers no.
 */
import { createHash } from 'crypto';
import { mkdir, rm }  from 'fs/promises';

import { writeFileAtomically }                      from '../../platform/AtomicFile';
import { EXPANSION_FILE, GLOSSARY_FILE, INDEX_DIR } from '../../platform/Paths';
import type { Bm25Index }                           from './Bm25';
import type { ExpansionTable }                      from './util/QueryExpansionUtil';

export interface ExpansionFingerprints {
  /** The empty string when the corpus has no glossary. */
  glossarySha256:  string;
  tokenizerSha256: string;
}

/** A different version is treated as absent. */
const SUPPORTED_TABLE_VERSION = 1;

/** The stopword list is hashed in the index's own order, unsorted: any change to it forces a rebuild. */
export async function expansionFingerprintsFor(index: Bm25Index): Promise<ExpansionFingerprints> {
  return {
    glossarySha256:  await glossaryFileSha256(),
    tokenizerSha256: createHash('sha256').update((index.stopwords ?? []).join('\n')).digest('hex'),
  };
}

async function glossaryFileSha256(): Promise<string> {
  if (!GLOSSARY_FILE) return '';
  const glossaryFile = Bun.file(GLOSSARY_FILE);
  if (!(await glossaryFile.exists())) return '';
  return createHash('sha256').update(Buffer.from(await glossaryFile.arrayBuffer())).digest('hex');
}

export async function readExpansionTableIfCurrent(index: Bm25Index): Promise<ExpansionTable | null> {
  if (!EXPANSION_FILE) return null;
  const storedTable = await readStoredTable();
  if (!storedTable) return null;
  const fingerprints = await expansionFingerprintsFor(index);
  if (storedTable.glossarySha256 !== fingerprints.glossarySha256) return null;
  if (storedTable.tokenizerSha256 !== fingerprints.tokenizerSha256) return null;
  return storedTable;
}

async function readStoredTable(): Promise<ExpansionTable | null> {
  const storedFile = Bun.file(EXPANSION_FILE);
  if (!(await storedFile.exists())) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(await storedFile.text());
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const candidate = parsed as Partial<ExpansionTable>;
  if (candidate.version !== SUPPORTED_TABLE_VERSION) return null;
  if (typeof candidate.glossarySha256 !== 'string' || typeof candidate.tokenizerSha256 !== 'string') return null;
  const { entries } = candidate;
  if (typeof entries !== 'object' || entries === null || Array.isArray(entries)) return null;
  return candidate as ExpansionTable;
}

/** Atomic, because a reader treats a truncated table as absent and would silently stop expanding. */
export async function writeExpansionTable(table: ExpansionTable): Promise<void> {
  if (!EXPANSION_FILE) return;
  await mkdir(INDEX_DIR, { recursive: true });
  await writeFileAtomically(EXPANSION_FILE, `${JSON.stringify(table, null, 2)}\n`);
}

/** For a corpus with no glossary: a leftover table would otherwise expand queries forever. */
export async function removeExpansionTable(): Promise<void> {
  if (!EXPANSION_FILE) return;
  await rm(EXPANSION_FILE, { force: true });
}
