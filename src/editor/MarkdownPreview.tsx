import { Fragment } from 'react';
import {
  BlockNode,
  InlineNode,
  parseMarkdown,
} from './markdown-parser';

interface MarkdownPreviewProps {
  source: string;
  onToggleChecklist?: (lineIndex: number) => void;
  resolveImageSrc?: (src: string) => string | null;
  onOpenImage?: (src: string, alt: string) => void;
}

function renderInlineNodes(
  nodes: InlineNode[],
  resolveImageSrc?: (src: string) => string | null,
  onOpenImage?: (src: string, alt: string) => void,
) {
  return nodes.map((node, idx) => {
    switch (node.type) {
      case 'text':
        return <Fragment key={idx}>{node.text}</Fragment>;
      case 'bold':
        return (
          <strong key={idx}>
            {renderInlineNodes(node.children, resolveImageSrc, onOpenImage)}
          </strong>
        );
      case 'italic':
        return (
          <em key={idx}>
            {renderInlineNodes(node.children, resolveImageSrc, onOpenImage)}
          </em>
        );
      case 'code':
        return <code key={idx}>{node.text}</code>;
      case 'link':
        return (
          <a key={idx} href={node.url} target="_blank" rel="noopener noreferrer">
            {node.text || node.url}
          </a>
        );
      case 'image': {
        const resolved = resolveImageSrc ? resolveImageSrc(node.src) : node.src;
        if (!resolved) {
          return (
            <span key={idx} className="md-missing-image">
              [Image: {node.alt || node.src}]
            </span>
          );
        }
        return (
          <img
            key={idx}
            src={resolved}
            alt={node.alt}
            className="md-image"
            onClick={() => onOpenImage?.(resolved, node.alt)}
          />
        );
      }
    }
  });
}

function renderBlock(
  block: BlockNode,
  index: number,
  onToggleChecklist?: (lineIndex: number) => void,
  resolveImageSrc?: (src: string) => string | null,
  onOpenImage?: (src: string, alt: string) => void,
) {
  switch (block.type) {
    case 'heading': {
      const Tag = `h${block.level}` as 'h1' | 'h2' | 'h3' | 'h4';
      return (
        <Tag key={index}>
          {renderInlineNodes(block.children, resolveImageSrc, onOpenImage)}
        </Tag>
      );
    }
    case 'paragraph':
      return (
        <p key={index}>
          {renderInlineNodes(block.children, resolveImageSrc, onOpenImage)}
        </p>
      );
    case 'blockquote':
      return (
        <blockquote key={index}>
          {renderInlineNodes(block.children, resolveImageSrc, onOpenImage)}
        </blockquote>
      );
    case 'bullet-list':
      return (
        <ul key={index}>
          {block.items.map((item, itemIdx) => (
            <li key={itemIdx}>
              {renderInlineNodes(item, resolveImageSrc, onOpenImage)}
            </li>
          ))}
        </ul>
      );
    case 'ordered-list':
      return (
        <ol key={index}>
          {block.items.map((item, itemIdx) => (
            <li key={itemIdx}>
              {renderInlineNodes(item, resolveImageSrc, onOpenImage)}
            </li>
          ))}
        </ol>
      );
    case 'checklist':
      return (
        <ul key={index} className="md-checklist">
          {block.items.map((item, itemIdx) => (
            <li key={itemIdx} className="md-checklist-item">
              <label>
                <input
                  type="checkbox"
                  checked={item.checked}
                  onChange={() => onToggleChecklist?.(item.lineIndex)}
                />
                <span className={item.checked ? 'md-checked-text' : undefined}>
                  {renderInlineNodes(item.children, resolveImageSrc, onOpenImage)}
                </span>
              </label>
            </li>
          ))}
        </ul>
      );
  }
}

export function MarkdownPreview({
  source,
  onToggleChecklist,
  resolveImageSrc,
  onOpenImage,
}: MarkdownPreviewProps) {
  const blocks = parseMarkdown(source);

  if (blocks.length === 0) {
    return (
      <div className="md-preview" style={{ color: 'var(--text-muted)' }}>
        Nothing to preview yet.
      </div>
    );
  }

  return (
    <div className="md-preview">
      {blocks.map((block, index) =>
        renderBlock(block, index, onToggleChecklist, resolveImageSrc, onOpenImage),
      )}
    </div>
  );
}
