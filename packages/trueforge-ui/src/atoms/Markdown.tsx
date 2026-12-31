'use client';

import type { ComponentType, ReactNode } from 'react';
import { useCallback, useId, useMemo, useRef } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

import { useTrackAnalytics } from '../analytics/AnalyticsProvider.js';
import { AnalyticsEvents } from '../analytics/events.js';
import { SessionOutputContainer } from '../containers/SessionOutputContainer.js';
import { useFilePreviewTurnId, useOptionalFilePreview } from '../filePreview/FilePreviewContext.js';
import { FILE_PREVIEW_BYTE_LIMIT } from '../filePreview/readFilePreview.js';
import { useSlot, useThemeMode } from '../theme/SlotsProvider.js';
import { useOptionalContentClassNames } from '../theme/ThemeProvider.js';
import { ExternalUrlConfirmProvider, MarkdownExternalImage, MarkdownExternalLink } from './externalUrlConfirm.js';
import { cn } from './lib/cn.js';
import { sliceNodeSource } from './lib/tableExport.js';
import type { MarkdownTableProps } from './MarkdownTable.js';
import type { MermaidDiagramProps } from './MermaidDiagram.js';
import type { OpenUiFenceBlockProps } from './OpenUiFenceBlock.js';
import type { SandboxArtifactDownloadProps } from './SandboxArtifactDownload.js';
import type { SyntaxHighlighterProps } from './SyntaxHighlighter.js';

/** Preloads OpenUiFenceBlock so it's ready before the user sees openui content. */
export function preloadMarkdownOpenUI(): Promise<unknown> {
  return import('./OpenUiFenceBlock.js');
}

/**
 * Prism cost grows with the code body. While the final fence is still open and changing, render
 * it as plain code above this size; closed fences remain highlighted and are not repeatedly
 * downgraded. The active fence is highlighted once when its closing delimiter arrives.
 */
export const LARGE_STREAMING_FENCE_CHARS = 8 * 1024;

export type MarkdownProps = {
  content: string;
  isStreaming?: boolean;
  /** Base URL for resolving sandbox artifact download paths (e.g. gateway file endpoint). */
  fileDownloadBaseUrl?: string;
  /** Custom download handler that receives the original sandbox artifact path. */
  onDownloadArtifact?: (path: string, filename: string) => Promise<void>;
  /** When true, download actions in sandbox artifact blocks are hidden/disabled. */
  readOnly?: boolean;
  /** Shown on hover over sandbox artifact filenames when `readOnly` is true. */
  sandboxDownloadReadOnlyTooltip?: string;
  /** Renders no `sandbox_artifacts` blocks, e.g. when the same message already previews its saved artifacts. */
  hideSandboxArtifacts?: boolean;
  /** Enables preview affordances for generated files and UI. */
  assistantOutput?: boolean;
  className?: string;
};

/**
 * Body of the final unmatched fenced block while streaming, or null when every fence is closed.
 * Used so only the growing fence skips Prism — completed large fences stay highlighted.
 */
export function getActiveStreamingFenceCode(content: string): string | null {
  const re = /^(`{3,})([^\n]*)\n?/gm;
  const markers: Array<{ after: number }> = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(content)) !== null) {
    markers.push({ after: match.index + match[0].length });
  }
  if (markers.length % 2 === 0) return null;
  const open = markers[markers.length - 1];
  if (open == null) return null;
  return content.slice(open.after).replace(/\n$/, '');
}

/** Some models attach the first OpenUI fence directly to the preceding sentence. */
function repairTrailingOpenUiFence(content: string): string {
  const inlineFence = /[^\s`][ \t]*(```openui[ \t]*\r?\n)(?=[ \t]*root[ \t]*=)/.exec(content);
  const marker = inlineFence?.[1];
  if (inlineFence == null || marker == null) {
    return content;
  }
  const start = inlineFence.index + inlineFence[0].length - marker.length;
  const prefix = content.slice(0, start);
  const body = content.slice(start + marker.length);
  if (/^\s*(?:`{3,}|~{3,})/m.test(prefix) || !/\r?\n```[ \t]*\s*$/.test(body)) {
    return content;
  }
  return `${prefix.trimEnd()}\n\n${content.slice(start)}`;
}

/** Keep assistant single line breaks visible without turning blank-line paragraphs into one block. */
export function preserveSingleLineBreaks(content: string): string {
  const parts = content.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~)/g);
  return parts
    .map((part, index) => {
      if (index % 2 === 1) {
        return part;
      }
      const openFence = part.search(/(^|\n)(`{3,}|~{3,})/);
      if (openFence === -1) {
        return part.replace(/([^\n])\n(?!\n)/g, '$1  \n');
      }
      const prefix = part.slice(0, openFence);
      const fence = part.slice(openFence);
      return `${prefix.replace(/([^\n])\n(?!\n)/g, '$1  \n')}${fence}`;
    })
    .join('');
}

function makeComponents(opts: {
  isStreaming?: boolean;
  /** Latest unmatched fence body; read via ref so `components` identity stays stable across growth. */
  getActiveFenceCode: () => string | null;
  /** Latest markdown, read via ref so `components` identity stays stable while content streams in. */
  getContent: () => string;
  darkTheme: boolean;
  fileDownloadBaseUrl?: string;
  onDownloadArtifact?: (path: string, filename: string) => Promise<void>;
  readOnly?: boolean;
  sandboxDownloadReadOnlyTooltip?: string;
  hideSandboxArtifacts?: boolean;
  OpenUiFenceBlock: ComponentType<OpenUiFenceBlockProps>;
  SandboxArtifactDownload: ComponentType<SandboxArtifactDownloadProps>;
  SyntaxHighlighter: ComponentType<SyntaxHighlighterProps>;
  MarkdownTable: ComponentType<MarkdownTableProps>;
  MermaidDiagram: ComponentType<MermaidDiagramProps>;
  inlineCodeClassName?: string;
  previewHtml?: (input: { code: string; offset: number }) => void;
  sessionOutputId?: string;
}): Components {
  const {
    isStreaming,
    getActiveFenceCode,
    getContent,
    darkTheme,
    fileDownloadBaseUrl,
    onDownloadArtifact,
    readOnly,
    sandboxDownloadReadOnlyTooltip,
    hideSandboxArtifacts,
    OpenUiFenceBlock,
    SandboxArtifactDownload,
    SyntaxHighlighter,
    MarkdownTable,
    MermaidDiagram,
    inlineCodeClassName,
    previewHtml,
    sessionOutputId,
  } = opts;

  return {
    // External http(s) links/images confirm first; trusted hosts skip via localStorage.
    a: MarkdownExternalLink,
    img: MarkdownExternalImage,
    table({ node, children }) {
      return (
        <MarkdownTable
          showActions={isStreaming !== true}
          getMarkdownSource={() => sliceNodeSource({ content: getContent(), position: node?.position })}
        >
          <table>{children}</table>
        </MarkdownTable>
      );
    },
    // Strip default <pre> wrapper — each block renderer provides its own container.
    pre({ children }: { children?: ReactNode }) {
      return <>{children}</>;
    },
    code({ className, children, node }) {
      const language = /language-(\w+)/.exec(className ?? '')?.[1];
      const raw = String(children ?? '');
      const code = raw.replace(/\n$/, '');
      const offset = node?.position?.start.offset;

      // Unlabeled fences share the missing language-* className with inline `code`; fenced
      // bodies keep a trailing newline in the AST, so use that to keep them as blocks.
      const isInline = className == null && !raw.includes('\n');
      if (isInline) {
        return (
          <code
            className={cn('aui-inline-code rounded bg-secondary-bg px-1 py-0.5 font-mono text-sm', inlineCodeClassName)}
          >
            {children}
          </code>
        );
      }

      if (language === 'openui') {
        return <OpenUiFenceBlock content={code} isStreaming={isStreaming} darkTheme={darkTheme} />;
      }

      if (language === 'kneel_output' && sessionOutputId !== undefined && offset !== undefined) {
        if (isStreaming === true) return <p className="my-2 text-xs text-text-secondary">Preparing output…</p>;
        const source = sliceNodeSource({ content: getContent(), position: node?.position });
        if (source != null && /\n[ \t]*(?:`{3,}|~{3,})[ \t]*$/.test(source.trimEnd())) {
          return <SessionOutputContainer source={code} id={`${sessionOutputId}-${offset}`} />;
        }
        return (
          <p className="my-2 text-sm text-text-secondary">
            The generated output is incomplete. Ask the agent to regenerate it.
          </p>
        );
      }

      if (language === 'sandbox_artifacts') {
        // The same message already previews these files as saved artifacts; a second block would duplicate them.
        if (hideSandboxArtifacts) return null;
        return (
          <SandboxArtifactDownload
            code={code}
            fileDownloadBaseUrl={fileDownloadBaseUrl}
            onDownloadArtifact={onDownloadArtifact}
            readOnly={readOnly}
            sandboxDownloadReadOnlyTooltip={sandboxDownloadReadOnlyTooltip}
          />
        );
      }

      // Only the unmatched growing fence skips Prism; closed fences stay highlighted.
      const activeFenceCode = getActiveFenceCode();
      const isActiveStreamingFence = isStreaming === true && activeFenceCode != null && code === activeFenceCode;

      // When a mermaid fence is still streaming its source is incomplete and would fail to parse, so show code until it closes.
      if (language === 'mermaid' && !isActiveStreamingFence) {
        return <MermaidDiagram code={code} darkTheme={darkTheme} />;
      }

      const isActiveOversizedFence = isActiveStreamingFence && code.length > LARGE_STREAMING_FENCE_CHARS;

      if (isActiveOversizedFence) {
        return (
          <pre
            className={cn(
              'aui-syntax-highlighter my-2 max-w-full min-w-0 overflow-x-auto whitespace-pre-wrap break-words rounded-md',
            )}
            data-testid="aui-plain-streaming-fence"
          >
            <code className={cn(className, 'whitespace-pre-wrap break-words')}>{code}</code>
          </pre>
        );
      }

      const canPreview =
        previewHtml != null &&
        isStreaming !== true &&
        language?.toLowerCase() === 'html' &&
        offset !== undefined &&
        code.length <= FILE_PREVIEW_BYTE_LIMIT &&
        /^\s*(?:<!doctype\s+html\b|<html[\s>])/i.test(code) &&
        /<\/html>\s*$/i.test(code);
      return (
        <SyntaxHighlighter
          code={code}
          language={language}
          darkTheme={darkTheme}
          {...(canPreview ? { onPreviewHtml: () => previewHtml({ code, offset }) } : {})}
        />
      );
    },
  };
}

const REMARK_PLUGINS = [remarkGfm];

export function Markdown({
  content,
  isStreaming,
  fileDownloadBaseUrl,
  onDownloadArtifact,
  readOnly,
  sandboxDownloadReadOnlyTooltip,
  hideSandboxArtifacts,
  assistantOutput,
  className,
}: MarkdownProps) {
  const mode = useThemeMode();
  const classNames = useOptionalContentClassNames();
  const darkTheme = mode === 'dark';
  const OpenUiFenceBlock = useSlot('OpenUiFenceBlock');
  const SandboxArtifactDownload = useSlot('SandboxArtifactDownload');
  const SyntaxHighlighter = useSlot('SyntaxHighlighter');
  const MarkdownTable = useSlot('MarkdownTable');
  const MermaidDiagram = useSlot('MermaidDiagram');
  const openFile = useOptionalFilePreview()?.open;
  const turnId = useFilePreviewTurnId();
  const previewId = useId();
  const track = useTrackAnalytics();
  const openHtml = useCallback(
    ({ code, offset }: { code: string; offset: number }) => {
      if (openFile == null || turnId == null) return;
      track(AnalyticsEvents.FilePreview.RESPONSE_HTML_OPENED);
      openFile({
        name: 'index.html',
        path: `response/${previewId}/${offset}/index.html`,
        turnId,
        staticHtml: true,
        load: () => Promise.resolve(new Blob([code], { type: 'text/html' })),
      });
    },
    [openFile, turnId, previewId, track],
  );
  const previewHtml = assistantOutput && openFile != null && turnId != null ? openHtml : undefined;
  const sessionOutputId = assistantOutput && openFile != null && turnId != null ? previewId : undefined;
  const renderedContent = preserveSingleLineBreaks(
    assistantOutput && isStreaming !== true ? repairTrailingOpenUiFence(content) : content,
  );

  // Ref keeps `components` stable while the active fence grows so completed Prism trees do not remount.
  const activeFenceCodeRef = useRef<string | null>(null);
  activeFenceCodeRef.current = isStreaming === true ? getActiveStreamingFenceCode(content) : null;
  const contentRef = useRef(content);
  contentRef.current = renderedContent;

  const components = useMemo(
    () =>
      makeComponents({
        isStreaming,
        getActiveFenceCode: () => activeFenceCodeRef.current,
        getContent: () => contentRef.current,
        darkTheme,
        fileDownloadBaseUrl,
        onDownloadArtifact,
        readOnly,
        sandboxDownloadReadOnlyTooltip,
        hideSandboxArtifacts,
        OpenUiFenceBlock,
        SandboxArtifactDownload,
        SyntaxHighlighter,
        MarkdownTable,
        MermaidDiagram,
        inlineCodeClassName: classNames.inlineCode,
        ...(previewHtml == null ? {} : { previewHtml }),
        ...(sessionOutputId == null ? {} : { sessionOutputId }),
      }),
    [
      isStreaming,
      darkTheme,
      fileDownloadBaseUrl,
      onDownloadArtifact,
      readOnly,
      sandboxDownloadReadOnlyTooltip,
      hideSandboxArtifacts,
      OpenUiFenceBlock,
      SandboxArtifactDownload,
      SyntaxHighlighter,
      MarkdownTable,
      MermaidDiagram,
      classNames.inlineCode,
      previewHtml,
      sessionOutputId,
    ],
  );

  return (
    <ExternalUrlConfirmProvider>
      <div
        className={cn('aui-markdown markdown-body min-w-0 max-w-full overflow-x-clip', classNames.markdown, className)}
      >
        <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={components}>
          {renderedContent}
        </ReactMarkdown>
      </div>
    </ExternalUrlConfirmProvider>
  );
}

declare module '../theme/SlotsProvider.js' {
  interface AtomSlots {
    Markdown: typeof Markdown;
  }
}
