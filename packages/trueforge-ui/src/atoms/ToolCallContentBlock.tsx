'use client';

import { useMemo, useState } from 'react';

import { Icon } from '../icons/Icon.js';
import { useSlot } from '../theme/SlotsProvider.js';
import { parseUnifiedDiff } from '../utils/unifiedDiff.js';
import { cn } from './lib/cn.js';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './primitives/Dialog.js';
import { IconButton } from './primitives/IconButton.js';

export type ToolCallContentBlockProps = {
  title: string;
  content: string;
  isJson?: boolean;
  isDiff?: boolean;
  copyValue?: string;
  maxHeight?: string;
  resizable?: boolean;
  fullscreen?: boolean;
  onFullscreenChange?: (fullscreen: boolean) => void;
  contentHeightRem?: number;
  contentRef?: (node: HTMLDivElement | null) => void;
  onContentHeightChange?: (height: number) => void;
  dataTestPrefix?: string;
  className?: string;
};

function JsonEditor({
  content,
  height,
  autoHeight = false,
  maxHeight,
  onAutoHeightChange,
}: {
  content: string;
  height?: string | number;
  autoHeight?: boolean;
  maxHeight?: string | number;
  onAutoHeightChange?: (height: number) => void;
}) {
  const MonacoEditorCore = useSlot('MonacoEditorCore');

  return (
    <MonacoEditorCore
      language="json"
      value={content}
      height={height}
      autoHeight={autoHeight}
      maxHeight={maxHeight}
      onAutoHeightChange={onAutoHeightChange}
      options={{
        readOnly: true,
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        wordWrap: 'on',
        lineNumbers: 'on',
        folding: true,
        fontSize: 12,
      }}
      className="border-0!"
    />
  );
}

function DiffLines({ content, maxHeight }: { content: string; maxHeight?: string }) {
  const lines = useMemo(() => parseUnifiedDiff(content), [content]);

  return (
    <div
      role="region"
      aria-label="Unified diff"
      tabIndex={0}
      className="h-full min-w-0 overflow-auto focus-visible:outline-2 focus-visible:outline-focus-ring"
      style={maxHeight ? { maxHeight } : undefined}
    >
      <pre className="w-max min-w-full font-mono text-xs font-normal leading-5">
        {lines.map((line, index) => (
          <code
            key={index}
            data-diff-line={line.kind}
            className={cn(
              'grid grid-cols-[2.25rem_2.25rem_1fr] gap-x-2 px-2',
              line.kind === 'addition' && 'bg-success-bg/12',
              line.kind === 'deletion' && 'bg-failure-bg/12',
              line.kind === 'hunk' && 'bg-secondary-bg text-text-secondary',
              line.kind === 'metadata' && 'text-text-secondary',
            )}
          >
            <span className="select-none text-right text-text-secondary">
              {line.oldNumber !== undefined && (
                <>
                  <span className="sr-only">Old line </span>
                  {line.oldNumber}
                </>
              )}
            </span>
            <span className="select-none text-right text-text-secondary">
              {line.newNumber !== undefined && (
                <>
                  <span className="sr-only">New line </span>
                  {line.newNumber}
                </>
              )}
            </span>
            <span>{line.text}</span>
          </code>
        ))}
      </pre>
    </div>
  );
}

export function ToolCallContentBlock({
  title,
  content,
  isJson = true,
  isDiff = false,
  copyValue,
  maxHeight = '10.5rem',
  resizable = false,
  fullscreen = false,
  onFullscreenChange,
  contentHeightRem,
  contentRef,
  onContentHeightChange,
  dataTestPrefix,
  className,
}: ToolCallContentBlockProps) {
  const Markdown = useSlot('Markdown');
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'error'>('idle');
  const [showFullContent, setShowFullContent] = useState(false);
  const previewOnly = content.length > 4000 && !showFullContent;
  // End the preview on a line boundary when possible so the last diff row is readable.
  const previewEnd = content.lastIndexOf('\n', 4000);
  const diffContent = previewOnly ? content.slice(0, previewEnd > 0 ? previewEnd : 4000) : content;

  const handleCopy = () => {
    const val = copyValue ?? content;
    void Promise.resolve()
      .then(() => navigator.clipboard.writeText(val))
      .then(
        () => setCopyState('copied'),
        () => setCopyState('error'),
      );
  };

  const hasMeasuredResizableHeight = resizable && contentHeightRem !== undefined;
  const bodyStyle = resizable
    ? {
        ...(hasMeasuredResizableHeight ? { height: `${Math.min(contentHeightRem, 10)}rem` } : {}),
        resize: 'vertical' as const,
        padding: '0.25rem',
      }
    : {
        padding: '0.25rem',
      };

  return (
    <div
      className={cn(
        'aui-tool-call-content-block flex flex-col font-sans text-xs font-medium leading-4 text-text-primary',
        className,
      )}
      data-testid={dataTestPrefix ? `${dataTestPrefix}-content-block` : 'tfy-tool-call-content-block'}
      data-content={content.length <= 4000 ? content : undefined}
    >
      <div className="flex items-center justify-between rounded-t-lg border border-primary-button-bg/30 bg-primary-button-bg/10 px-3 py-1">
        <div className="font-sans text-xs font-medium text-primary-button-bg">{title}</div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex size-6 cursor-pointer items-center justify-center rounded text-text-secondary transition-colors hover:text-text-primary"
            aria-label={isDiff ? 'Copy diff' : 'Copy'}
            data-testid={dataTestPrefix ? `${dataTestPrefix}-copy` : undefined}
          >
            <Icon name={copyState === 'copied' ? 'check' : 'clone'} size={14} />
          </button>
          <button
            type="button"
            onClick={() => onFullscreenChange?.(true)}
            className="inline-flex size-6 cursor-pointer items-center justify-center rounded text-text-secondary transition-colors hover:text-text-primary"
            aria-label={isDiff ? 'Expand diff' : 'Expand'}
          >
            <Icon name="expand-alt" size={14} />
          </button>
        </div>
      </div>
      <div
        ref={resizable ? contentRef : undefined}
        className={cn(
          'relative min-h-7.5 rounded-b-lg border border-t-0 border-border bg-primary-bg',
          resizable && 'overflow-hidden',
        )}
        style={bodyStyle}
      >
        {isDiff ? (
          <DiffLines content={diffContent} maxHeight={maxHeight} />
        ) : previewOnly ? (
          <pre className="max-h-28 overflow-auto whitespace-pre-wrap break-words p-2 text-xs text-text-secondary">
            {content.slice(0, 1000)}
          </pre>
        ) : isJson ? (
          <JsonEditor
            content={content}
            height={hasMeasuredResizableHeight ? '100%' : undefined}
            autoHeight={!hasMeasuredResizableHeight}
            maxHeight={maxHeight}
            onAutoHeightChange={resizable ? onContentHeightChange : undefined}
          />
        ) : (
          <div
            className={cn('overflow-y-auto', hasMeasuredResizableHeight && 'h-full')}
            style={!hasMeasuredResizableHeight && maxHeight ? { maxHeight } : undefined}
          >
            <Markdown content={content} className="text-xs text-text-secondary" />
          </div>
        )}
        {previewOnly && (
          <button
            type="button"
            className="m-2 font-medium text-text-primary underline underline-offset-2"
            onClick={() => setShowFullContent(true)}
          >
            Show full {title.toLowerCase()}
          </button>
        )}
      </div>

      {copyState !== 'idle' && (
        <span role="status" className={copyState === 'error' ? 'px-2 py-1 text-failure-bg' : 'sr-only'}>
          {copyState === 'copied' ? 'Copied' : 'Could not copy. Try again.'}
        </span>
      )}
      {fullscreen && (
        <Dialog open onOpenChange={open => onFullscreenChange?.(open)}>
          <DialogContent className="flex h-[80vh] max-w-4xl flex-col">
            <DialogHeader className="flex flex-row items-center justify-between gap-2">
              <DialogTitle>{title}</DialogTitle>
              <IconButton variant="ghost" onClick={() => onFullscreenChange?.(false)} aria-label="Minimize">
                <Icon name="compress" size="0.875em" />
              </IconButton>
            </DialogHeader>
            <div className="min-h-0 flex-1">
              {isDiff ? <DiffLines content={content} /> : <JsonEditor content={content} height="100%" />}
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

declare module '../theme/SlotsProvider.js' {
  interface AtomSlots {
    ToolCallContentBlock: typeof ToolCallContentBlock;
  }
}
