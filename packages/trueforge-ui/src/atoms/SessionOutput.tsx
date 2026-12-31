'use client';

import { Icon } from '../icons/Icon.js';
import { Button } from './primitives/Button.js';

export function SessionOutputCard({
  name,
  description,
  isProject,
  busy,
  onPreview,
  onDownload,
}: {
  name: string;
  description: string;
  isProject: boolean;
  busy: boolean;
  onPreview: () => void;
  onDownload: () => Promise<void>;
}) {
  return (
    <div className="my-3 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border bg-card-bg px-3 py-2">
      <Icon name={isProject ? 'folder' : 'file'} size={16} className="shrink-0 text-text-secondary" />
      <div className="min-w-0 flex-[1_1_8rem]">
        <div className="truncate text-sm font-medium text-text-primary" title={name}>
          {name}
        </div>
        <div className="text-xs text-text-secondary">{description}</div>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <Button.Secondary type="button" size="small" onClick={onPreview}>
          {isProject ? 'Open live preview' : 'Preview file'}
        </Button.Secondary>
        <Button.Ghost type="button" size="small" disabled={busy} onClick={onDownload}>
          {isProject ? 'Download ZIP' : 'Download file'}
        </Button.Ghost>
      </div>
    </div>
  );
}

export function OutputOptions({
  saving,
  sandbox,
  onToggle,
}: {
  saving: 'available' | 'unavailable' | 'loading';
  sandbox: boolean;
  onToggle: () => void;
}) {
  return (
    <details className="px-1 pb-1 text-xs text-text-secondary" onToggle={onToggle}>
      <summary className="w-fit cursor-pointer rounded-sm py-1 focus-visible:outline-2 focus-visible:outline-focus-ring">
        Preview and export options
      </summary>
      <ul className="my-1 space-y-1 pl-3">
        <li>Chat can return downloadable files and interactive HTML, CSS, and JavaScript projects.</li>
        <li>Browser projects stay with the session and can be downloaded as a ZIP.</li>
        {saving !== 'loading' ? (
          <li>
            {saving === 'available'
              ? 'The workspace can save artifacts to the library.'
              : 'The workspace artifact library is unavailable.'}
          </li>
        ) : null}
        {saving !== 'loading' && !sandbox ? (
          <li>Server commands and package installs are unavailable in this workspace.</li>
        ) : null}
      </ul>
    </details>
  );
}

declare module '../theme/SlotsProvider.js' {
  interface AtomSlots {
    SessionOutputCard: typeof SessionOutputCard;
    OutputOptions: typeof OutputOptions;
  }
}
