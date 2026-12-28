import { Fragment, useState } from 'react';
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

function isRemoteHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url.trim());
}

function renderInlineNodes(
  nodes: InlineNode[],
  resolveImageSrc?: (src: string) => string | null,
  onOpenImage?: (src: string, alt: string) => void,
  allowedRemoteUrls?: Set<string>,
  onAllowRemoteUrl?: (url: string) => void,
) {
  return nodes.map((node, idx) => {
    switch (node.type) {
      case 'text':
        return <Fragment key={idx}>{node.text}</Fragment>;
      case 'bold':
        return (
          <strong key={idx}>
            {renderInlineNodes(
              node.children,
              resolveImageSrc,
              onOpenImage,
              allowedRemoteUrls,
              onAllowRemoteUrl,
            )}
          </strong>
        );
      case 'italic':
        return (
          <em key={idx}>
            {renderInlineNodes(
              node.children,
              resolveImageSrc,
              onOpenImage,
              allowedRemoteUrls,
              onAllowRemoteUrl,
            )}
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
        if (isRemoteHttpUrl(resolved) && !allowedRemoteUrls?.has(resolved)) {
          return (
            <span key={idx} className="md-missing-image" style={{ display: 'inline-flex', gap: '6px', alignItems: 'center' }}>
              <span>[External image blocked: {node.alt || resolved}]</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => onAllowRemoteUrl?.(resolved)}
              >
                Load external image
              </button>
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
  allowedRemoteUrls?: Set<string>,
  onAllowRemoteUrl?: (url: string) => void,
) {
  switch (block.type) {
    case 'heading': {
      const Tag = `h${block.level}` as 'h1' | 'h2' | 'h3' | 'h4';
      return (
        <Tag key={index}>
          {renderInlineNodes(
            block.children,
            resolveImageSrc,
            onOpenImage,
            allowedRemoteUrls,
            onAllowRemoteUrl,
          )}
        </Tag>
      );
    }
    case 'paragraph':
      return (
        <p key={index}>
          {renderInlineNodes(
            block.children,
            resolveImageSrc,
            onOpenImage,
            allowedRemoteUrls,
            onAllowRemoteUrl,
          )}
        </p>
      );
    case 'blockquote':
      return (
        <blockquote key={index}>
          {renderInlineNodes(
            block.children,
            resolveImageSrc,
            onOpenImage,
            allowedRemoteUrls,
            onAllowRemoteUrl,
          )}
        </blockquote>
      );
    case 'bullet-list':
      return (
        <ul key={index}>
          {block.items.map((item, itemIdx) => (
            <li key={itemIdx}>
              {renderInlineNodes(
                item,
                resolveImageSrc,
                onOpenImage,
                allowedRemoteUrls,
                onAllowRemoteUrl,
              )}
            </li>
          ))}
        </ul>
      );
    case 'ordered-list':
      return (
        <ol key={index}>
          {block.items.map((item, itemIdx) => (
            <li key={itemIdx}>
              {renderInlineNodes(
                item,
                resolveImageSrc,
                onOpenImage,
                allowedRemoteUrls,
                onAllowRemoteUrl,
              )}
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
                  {renderInlineNodes(
                    item.children,
                    resolveImageSrc,
                    onOpenImage,
                    allowedRemoteUrls,
                    onAllowRemoteUrl,
                  )}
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
  const [allowedRemoteUrls, setAllowedRemoteUrls] = useState<Set<string>>(() => new Set());
  const blocks = parseMarkdown(source);

  const allowRemoteUrl = (url: string) => {
    setAllowedRemoteUrls((prev) => {
      const next = new Set(prev);
      next.add(url);
      return next;
    });
  };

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
        renderBlock(
          block,
          index,
          onToggleChecklist,
          resolveImageSrc,
          onOpenImage,
          allowedRemoteUrls,
          allowRemoteUrl,
        ),
      )}
    </div>
  );
}
