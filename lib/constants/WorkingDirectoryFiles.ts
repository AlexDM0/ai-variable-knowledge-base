// Imports nothing, so every module that needs one of these names can reach it without an edge.

// Retired pages, kept so `vkb update` can delete them.
export const DASHBOARD_BASENAME = 'dashboard.html';
export const GLOSSARY_PAGE_BASENAME = 'glossary.html';
// Holds card prose, so the card-access deny rules name it too.
export const KNOWLEDGE_BASE_INDEX_BASENAME = 'INDEX.md';
// `bm25.json` keeps a snippet of every card chunk, so the card-access deny rules name it too.
export const SEARCH_INDEX_DIRECTORY_BASENAME = 'index';

// Written by Finder and Explorer into any folder a person opens; never a document or anything vkb derives.
export const OPERATING_SYSTEM_METADATA_FILE_NAMES = ['.DS_Store', 'Thumbs.db', 'desktop.ini'];

// Under the knowledge base rather than `docs_dir`, where a dataset file would be taken for a document.
export const ORGCHARTS_DIRECTORY_BASENAME = 'orgcharts';

export const AGENT_INSTRUCTIONS_BASENAME = 'CLAUDE.md';
export const AGENT_INSTRUCTIONS_TEMPLATE = 'CLAUDE.md.tmpl';
export const LEGACY_AGENT_INSTRUCTIONS_BASENAME = 'AGENTS.md';
export const LEGACY_AGENT_INSTRUCTIONS_TEMPLATE = 'AGENTS.md.tmpl';
// A CLAUDE.md holding only this line is a pointer, so migrating AGENTS.md over it loses nothing.
export const LEGACY_AGENTS_IMPORT_LINE = `@${LEGACY_AGENT_INSTRUCTIONS_BASENAME}`;
