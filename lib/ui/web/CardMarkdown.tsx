/**
 * A card's Markdown as React elements — never markup, so escaping is structural. Paragraph lines stay
 * separate, since a card stores what a person wrote losslessly. `<!-- vkb:… -->` stamps are skipped.
 */
import { Fragment, type ReactNode } from 'react';

interface HeadingBlock { kind: 'heading'; level: number; text: string }
interface ListBlock { kind: 'list'; ordered: boolean; items: { text: string; nested: boolean }[] }
interface MetadataBlock { kind: 'metadata'; entries: { name: string; value: string }[] }
interface ParagraphBlock { kind: 'paragraph'; lines: string[] }
type MarkdownBlock = HeadingBlock | ListBlock | MetadataBlock | ParagraphBlock;

const HEADING_LINE = /^(#{1,6})\s+(.*)$/;
const LIST_ITEM_LINE = /^(\s*)(?:[-*]|(\d+)[.)])\s+(.*)$/;
const METADATA_ITEM = /^\*\*([^*]+?):\*\*\s*(.*)$/;
const METADATA_COMMENT_LINE = /^<!--[\s\S]*-->$/;

export function parseCardMarkdown(markdown: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  let currentList: ListBlock | null = null;
  let currentParagraph: ParagraphBlock | null = null;

  const closeOpenBlocks = (): void => {
    if (currentList) blocks.push(currentList);
    if (currentParagraph) blocks.push(currentParagraph);
    currentList = null;
    currentParagraph = null;
  };

  for (const rawLine of markdown.split('\n')) {
    const line = rawLine.trimEnd();
    if (METADATA_COMMENT_LINE.test(line.trim())) continue;
    if (!line.trim()) {
      closeOpenBlocks();
      continue;
    }
    const heading = HEADING_LINE.exec(line);
    if (heading) {
      closeOpenBlocks();
      blocks.push({ kind: 'heading', level: heading[1]?.length ?? 1, text: heading[2] ?? '' });
      continue;
    }
    const listItem = LIST_ITEM_LINE.exec(line);
    if (listItem) {
      const ordered = listItem[2] !== undefined;
      if (currentParagraph || (currentList && currentList.ordered !== ordered)) closeOpenBlocks();
      currentList ??= { kind: 'list', ordered, items: [] };
      currentList.items.push({ text: listItem[3] ?? '', nested: (listItem[1] ?? '').length >= 2 });
      continue;
    }
    // An indented line after a list item continues that item.
    const openList: ListBlock | null = currentList;
    if (openList && /^\s+/.test(rawLine)) {
      const lastItem = openList.items[openList.items.length - 1];
      if (lastItem) lastItem.text += ` ${line.trim()}`;
      continue;
    }
    if (currentList) closeOpenBlocks();
    currentParagraph ??= { kind: 'paragraph', lines: [] };
    currentParagraph.lines.push(line);
  }
  closeOpenBlocks();

  // The `**Name:** value` metadata lines under the title read as a table.
  return blocks.map((block) => {
    if (block.kind !== 'list' || block.ordered || !block.items.length) return block;
    const entries = block.items.map((item) => METADATA_ITEM.exec(item.text));
    if (entries.some((entry) => entry === null)) return block;
    return { kind: 'metadata', entries: entries.map((entry) => ({ name: entry?.[1] ?? '', value: entry?.[2] ?? '' })) };
  });
}

/** An emphasis marker must stand at a word's edge, so the underscore in `a_b.json` stays an underscore. */
const INLINE_SPAN = /(\*\*[^*]+\*\*|`[^`]+`|(?<![\p{L}\p{N}_])_[^_\n]+_(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}*])\*[^*\n]+\*(?![\p{L}\p{N}*]))/gu;

function renderInline(text: string): ReactNode[] {
  return text.split(INLINE_SPAN).map((part, index) => {
    if (index % 2 === 0) return part;
    if (part.startsWith('**')) return <strong key={index}>{part.slice(2, -2)}</strong>;
    if (part.startsWith('`')) return <code key={index}>{part.slice(1, -1)}</code>;
    return <em key={index}>{part.slice(1, -1)}</em>;
  });
}

function HeadingElement({ level, children }: { level: number; children: ReactNode }) {
  // The dialog's own title is the `<h2>`.
  if (level <= 2) return <h3>{children}</h3>;
  if (level === 3) return <h4>{children}</h4>;
  return <h5>{children}</h5>;
}

export function CardMarkdown({ markdown, omitTitle = false }: { markdown: string; omitTitle?: boolean }) {
  const blocks = parseCardMarkdown(markdown);
  const firstTitleIndex = omitTitle ? blocks.findIndex((block) => block.kind === 'heading' && block.level === 1) : -1;
  return (
    <div className="card-markdown">
      {blocks.map((block, blockIndex) => {
        if (blockIndex === firstTitleIndex) return null;
        if (block.kind === 'heading') return <HeadingElement key={blockIndex} level={block.level}>{renderInline(block.text)}</HeadingElement>;
        if (block.kind === 'metadata') {
          return (
            <dl key={blockIndex} className="metadata-list">
              {block.entries.map((entry, entryIndex) => (
                <Fragment key={entryIndex}>
                  <dt className="metadata-name">{entry.name}</dt>
                  <dd>{renderInline(entry.value)}</dd>
                </Fragment>
              ))}
            </dl>
          );
        }
        if (block.kind === 'list') {
          const items = block.items.map((item, itemIndex) => <li key={itemIndex} className={item.nested ? 'nested' : undefined}>{renderInline(item.text)}</li>);
          return block.ordered ? <ol key={blockIndex}>{items}</ol> : <ul key={blockIndex}>{items}</ul>;
        }
        return (
          <p key={blockIndex}>
            {block.lines.map((line, lineIndex) => (
              <Fragment key={lineIndex}>
                {lineIndex > 0 ? <br /> : null}
                {renderInline(line)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}
