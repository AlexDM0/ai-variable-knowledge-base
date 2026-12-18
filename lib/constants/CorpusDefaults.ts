// Imports nothing, so modules at every height of the dependency graph can read these values.

export interface VkbConfig {
  corpus_name?:            string;
  content_language?:       string;
  project_id?:             string; // key into ~/.vkb/<project_id>/config.json, which holds the source path
  docs_dir?:               string; // relative to work_root: the (mirrored) source copy
  kb_dir?:                 string; // relative to work_root: system knowledge-base artifacts (cards, extractions, index)
  output_dir?:             string; // relative to work_root: documents written for the user to read
  summaries_dir?:          string; // relative to kb_dir
  glossary_file?:          string; // relative to kb_dir
  card_source_labels?:     string[]; // accepted by `vkb config set` and read by nothing: every card is JSON
  confidential_markers?:   string[]; // whole-token basename markers that mark a document as confidential
  render_converter?:       string; // which application converts documents to PDF for `vkb render`
  render_dpi?:             number;
  /**
   * An embedding model id or `none`. A plain string because the id set lives in
   * `lib/content/Embedding.ts`, which this file may not import; `vkb config set` validates it there.
   */
  embedding_model?:        string;
  /**
   * The share of its unit (0–1) a picture must cover to be listed for description. It bounds what is
   * listed, never what is used, and a unit ranked `high` layout risk is exempt.
   */
  picture_coverage_floor?: number;
}

// Below 50 nothing is legible; above 300 the model downscales anyway.
export const RENDER_DPI_RANGE = { lowest: 50, highest: 300 } as const;

export const PICTURE_COVERAGE_FLOOR_RANGE = { lowest: 0, highest: 1 } as const;

// card_source_labels has no default because nothing reads it.
export const DEFAULTS: Required<
  Omit<VkbConfig, 'project_id' | 'corpus_name' | 'card_source_labels'>
> = {
  content_language:       'en',
  docs_dir:               '01 - Sources',
  kb_dir:                 '02 - Knowledgebase',
  output_dir:             '03 - Output',
  summaries_dir:          'summaries',
  glossary_file:          'glossary.md',
  confidential_markers:   [],
  // Walks the platform's converter chain; a corpus can pin one converter instead.
  render_converter:       'auto',
  // Lower it only after measuring page reads at both resolutions: fewer pixels are certainly less legible.
  render_dpi:             150,
  // Opt-in: dense retrieval needs `llama-server` and a downloaded model.
  embedding_model:        'none',
  picture_coverage_floor: 0.06,
};
