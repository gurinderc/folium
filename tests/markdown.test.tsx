import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MarkdownPreview } from '../src/editor/MarkdownPreview';
import { NoteEditor } from '../src/editor/NoteEditor';
import {
  applyMarkdownFormat,
  isSafeUrl,
  parseMarkdown,
  toggleChecklistAtLine,
} from '../src/editor/markdown-parser';
import { MemoryLocalProvider } from '../src/storage/memory-local-provider';
import { LocalFirstStorageService } from '../src/storage/storage-service';

describe('Markdown parser', () => {
  it('parses headings H1-H4, bold, italic, lists, checklists, links, images, and blockquotes', () => {
    const md = [
      '# H1',
      '## H2',
      '### H3',
      '#### H4',
      'Paragraph with **bold** and *italic* and [link](https://example.com).',
      '- Bullet one',
      '1. First step',
      '- [ ] Pack bag',
      '- [x] Book flight',
      '> Quiet beach quote',
      '![Palm](Images/palm.png)',
    ].join('\n');

    const blocks = parseMarkdown(md);
    expect(blocks.map((b) => b.type)).toEqual([
      'heading',
      'heading',
      'heading',
      'heading',
      'paragraph',
      'bullet-list',
      'ordered-list',
      'checklist',
      'blockquote',
      'paragraph',
    ]);
  });

  it('blocks unsafe javascript: URLs including control-character bypasses in links', () => {
    expect(isSafeUrl('https://example.com')).toBe(true);
    expect(isSafeUrl('Images/photo.jpg')).toBe(true);
    expect(isSafeUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeUrl('java\tscript:alert(1)')).toBe(false);

    render(<MarkdownPreview source="[click](javascript:alert(1))" />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText('click')).toBeInTheDocument();
  });

  it('blocks external remote images by default and loads them only on click', () => {
    render(<MarkdownPreview source="![Remote](https://example.com/tracker.png)" />);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    const loadBtn = screen.getByRole('button', { name: 'Load external image' });
    fireEvent.click(loadBtn);
    expect(screen.getByRole('img', { name: 'Remote' })).toHaveAttribute(
      'src',
      'https://example.com/tracker.png',
    );
  });

  it('toggles checklist items accurately while preserving source structure', () => {
    const source = '# Tasks\n- [ ] One\n- [x] Two';
    const toggled = toggleChecklistAtLine(source, 1);
    expect(toggled).toBe('# Tasks\n- [x] One\n- [x] Two');
  });

  it('applies toolbar formatting actions', () => {
    const bolded = applyMarkdownFormat('hello world', 6, 11, 'bold');
    expect(bolded.nextValue).toBe('hello **world**');

    const headed = applyMarkdownFormat('Title', 0, 0, 'h2');
    expect(headed.nextValue).toBe('## Title');
  });
});

describe('NoteEditor Markdown workflow', () => {
  it('supports formatting toolbar, undo/redo, and interactive checklist reading mode', async () => {
    const storage = new LocalFirstStorageService(new MemoryLocalProvider());
    await storage.initialize();
    const doc = await storage.createTextDocument({
      name: 'IslandPlan',
      kind: 'markdown',
      content: 'Visit beach',
    });

    render(
      <NoteEditor
        storage={storage}
        fileId={doc.metadata.id}
        onBack={() => {}}
        onDocumentSaved={vi.fn()}
      />,
    );

    const textarea = (await screen.findByLabelText('Note content')) as HTMLTextAreaElement;
    await waitFor(() => {
      expect(textarea.value).toBe('Visit beach');
    });

    textarea.setSelectionRange(6, 11);
    fireEvent.click(screen.getByRole('button', { name: 'Bold' }));
    expect(textarea.value).toBe('Visit **beach**');

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(textarea.value).toBe('Visit beach');

    fireEvent.click(screen.getByRole('button', { name: 'Redo' }));
    expect(textarea.value).toBe('Visit **beach**');

    fireEvent.change(textarea, { target: { value: '- [ ] Swim' } });
    fireEvent.click(screen.getByRole('button', { name: 'Read' }));

    const checkbox = screen.getByRole('checkbox');
    expect(checkbox).not.toBeChecked();
    fireEvent.click(checkbox);

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect((screen.getByLabelText('Note content') as HTMLTextAreaElement).value).toBe(
      '- [x] Swim',
    );
  });
});
